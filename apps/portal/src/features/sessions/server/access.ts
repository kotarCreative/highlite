import { ConvexError } from 'convex/values';

import type { SessionErrorCode } from './errors';

export type SessionAccessResult =
  | { ok: true }
  | { ok: false; status: 401 | 403 | 503; error: SessionErrorCode };

/**
 * Interpret the Convex workspace-access query without leaking its data.
 *
 * The query must return the literal `true`. Any thrown Better Auth/tenant
 * failure is mapped to a stable HTTP outcome: a missing/expired session is
 * 401; a current-membership, active-organization, role, or stale-pin failure
 * is 403; an unknown failure or unconfigured auth bridge is 503. The thrown
 * message is never surfaced or logged.
 */
function authFailureCode(error: unknown): SessionErrorCode {
  if (error instanceof ConvexError) {
    const data = error.data as { code?: unknown } | undefined;
    if (data?.code === 'unauthenticated') return 'unauthenticated';
    if (
      data?.code === 'no_organization' ||
      data?.code === 'forbidden' ||
      data?.code === 'workspace_changed'
    ) {
      return 'forbidden';
    }
  }
  return 'unavailable';
}

export async function checkSessionViewerAccess(
  check: (expectedOrgId: string) => Promise<unknown>,
  expectedOrgId: string,
): Promise<SessionAccessResult> {
  let result: unknown;
  try {
    result = await check(expectedOrgId);
  } catch (error) {
    const code = authFailureCode(error);
    return {
      ok: false,
      status: code === 'unauthenticated' ? 401 : code === 'forbidden' ? 403 : 503,
      error: code,
    };
  }

  // The Convex query returns exactly `true`. Anything else, including a null
  // switching or stale state, fails closed.
  if (result !== true) return { ok: false, status: 403, error: 'forbidden' };
  return { ok: true };
}
