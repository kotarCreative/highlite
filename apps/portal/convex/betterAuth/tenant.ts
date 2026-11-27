import { v } from 'convex/values';

import { query } from './_generated/server';

/**
 * Resolve the signed caller's active tenant from Better Auth's own tables.
 *
 * This is a locally installed component query, so it runs in Convex's database
 * transaction with no network hop. The caller passes the already signature-
 * verified `sessionId` and user id; this query independently verifies that the
 * session belongs to that user, is unexpired, and still has a current member
 * row for its active organization.
 */
export const resolve = query({
  args: {
    sessionId: v.string(),
    userId: v.string(),
  },
  returns: v.union(
    v.object({ status: v.literal('unauthenticated') }),
    v.object({ status: v.literal('no_organization') }),
    v.object({ status: v.literal('forbidden') }),
    v.object({
      status: v.literal('ok'),
      organizationId: v.string(),
      role: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const sessionId = ctx.db.normalizeId('session', args.sessionId);
    if (sessionId === null) {
      return { status: 'unauthenticated' as const };
    }

    const session = await ctx.db.get(sessionId);
    if (session === null || session.userId !== args.userId) {
      return { status: 'unauthenticated' as const };
    }
    if (!(session.expiresAt > Date.now())) {
      return { status: 'unauthenticated' as const };
    }

    const user = ctx.db.normalizeId('user', session.userId);
    const userDoc = user === null ? null : await ctx.db.get(user);
    if (userDoc === null || userDoc.emailVerified !== true) {
      return { status: 'unauthenticated' as const };
    }

    const organizationId = session.activeOrganizationId?.trim();
    if (!organizationId) {
      return { status: 'no_organization' as const };
    }

    const organization = ctx.db.normalizeId('organization', organizationId);
    if (organization === null || (await ctx.db.get(organization)) === null) {
      return { status: 'forbidden' as const };
    }

    // Resolve the exact current membership through the compound index added in
    // the local-install schema wrapper. Do not fall back to scanning the user's
    // organizations: a member row beyond an arbitrary bound would otherwise
    // look like "not a member", and duplicate rows must fail closed.
    const memberships = await ctx.db
      .query('member')
      .withIndex('organizationId_userId', (q) =>
        q.eq('organizationId', organizationId).eq('userId', session.userId),
      )
      .take(2);
    if (memberships.length !== 1) {
      return { status: 'forbidden' as const };
    }

    const member = memberships[0];
    if (member.role.trim().length === 0) {
      return { status: 'forbidden' as const };
    }

    return {
      status: 'ok' as const,
      organizationId,
      role: member.role,
    };
  },
});

/**
 * Narrow public-bootstrap check: does the active organization still exist?
 *
 * The public embed query must stop returning metadata immediately when the
 * owning organization is deleted, even if the workspace and embed rows were
 * not cleaned up yet. This reads only the organization record by id and
 * returns a boolean; it never exposes tenant data or resolves a caller.
 */
export const organizationExists = query({
  args: {
    organizationId: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const organizationId = ctx.db.normalizeId('organization', args.organizationId);
    if (organizationId === null) {
      return false;
    }
    return (await ctx.db.get(organizationId)) !== null;
  },
});
