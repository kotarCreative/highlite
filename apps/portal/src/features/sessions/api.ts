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
 * owns only the browser request policy: no cache, no referrer, same-origin
 * credentials, and a stable mapping from transport failure to view state.
 *
 * The workspace is always the live Better Auth organization supplied by
 * `WorkspaceApp`; the server re-validates the session, membership, and pinned
 * relay for every request, so the query value is an assertion, not
 * authorization.
 */

export type SessionsFailureCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'unavailable'
  | 'invalid_response'
  /** This deployment has no legacy relay read configuration. */
  | 'not_configured';

/**
 * Shared fetch result. Aborts are a distinct outcome because a workspace
 * switch or navigation must not surface as an error.
 */
export type SessionsRequest<T> =
  | { status: 'ok'; data: T }
  | { status: 'error'; code: SessionsFailureCode }
  | { status: 'aborted' };

function statusFailure(status: number): SessionsFailureCode {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'not_found';
  return 'unavailable';
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * The gateway's 503 body distinguishes a deployment with no relay configured
 * from an actual failure. Only the exact stable code is honoured; any other
 * body, status, or message stays a generic failure.
 */
function isNotConfiguredBody(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    (body as { error?: unknown }).error === 'not_configured'
  );
}

async function readJson(path: string, signal: AbortSignal): Promise<SessionsRequest<unknown>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      signal,
    });
  } catch (error) {
    if (isAbortError(error) || signal.aborted) return { status: 'aborted' };
    return { status: 'error', code: 'unavailable' };
  }

  if (!response.ok) {
    if (response.status === 503) {
      try {
        if (isNotConfiguredBody(await response.json())) {
          return { status: 'error', code: 'not_configured' };
        }
      } catch (error) {
        if (isAbortError(error) || signal.aborted) return { status: 'aborted' };
      }
    }
    return { status: 'error', code: statusFailure(response.status) };
  }

  try {
    return { status: 'ok', data: (await response.json()) as unknown };
  } catch (error) {
    if (isAbortError(error) || signal.aborted) return { status: 'aborted' };
    return { status: 'error', code: 'invalid_response' };
  }
}

/** Read the recent reviewed sessions for one workspace. */
export async function fetchSessionList(
  orgId: string,
  signal: AbortSignal,
): Promise<SessionsRequest<SessionList>> {
  const result = await readJson(sessionListUrl(orgId), signal);
  if (result.status !== 'ok') return result;

  const parsed = parseSessionList(result.data);
  return parsed ? { status: 'ok', data: parsed } : { status: 'error', code: 'invalid_response' };
}

/** Read one reviewed session, including its optional plain-text comments. */
export async function fetchSessionDetail(
  orgId: string,
  sessionId: string,
  signal: AbortSignal,
): Promise<SessionsRequest<SessionDetail>> {
  const result = await readJson(sessionDetailUrl(orgId, sessionId), signal);
  if (result.status !== 'ok') return result;

  const parsed = parseSessionDetail(result.data);
  return parsed ? { status: 'ok', data: parsed } : { status: 'error', code: 'invalid_response' };
}
