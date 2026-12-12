import { v } from 'convex/values';

import { components } from './_generated/api';
import { mutation, query } from './_generated/server';
import { createCaptureCapability } from './captures/captureCapability';
import { readCaptureSigningSecret } from './captures/captureConfig';
import { appError } from './lib/errors';
import { requireAdminForExpectedOrg, requireAdminForExpectedOrgOrNull } from './lib/tenant';
import {
  generatePublicKey,
  isValidPublicKey,
  MAX_EMBEDS_PER_WORKSPACE,
  normalizeEmbedName,
  normalizeMetadata,
  normalizeWebsiteOrigin,
  tryNormalizeWebsiteOrigin,
} from './lib/validation';
import { ensureWorkspace, findWorkspaceByOrgId } from './lib/workspaces';

const metadataValidator = v.record(v.string(), v.string());

const embedSummaryValidator = v.object({
  _id: v.id('embeds'),
  name: v.string(),
  origin: v.string(),
  publicKey: v.string(),
  metadata: metadataValidator,
  createdAt: v.number(),
  /**
   * Ready-to-paste site capability for the install snippet, or `null` when this
   * deployment has no signing key. Admin/owner only; it is never part of the
   * public bootstrap DTO, metadata, or a member response.
   */
  installToken: v.union(v.string(), v.null()),
});

/**
 * Embed configuration is admin/owner-only in this MVP: the returned
 * publishable keys, origins, and copy are site configuration. Plain members do
 * not receive snippets or metadata through this query. The derived install
 * token is therefore admin-only as well.
 */
export const list = query({
  args: {
    expectedOrgId: v.string(),
  },
  returns: v.union(v.null(), v.array(embedSummaryValidator)),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrgOrNull(ctx, args.expectedOrgId);
    if (tenant === null) {
      // A stale organization subscription result must never render. Null tells
      // the UI to wait for the authenticated session to match its assertion.
      return null;
    }

    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (workspace === null) {
      return [];
    }

    const embeds = await ctx.db
      .query('embeds')
      .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspace._id))
      .order('desc')
      .take(MAX_EMBEDS_PER_WORKSPACE);

    const signingSecret = readCaptureSigningSecret();
    const installTokens = await Promise.all(
      embeds.map(async (embed) => {
        if (signingSecret === null) {
          return null;
        }
        try {
          return await createCaptureCapability(signingSecret, {
            publicKey: embed.publicKey,
            origin: embed.origin,
            orgId: workspace.orgId,
          });
        } catch {
          return null;
        }
      }),
    );

    return embeds.map((embed, index) => ({
      _id: embed._id,
      name: embed.name,
      origin: embed.origin,
      publicKey: embed.publicKey,
      metadata: embed.metadata,
      createdAt: embed.createdAt,
      installToken: installTokens[index] ?? null,
    }));
  },
});

/** Admin/owner-only embed creation, scoped to the authenticated organization. */
export const create = mutation({
  args: {
    name: v.string(),
    origin: v.string(),
    metadata: metadataValidator,
    expectedOrgId: v.string(),
  },
  returns: v.id('embeds'),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);

    const name = normalizeEmbedName(args.name);
    const origin = normalizeWebsiteOrigin(args.origin);
    const metadata = normalizeMetadata(args.metadata);

    const workspaceId = await ensureWorkspace(ctx, tenant);
    const existing = await ctx.db
      .query('embeds')
      .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspaceId))
      .take(MAX_EMBEDS_PER_WORKSPACE + 1);
    if (existing.length >= MAX_EMBEDS_PER_WORKSPACE) {
      return appError(
        'limit_reached',
        `This workspace already has the maximum of ${MAX_EMBEDS_PER_WORKSPACE} embeds.`,
      );
    }

    let publicKey = generatePublicKey();
    let keyIsAvailable = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const collision = await ctx.db
        .query('embeds')
        .withIndex('by_public_key_origin', (q) => q.eq('publicKey', publicKey))
        .first();
      if (collision === null) {
        keyIsAvailable = true;
        break;
      }
      publicKey = generatePublicKey();
    }
    if (!keyIsAvailable) {
      return appError('limit_reached', 'Could not allocate a unique publishable key. Try again.');
    }

    return await ctx.db.insert('embeds', {
      workspaceId,
      name,
      origin,
      publicKey,
      metadata,
      createdAt: Date.now(),
      createdBy: tenant.tokenIdentifier,
    });
  },
});

/** Admin/owner-only revocation. A removed embed immediately stops bootstrapping. */
export const remove = mutation({
  args: {
    id: v.id('embeds'),
    expectedOrgId: v.string(),
  },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (workspace === null) {
      return appError('not_found', 'Embed not found.');
    }

    const embed = await ctx.db.get('embeds', args.id);
    if (embed === null || embed.workspaceId !== workspace._id) {
      return appError('not_found', 'Embed not found.');
    }

    await ctx.db.delete('embeds', args.id);
    return { removed: true };
  },
});

/**
 * Public bootstrap endpoint for the browser embed. Deliberately unauthenticated:
 * the opaque publishable key plus the exact canonical request origin select a
 * single non-secret configuration. Only the public metadata map is returned;
 * labels, workspace fields, and tenant data stay private.
 */
export const publicConfig = query({
  args: {
    publicKey: v.string(),
    origin: v.string(),
  },
  returns: v.union(
    v.null(),
    v.object({
      metadata: metadataValidator,
    }),
  ),
  handler: async (ctx, args) => {
    if (!isValidPublicKey(args.publicKey)) {
      return null;
    }
    const origin = tryNormalizeWebsiteOrigin(args.origin);
    if (origin === null) {
      return null;
    }

    const embed = await ctx.db
      .query('embeds')
      .withIndex('by_public_key_origin', (q) =>
        q.eq('publicKey', args.publicKey).eq('origin', origin),
      )
      .unique();
    if (embed === null) {
      return null;
    }

    // A deleted workspace must revoke its embed immediately, even if the
    // embed row was orphaned by a direct deletion or a failed cleanup. Check
    // ownership on every public lookup instead of relying on asynchronous
    // cleanup to remove child rows eventually.
    const workspace = await ctx.db.get('workspaces', embed.workspaceId);
    if (workspace === null) {
      return null;
    }

    // The app database has no foreign key to the Better Auth organization, so
    // a deleted organization can leave both rows behind. The organization is
    // the tenant source of truth; when it is gone, the public key is dead.
    const organizationExists = await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
      organizationId: workspace.orgId,
    });
    if (!organizationExists) {
      return null;
    }

    return {
      metadata: embed.metadata,
    };
  },
});
