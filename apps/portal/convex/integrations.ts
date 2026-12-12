import { v } from 'convex/values';

import { internal } from './_generated/api';
import { action, mutation, query } from './_generated/server';
import { appError } from './lib/errors';
import {
  MAX_INTEGRATIONS_PER_WORKSPACE,
  normalizeIntegrationLabel,
  normalizeProviderConfig,
  normalizeSecretInput,
  toIntegrationCatalogEntry,
} from './integrations/integrationPolicy';
import type { IntegrationTestResult } from './integrations/integrationPolicy';
import {
  getIntegrationProvider,
  listIntegrationProviders,
} from './integrations/integrationProviders';
import {
  IntegrationSecretError,
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  integrationSecretAad,
  isIntegrationSecretStorageConfigured,
  loadIntegrationSecretKey,
  parseStoredSecret,
} from './integrations/integrationSecrets';
import {
  configValidator,
  connectionDto,
  connectionValidator,
  providerValidator,
  testResultValidator,
} from './integrations/integrationValidators';
import type { ConnectionDto, ConnectionTestDto } from './integrations/integrationValidators';
import { requireAdminForExpectedOrg, requireAdminForExpectedOrgOrNull } from './lib/tenant';
import { findWorkspaceByOrgId } from './lib/workspaces';

function providerCatalog() {
  return listIntegrationProviders().map(toIntegrationCatalogEntry);
}

/**
 * Admin/owner-only overview of connections plus the provider catalog.
 *
 * A stale organization subscription returns `null` so the page waits instead of
 * rendering another workspace's connections. No credential material is read by
 * this query.
 */
export const overview = query({
  args: { expectedOrgId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      connections: v.array(connectionValidator),
      providers: v.array(providerValidator),
      secretStorageConfigured: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrgOrNull(ctx, args.expectedOrgId);
    if (tenant === null) {
      return null;
    }

    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    const connections =
      workspace === null
        ? []
        : await ctx.db
            .query('integrations')
            .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspace._id))
            .order('desc')
            .take(MAX_INTEGRATIONS_PER_WORKSPACE);

    return {
      connections: connections.map(connectionDto),
      providers: providerCatalog(),
      secretStorageConfigured: isIntegrationSecretStorageConfigured(),
    };
  },
});

/**
 * Connect a provider. The credential is validated and encrypted before the
 * internal mutation writes it; it is never echoed in the response.
 */
export const connect = action({
  args: {
    expectedOrgId: v.string(),
    providerId: v.string(),
    label: v.string(),
    config: configValidator,
    secret: configValidator,
  },
  returns: connectionValidator,
  handler: async (ctx, args): Promise<ConnectionDto> => {
    const tenant = await ctx.runQuery(internal.integrationStore.requireAdminForAction, {
      expectedOrgId: args.expectedOrgId,
    });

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

    const label = normalizeIntegrationLabel(
      provider.allowCustomLabel === false ? provider.name : args.label,
    );
    if (!label.ok) {
      return appError(label.code, label.message);
    }
    const config = normalizeProviderConfig(provider, args.config);
    if (!config.ok) {
      return appError(config.code, config.message);
    }
    const secret = normalizeSecretInput(provider, args.secret);
    if (!secret.ok) {
      return appError(secret.code, secret.message);
    }

    const key = await loadIntegrationSecretKey();
    if (key === null) {
      return appError(
        'integration_not_configured',
        'Integration credential storage is not configured on this deployment.',
      );
    }

    const encrypted = await encryptIntegrationSecret(
      key,
      JSON.stringify(secret.value),
      integrationSecretAad(provider.id, tenant.orgId),
    );

    return await ctx.runMutation(internal.integrationStore.insertConnection, {
      expectedOrgId: args.expectedOrgId,
      providerId: provider.id,
      label: label.value,
      config: config.value,
      secret: encrypted,
    });
  },
});

/** Update display/config fields without touching the stored credential. */
export const update = mutation({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
    label: v.string(),
    config: configValidator,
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

    const provider = getIntegrationProvider(integration.providerId);
    if (provider === null) {
      return appError('provider_unsupported', 'That provider is not supported.');
    }

    const label = normalizeIntegrationLabel(
      provider.allowCustomLabel === false ? provider.name : args.label,
    );
    if (!label.ok) {
      return appError(label.code, label.message);
    }
    const config = normalizeProviderConfig(provider, args.config);
    if (!config.ok) {
      return appError(config.code, config.message);
    }

    await ctx.db.patch('integrations', integration._id, {
      label: label.value,
      config: config.value,
      state: 'unverified',
      lastCheckedAt: undefined,
      lastErrorCode: undefined,
      updatedAt: Date.now(),
    });

    const updated = await ctx.db.get('integrations', integration._id);
    if (updated === null) {
      return appError('integration_not_found', 'Connection not found.');
    }
    return connectionDto(updated);
  },
});

/** Disable or re-enable a connection. Re-enabling requires a fresh test. */
export const setEnabled = mutation({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
    enabled: v.boolean(),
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

    await ctx.db.patch('integrations', integration._id, {
      state: args.enabled ? 'unverified' : 'disabled',
      lastCheckedAt: args.enabled ? undefined : integration.lastCheckedAt,
      lastErrorCode: undefined,
      updatedAt: Date.now(),
    });

    const updated = await ctx.db.get('integrations', integration._id);
    if (updated === null) {
      return appError('integration_not_found', 'Connection not found.');
    }
    return connectionDto(updated);
  },
});

/** Revoke the credential and remove the connection. */
export const disconnect = mutation({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
  },
  returns: v.object({ removed: v.boolean() }),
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
    if (stored !== null) {
      await ctx.db.delete('integrationSecrets', stored._id);
    }
    await ctx.db.delete('integrations', integration._id);
    return { removed: true };
  },
});

/**
 * Rotate a credential without changing the provider or non-secret settings.
 * The response never includes the submitted credential.
 */
export const rotateSecret = action({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
    secret: configValidator,
  },
  returns: connectionValidator,
  handler: async (ctx, args): Promise<ConnectionDto> => {
    const connection = await ctx.runQuery(internal.integrationStore.connectionForAction, {
      id: args.id,
      expectedOrgId: args.expectedOrgId,
    });

    const provider = getIntegrationProvider(connection.providerId);
    if (provider === null) {
      return appError('provider_unsupported', 'That provider is not supported.');
    }
    const secret = normalizeSecretInput(provider, args.secret);
    if (!secret.ok) {
      return appError(secret.code, secret.message);
    }

    const key = await loadIntegrationSecretKey();
    if (key === null) {
      return appError(
        'integration_not_configured',
        'Integration credential storage is not configured on this deployment.',
      );
    }

    const encrypted = await encryptIntegrationSecret(
      key,
      JSON.stringify(secret.value),
      integrationSecretAad(connection.providerId, connection.orgId),
    );

    return await ctx.runMutation(internal.integrationStore.replaceSecret, {
      id: args.id,
      expectedOrgId: args.expectedOrgId,
      secret: encrypted,
    });
  },
});

/**
 * Test one saved connection. The provider probe is read-only and receives only
 * decrypted settings and credentials, never capture content.
 */
export const test = action({
  args: {
    id: v.id('integrations'),
    expectedOrgId: v.string(),
  },
  returns: testResultValidator,
  handler: async (ctx, args): Promise<ConnectionTestDto> => {
    const connection = await ctx.runQuery(internal.integrationStore.connectionForAction, {
      id: args.id,
      expectedOrgId: args.expectedOrgId,
    });

    if (connection.secret === null) {
      return appError('integration_secret_missing', 'This connection has no saved credential.');
    }

    const provider = getIntegrationProvider(connection.providerId);
    if (provider === null) {
      return appError('provider_unsupported', 'That provider is not supported.');
    }

    const key = await loadIntegrationSecretKey();
    if (key === null) {
      return appError(
        'integration_not_configured',
        'Integration credential storage is not configured on this deployment.',
      );
    }

    let result: IntegrationTestResult;
    try {
      const plaintext = await decryptIntegrationSecret(
        key,
        connection.secret,
        integrationSecretAad(connection.providerId, connection.orgId),
      );
      const secrets = parseStoredSecret(plaintext);
      result = await provider.testConnection({
        config: connection.config,
        secrets,
        fetch,
      });
    } catch (error) {
      if (error instanceof IntegrationSecretError) {
        return appError(
          'integration_secret_missing',
          'The saved credential could not be read. Rotate or reconnect this provider.',
        );
      }
      result = {
        ok: false as const,
        code: 'provider_unavailable' as const,
        message: 'The provider test failed. Try again.',
      };
    }

    await ctx.runMutation(internal.integrationStore.recordTestResult, {
      id: args.id,
      expectedOrgId: args.expectedOrgId,
      ok: result.ok,
      errorCode: result.ok ? null : result.code,
    });

    return {
      ok: result.ok,
      message: result.message,
      code: result.ok ? null : result.code,
    };
  },
});
