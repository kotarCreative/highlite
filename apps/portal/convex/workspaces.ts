import { v } from 'convex/values';

import { mutation } from './_generated/server';
import { requireTenantForExpectedOrg } from './lib/tenant';
import { ensureWorkspace } from './lib/workspaces';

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
