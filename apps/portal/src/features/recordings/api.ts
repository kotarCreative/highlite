import {
  parseRecordingArtifact,
  recordingDetailUrl,
  type RecordingArtifact,
} from '../../../convex/captures/recordingContract';

/**
 * Same-origin transport for the processed-recording artifact reader.
 *
 * URL building and payload validation belong to the shared
 * `convex/captures/recordingContract.ts` module, which the server gateway and the
 * workflow reader use too. This module owns only the browser request policy: no cache, no referrer,
 * same-origin credentials, and a stable mapping from transport failure to view
 * state. The workspace is the live Better Auth organization supplied by
 * `WorkspaceApp`; the server re-validates the session, membership, the
 * processed row, and the pinned processor for every request, so the query
 * value is an assertion, not authorization.
 */

export type RecordingsFailureCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'unavailable'
  | 'invalid_response';

export type RecordingsRequest<T> =
  | { status: 'ok'; data: T }
  | { status: 'error'; code: RecordingsFailureCode }
  | { status: 'aborted' };

function statusFailure(status: number): RecordingsFailureCode {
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

async function readJson(path: string, signal: AbortSignal): Promise<RecordingsRequest<unknown>> {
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
    return { status: 'error', code: statusFailure(response.status) };
  }

  try {
    return { status: 'ok', data: (await response.json()) as unknown };
  } catch (error) {
    if (isAbortError(error) || signal.aborted) return { status: 'aborted' };
    return { status: 'error', code: 'invalid_response' };
  }
}

/** Read the selected frames and narration for one processed recording. */
export async function fetchRecordingArtifact(
  orgId: string,
  sessionId: string,
  signal: AbortSignal,
): Promise<RecordingsRequest<RecordingArtifact>> {
  const result = await readJson(recordingDetailUrl(orgId, sessionId), signal);
  if (result.status !== 'ok') return result;

  const parsed = parseRecordingArtifact(result.data);
  return parsed ? { status: 'ok', data: parsed } : { status: 'error', code: 'invalid_response' };
}
