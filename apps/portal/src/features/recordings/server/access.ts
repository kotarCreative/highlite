import { ConvexError } from 'convex/values';

import type { ReadGatewayErrorCode } from '../../read-gateway/server/responses';

export type RecordingAccessResult =
  | { ok: true }
  | { ok: false; status: 401 | 403 | 404 | 503; error: ReadGatewayErrorCode };

/**
 * Interpret the Convex processed-recording guard without leaking its data.
 *
 * The query must return the literal `true` for this exact session. Any thrown
 * Better Auth/tenant failure is mapped to a stable HTTP outcome: a
 * missing/expired session is 401; a current-membership, active-organization,
 * role, or stale-pin failure is 403; an unknown failure or unconfigured auth
 * bridge is 503. `false` means the row is not processed, has expired, or does
 * not belong to this workspace — all of which are the same opaque 404 so an ID
 * cannot be probed across tenants.
 */
function authFailureCode(error: unknown): ReadGatewayErrorCode {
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

export async function checkRecordingAccess(
  check: (expectedOrgId: string, sessionId: string) => Promise<unknown>,
  expectedOrgId: string,
  sessionId: string,
): Promise<RecordingAccessResult> {
  let result: unknown;
  try {
    result = await check(expectedOrgId, sessionId);
  } catch (error) {
    const code = authFailureCode(error);
    return {
      ok: false,
      status: code === 'unauthenticated' ? 401 : code === 'forbidden' ? 403 : 503,
      error: code,
    };
  }

  if (result === true) return { ok: true };
  if (result === false) return { ok: false, status: 404, error: 'not_found' };
  return { ok: false, status: 503, error: 'unavailable' };
}
