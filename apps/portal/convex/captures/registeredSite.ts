import { components } from '../_generated/api';
import type { QueryCtx } from '../_generated/server';
import { isValidPublicKey, matchingSiteOrigins } from './embedPolicy';

/** Resolve a globally unique site key against a concrete Origin and its live owner. */
export async function resolveRegisteredSite(ctx: QueryCtx, publicKey: string, origin: string) {
  if (!isValidPublicKey(publicKey)) {
    return null;
  }
  const matches = matchingSiteOrigins(origin);
  if (matches.length === 0) {
    return null;
  }

  const [embed, duplicate] = await ctx.db
    .query('embeds')
    .withIndex('by_public_key_origin', (q) => q.eq('publicKey', publicKey))
    .take(2);
  if (!embed || duplicate || !matches.includes(embed.origin)) {
    return null;
  }

  const workspace = await ctx.db.get('workspaces', embed.workspaceId);
  if (workspace === null) {
    return null;
  }
  const organizationExists = await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
    organizationId: workspace.orgId,
  });
  return organizationExists ? { embed, orgId: workspace.orgId } : null;
}
