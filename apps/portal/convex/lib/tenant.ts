import type { UserIdentity } from 'convex/server';

import { components } from '../_generated/api';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { appError } from './errors';

/** Query and mutation contexts both expose the same `auth` interface. */
export type TenantCtx = QueryCtx | MutationCtx;

export type TenantAuth = {
  identity: UserIdentity;
  /** Better Auth organization currently active in the authenticated session. */
  orgId: string;
  /** Current Better Auth membership role, e.g. `owner`, `admin`, or `member`. */
  role: string;
  isAdmin: boolean;
  subject: string;
  tokenIdentifier: string;
  sessionId: string;
};

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;
const ROLE_TOKEN_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const SUPPORTED_ROLES = new Set(['owner', 'admin', 'member']);
const WRITE_ROLES = new Set(['admin', 'owner']);

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function requireSignedIdentity(identity: UserIdentity | null): UserIdentity {
  if (
    identity === null ||
    nonEmptyString(identity.subject) === undefined ||
    nonEmptyString(identity.issuer) === undefined ||
    nonEmptyString(identity.tokenIdentifier) === undefined
  ) {
    return appError('unauthenticated', 'Sign in to the portal to continue.');
  }
  return identity;
}

function requireSessionId(identity: UserIdentity): string {
  const sessionId = nonEmptyString(identity.sessionId);
  if (sessionId === undefined) {
    return appError('unauthenticated', 'Your session is missing from the signed identity.');
  }
  return sessionId;
}

function parseMembershipRoles(rawRole: string): string[] {
  const roles = rawRole
    .split(',')
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
  const uniqueRoles = new Set(roles);

  // Better Auth Organizations is authoritative, but this app only supports its
  // default owner/admin/member role set. Unknown, malformed, or repeated role
  // names fail closed instead of silently behaving like a plain member.
  if (
    roles.length === 0 ||
    roles.some((role) => !ROLE_TOKEN_PATTERN.test(role)) ||
    uniqueRoles.size !== roles.length ||
    roles.some((role) => !SUPPORTED_ROLES.has(role))
  ) {
    return appError('forbidden', 'The organization membership has an unsupported role.');
  }
  return roles;
}

/**
 * The single place tenant identity is derived. Callers must never accept a
 * workspace or organization ID from client arguments.
 *
 * Convex has already verified the JWT signature, issuer, and audience via
 * `auth.config.ts`. The signed `sessionId` claim is then matched against the
 * Better Auth session that issued it, and the active organization is read from
 * that session plus the current membership row. Roles are never mirrored into
 * Convex, and no browser-supplied claims are consulted.
 *
 * Expired or revoked sessions, user/session mismatches, missing organizations,
 * and missing memberships all fail closed.
 */
export async function requireTenant(ctx: TenantCtx): Promise<TenantAuth> {
  const identity = requireSignedIdentity(await ctx.auth.getUserIdentity());
  const subject = nonEmptyString(identity.subject)!;
  const sessionId = requireSessionId(identity);
  const tokenIdentifier = nonEmptyString(identity.tokenIdentifier)!;

  const resolved = await ctx.runQuery(components.betterAuth.tenant.resolve, {
    sessionId,
    userId: subject,
  });

  if (resolved.status === 'unauthenticated') {
    return appError('unauthenticated', 'Your session is no longer valid. Sign in again.');
  }
  if (resolved.status === 'no_organization') {
    return appError(
      'no_organization',
      'Choose an active organization before using this workspace.',
    );
  }
  if (resolved.status === 'forbidden') {
    return appError('forbidden', 'You are no longer a member of the active organization.');
  }

  if (!SAFE_ID_PATTERN.test(resolved.organizationId)) {
    return appError('forbidden', 'The active organization has an invalid identifier.');
  }

  const roles = parseMembershipRoles(resolved.role);
  return {
    identity,
    orgId: resolved.organizationId,
    role: roles.join(','),
    isAdmin: roles.some((role) => WRITE_ROLES.has(role)),
    subject,
    tokenIdentifier,
    sessionId,
  };
}

/**
 * Compare the caller's active organization with the UI's explicit assertion.
 *
 * `expectedOrgId` never selects a tenant: the authenticated Better Auth session
 * remains the only source of truth. It exists because the client can briefly
 * hold the previous organization after a switch. A mismatch means the UI is
 * stale and must wait for the session to catch up.
 */
export function tenantMatchesExpectedOrg(tenant: TenantAuth, expectedOrgId: string): boolean {
  return tenant.orgId === expectedOrgId;
}

/** Throw `workspace_changed` before any workspace/embed read or write. */
export function assertExpectedOrg(tenant: TenantAuth, expectedOrgId: string): TenantAuth {
  if (!tenantMatchesExpectedOrg(tenant, expectedOrgId)) {
    return appError(
      'workspace_changed',
      'The active organization changed. Reload the portal before trying again.',
    );
  }
  return tenant;
}

export async function requireTenantForExpectedOrg(
  ctx: TenantCtx,
  expectedOrgId: string,
): Promise<TenantAuth> {
  return assertExpectedOrg(await requireTenant(ctx), expectedOrgId);
}

function assertAdmin(tenant: TenantAuth): TenantAuth {
  if (!tenant.isAdmin) {
    return appError(
      'forbidden',
      'Only organization admins and owners can change embed configuration.',
    );
  }
  return tenant;
}

/** Admin/owner-only writes (embed creation and revocation). */
export async function requireAdmin(ctx: TenantCtx): Promise<TenantAuth> {
  return assertAdmin(await requireTenant(ctx));
}

/** Admin/owner-only writes with a stale-organization assertion. */
export async function requireAdminForExpectedOrg(
  ctx: TenantCtx,
  expectedOrgId: string,
): Promise<TenantAuth> {
  return assertAdmin(assertExpectedOrg(await requireTenant(ctx), expectedOrgId));
}

/**
 * Admin/owner-only read where a stale organization assertion is a switching
 * state, not an error. The tenant still comes from the live session and current
 * membership; `null` only means the caller must wait for the active
 * organization to match the UI's assertion before configuration is returned.
 */
export async function requireAdminForExpectedOrgOrNull(
  ctx: TenantCtx,
  expectedOrgId: string,
): Promise<TenantAuth | null> {
  const tenant = await requireTenant(ctx);
  if (!tenantMatchesExpectedOrg(tenant, expectedOrgId)) {
    return null;
  }
  return assertAdmin(tenant);
}
