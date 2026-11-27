import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { TenantAuth } from './tenant';

/** Look up the local workspace for an authenticated Better Auth organization. */
export async function findWorkspaceByOrgId(ctx: QueryCtx | MutationCtx, orgId: string) {
  return await ctx.db
    .query('workspaces')
    .withIndex('by_org', (q) => q.eq('orgId', orgId))
    .unique();
}

/**
 * Lazily create the workspace the first time an authenticated organization member
 * reaches the portal. Convex mutations are serializable, so concurrent first
 * calls cannot create duplicate workspace rows: one transaction retries and
 * observes the other's insert.
 */
export async function ensureWorkspace(ctx: MutationCtx, tenant: TenantAuth) {
  const existing = await findWorkspaceByOrgId(ctx, tenant.orgId);
  if (existing !== null) {
    return existing._id;
  }

  return await ctx.db.insert('workspaces', {
    orgId: tenant.orgId,
    createdAt: Date.now(),
    createdBy: tenant.tokenIdentifier,
  });
}
