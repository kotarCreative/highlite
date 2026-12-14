import { ConvexError } from 'convex/values';

import type { ReadGatewayErrorCode } from './responses';

type Guard =
  | { kind: 'membership'; check: (expectedOrgId: string) => Promise<unknown> }
  | {
      kind: 'processed';
      sessionId: string;
      check: (expectedOrgId: string, sessionId: string) => Promise<unknown>;
    };

/** Only literal true from the live Convex query grants access. The processed
 * guard additionally hides absent, expired and foreign rows behind one 404. */
export async function checkReadAccess(
  workspace: string,
  orgId: string,
  guard: Guard,
): Promise<{ ok: true } | { ok: false; error: ReadGatewayErrorCode }> {
  if (workspace !== orgId) return { ok: false, error: 'forbidden' };
  try {
    const allowed =
      guard.kind === 'membership'
        ? await guard.check(orgId)
        : await guard.check(orgId, guard.sessionId);
    if (allowed === true) return { ok: true };
    if (guard.kind === 'membership') return { ok: false, error: 'forbidden' };
    return { ok: false, error: allowed === false ? 'not_found' : 'unavailable' };
  } catch (error) {
    if (error instanceof ConvexError) {
      switch (error.data?.code) {
        case 'unauthenticated':
          return { ok: false, error: 'unauthenticated' };
        case 'no_organization':
        case 'forbidden':
        case 'workspace_changed':
          return { ok: false, error: 'forbidden' };
      }
    }
    return { ok: false, error: 'unavailable' };
  }
}
