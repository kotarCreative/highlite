import { v } from 'convex/values';

import { mutation, query } from './_generated/server';
import { requireTenant, requireTenantForExpectedOrg, tenantMatchesExpectedOrg } from './lib/tenant';
import { ensureWorkspace, findWorkspaceByOrgId } from './lib/workspaces';

/**
 * Explicit workspace readiness for the signed-in, organization-scoped UI.
 *
 * This is a tenant read: it validates the live Better Auth session and current
 * membership through the shared helper and never creates a workspace. `null`
 * means the UI's `expectedOrgId` is stale, so the caller must wait for the
 * active organization to catch up rather than treating "no workspace" as a
 * signal to bootstrap another tenant.
 */
export const current = query({
  args: {
    expectedOrgId: v.string(),
  },
  returns: v.union(
    v.null(),
    v.object({
      ready: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const tenant = await requireTenant(ctx);
    if (!tenantMatchesExpectedOrg(tenant, args.expectedOrgId)) {
      return null;
    }

    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    return { ready: workspace !== null };
  },
});

/**
 * Return the workspace for the caller's active Better Auth organization,
 * creating it lazily on the first visit. The organization ID always comes from
 * the authenticated session plus its current member record; `expectedOrgId` is
 * only an equality assertion against that resolved value, used to reject a
 * stale organization during a switch.
 */
export const ensure = mutation({
  args: {
    expectedOrgId: v.string(),
  },
  returns: v.id('workspaces'),
  handler: async (ctx, args) => {
    const tenant = await requireTenantForExpectedOrg(ctx, args.expectedOrgId);
    return await ensureWorkspace(ctx, tenant);
  },
});

/**
 * Read-only authorization for the private Sessions viewer's server relay.
 *
 * The Worker passes the deployment's pinned organization ID as `expectedOrgId`;
 * a browser assertion is validated separately by the relay. This query never
 * selects a tenant from that argument: `requireTenantForExpectedOrg` resolves
 * the live, email-verified Better Auth session and current member row first,
 * then requires the pinned value to equal that active organization exactly.
 *
 * Every supported membership role (`owner`, `admin`, or `member`) may view and
 * download relay sessions, so a valid membership returns the literal `true`.
 * The query returns no workspace, member, relay, capture, or credential data;
 * a missing or revoked session, absent active organization, absent membership,
 * unsupported role, or stale pin fails closed with the shared error codes.
 */
export const sessionViewerAccess = query({
  args: {
    expectedOrgId: v.string(),
  },
  returns: v.literal(true),
  handler: async (ctx, args) => {
    await requireTenantForExpectedOrg(ctx, args.expectedOrgId);
    return true as const;
  },
});
