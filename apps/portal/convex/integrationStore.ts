import { v } from 'convex/values';

import { internalMutation, internalQuery } from './_generated/server';
import { appError } from './lib/errors';
import {
  MAX_INTEGRATIONS_PER_WORKSPACE,
  normalizeIntegrationLabel,
  normalizeProviderConfig,
} from './integrations/integrationPolicy';
import { getIntegrationProvider } from './integrations/integrationProviders';
import {
  configValidator,
  connectionDto,
  connectionValidator,
  encryptedSecretValidator,
} from './integrations/integrationValidators';
import { requireAdminForExpectedOrg } from './lib/tenant';
import { ensureWorkspace, findWorkspaceByOrgId } from './lib/workspaces';

/**
 * Persistence for integration connections and their encrypted credentials.
 *
 * Everything here is internal: only the public actions in `integrations.ts`
 * call it after validating a provider and encrypting a credential. Keeping the
 * store separate also keeps the action module free of a generated-API type
 * cycle.
 */

/** Resolve the caller's tenant for an action. */
export const requireAdminForAction = internalQuery({
  args: { expectedOrgId: v.string() },
  returns: v.object({ orgId: v.string() }),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    return { orgId: tenant.orgId };
  },
});

/**
 * Load one connection and its encrypted credential for a server action.
 * Ownership is verified against the caller's workspace, never by `_id` alone.
 */
export const connectionForAction = internalQuery({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
  },
  returns: v.object({
    orgId: v.string(),
    workspaceId: v.id('workspaces'),
    label: v.string(),
    state: v.union(
      v.literal('unverified'),
      v.literal('connected'),
      v.literal('error'),
      v.literal('disabled'),
    ),
    providerId: v.string(),
    config: configValidator,
    secret: v.union(v.null(), encryptedSecretValidator),
  }),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (workspace === null) {
      return appError('integration_not_found', 'Connection not found.');
    }

    const integration = await ctx.db.get('integrations', args.id);
    if (integration === null || integration.workspaceId !== workspace._id) {
      return appError('integration_not_found', 'Connection not found.');
    }

    const stored = await ctx.db
      .query('integrationSecrets')
      .withIndex('by_integration', (q) => q.eq('integrationId', integration._id))
      .first();

    return {
      orgId: tenant.orgId,
      workspaceId: workspace._id,
      label: integration.label,
      state: integration.state,
      providerId: integration.providerId,
      config: integration.config,
      secret:
        stored === null
          ? null
          : {
              keyVersion: stored.keyVersion,
              iv: stored.iv,
              ciphertext: stored.ciphertext,
            },
    };
  },
});

/** Validate a new connection and persist it with its encrypted credential. */
export const insertConnection = internalMutation({
  args: {
    expectedOrgId: v.string(),
    providerId: v.string(),
    label: v.string(),
    config: configValidator,
    secret: encryptedSecretValidator,
  },
  returns: connectionValidator,
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const provider = getIntegrationProvider(args.providerId);
    if (provider === null) {
      return appError('provider_unsupported', 'That provider is not supported.');
    }
    if (provider.connectable === false) {
      return appError(
        'provider_unsupported',
        'That provider is no longer available for new connections.',
      );
    }

    const label = normalizeIntegrationLabel(args.label);
    if (!label.ok) {
      return appError(label.code, label.message);
    }
    const config = normalizeProviderConfig(provider, args.config);
    if (!config.ok) {
      return appError(config.code, config.message);
    }

    const workspaceId = await ensureWorkspace(ctx, tenant);

    if (provider.allowMultiple !== true) {
      const duplicate = await ctx.db
        .query('integrations')
        .withIndex('by_workspace_provider', (q) =>
          q.eq('workspaceId', workspaceId).eq('providerId', provider.id),
        )
        .first();
      if (duplicate !== null) {
        return appError('already_connected', 'This provider is already connected.');
      }
    }

    const existing = await ctx.db
      .query('integrations')
      .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspaceId))
      .take(MAX_INTEGRATIONS_PER_WORKSPACE + 1);
    if (existing.length >= MAX_INTEGRATIONS_PER_WORKSPACE) {
      return appError(
        'limit_reached',
        `This workspace already has the maximum of ${MAX_INTEGRATIONS_PER_WORKSPACE} connections.`,
      );
    }

    const now = Date.now();
    const integrationId = await ctx.db.insert('integrations', {
      workspaceId,
      providerId: provider.id,
      label: label.value,
      config: config.value,
      state: 'unverified',
      createdAt: now,
      updatedAt: now,
      createdBy: tenant.tokenIdentifier,
    });
    await ctx.db.insert('integrationSecrets', {
      workspaceId,
      integrationId,
      providerId: provider.id,
      keyVersion: args.secret.keyVersion,
      iv: args.secret.iv,
      ciphertext: args.secret.ciphertext,
      createdAt: now,
      updatedAt: now,
    });

    const integration = await ctx.db.get('integrations', integrationId);
    if (integration === null) {
      return appError('integration_not_found', 'Connection not found.');
    }
    return connectionDto(integration);
  },
});

/** Replace the credential and mark the connection for a fresh test. */
export const replaceSecret = internalMutation({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
    secret: encryptedSecretValidator,
  },
  returns: connectionValidator,
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (workspace === null) {
      return appError('integration_not_found', 'Connection not found.');
    }

    const integration = await ctx.db.get('integrations', args.id);
    if (integration === null || integration.workspaceId !== workspace._id) {
      return appError('integration_not_found', 'Connection not found.');
    }

    const now = Date.now();
    const stored = await ctx.db
      .query('integrationSecrets')
      .withIndex('by_integration', (q) => q.eq('integrationId', integration._id))
      .first();

    if (stored === null) {
      await ctx.db.insert('integrationSecrets', {
        workspaceId: workspace._id,
        integrationId: integration._id,
        providerId: integration.providerId,
        keyVersion: args.secret.keyVersion,
        iv: args.secret.iv,
        ciphertext: args.secret.ciphertext,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch('integrationSecrets', stored._id, {
        keyVersion: args.secret.keyVersion,
        iv: args.secret.iv,
        ciphertext: args.secret.ciphertext,
        updatedAt: now,
      });
    }

    await ctx.db.patch('integrations', integration._id, {
      state: 'unverified',
      lastCheckedAt: undefined,
      lastErrorCode: undefined,
      updatedAt: now,
    });

    const updated = await ctx.db.get('integrations', integration._id);
    if (updated === null) {
      return appError('integration_not_found', 'Connection not found.');
    }
    return connectionDto(updated);
  },
});

/** Persist the result of a read-only provider connection test. */
export const recordTestResult = internalMutation({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
    ok: v.boolean(),
    errorCode: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (workspace === null) {
      return appError('integration_not_found', 'Connection not found.');
    }

    const integration = await ctx.db.get('integrations', args.id);
    if (integration === null || integration.workspaceId !== workspace._id) {
      return appError('integration_not_found', 'Connection not found.');
    }

    await ctx.db.patch('integrations', integration._id, {
      state: args.ok ? 'connected' : 'error',
      lastCheckedAt: Date.now(),
      lastErrorCode: args.errorCode ?? undefined,
      updatedAt: Date.now(),
    });
    return null;
  },
});
