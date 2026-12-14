import {
  readSameOriginJson,
  type ReadFailureCode,
  type ReadFetch,
  type ReadResult,
} from '@/features/read-gateway/client';
import {
  parseSessionDetail,
  parseSessionList,
  sessionDetailUrl,
  sessionListUrl,
} from '@/features/sessions/session-contract';
import type { SessionDetail, SessionList } from '@/features/sessions/session-contract';

/**
 * Same-origin transport for the authenticated Sessions view.
 *
 * URL building and payload validation belong to the shared
 * `session-contract.ts` module, which the server gateway uses too. This module
 * owns only the feature-specific response policy: the exact `not_configured`
 * deployment outcome and payload validation. Request policy and failure-code
 * mapping for the actual `fetch` belong to `read-gateway/client.ts`; each
 * fetcher takes an optional trailing transport so a test can pass a fake.
 *
 * The workspace is always the live Better Auth organization supplied by
 * `WorkspaceApp`; the server re-validates the session, membership, and pinned
 * relay for every request, so the query value is an assertion, not
 * authorization.
 */

export type SessionsFailureCode = ReadFailureCode | 'not_configured';

/** Shared fetch result; aborts stay a distinct outcome from a failure. */
export type SessionsRequest<T> = ReadResult<T, SessionsFailureCode>;

/**
 * The gateway's 503 body distinguishes a deployment with no relay configured
 * from an actual failure. Only the exact stable code is honoured; any other
 * body, status, or message stays a generic failure.
 */
function parseUnavailable(body: unknown): 'not_configured' | null {
  return typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    Object.keys(body).length === 1 &&
    body.error === 'not_configured'
    ? 'not_configured'
    : null;
}

/** Read the recent reviewed sessions for one workspace. */
export function fetchSessionList(
  orgId: string,
  signal: AbortSignal,
  fetchImpl?: ReadFetch,
): Promise<SessionsRequest<SessionList>> {
  return readSameOriginJson({
    path: sessionListUrl(orgId),
    signal,
    parse: parseSessionList,
    parseUnavailable,
    fetch: fetchImpl,
  });
}

/** Read one reviewed session, including its optional plain-text comments. */
export function fetchSessionDetail(
  orgId: string,
  sessionId: string,
  signal: AbortSignal,
  fetchImpl?: ReadFetch,
): Promise<SessionsRequest<SessionDetail>> {
  return readSameOriginJson({
    path: sessionDetailUrl(orgId, sessionId),
    signal,
    parse: parseSessionDetail,
    parseUnavailable,
    fetch: fetchImpl,
  });
}
