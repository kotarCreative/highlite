import {
  readSameOriginJson,
  type ReadFailureCode,
  type ReadFetch,
  type ReadResult,
} from '@/features/read-gateway/client';
import {
  parseRecordingArtifact,
  recordingDetailUrl,
  type RecordingArtifact,
} from '../../../convex/captures/recordingContract';
import {
  parseRecordingInteractions,
  type RecordingInteractionEvidence,
} from './interaction-contract';

/**
 * Same-origin transport for the processed-recording artifact reader.
 *
 * URL building and payload validation belong to the shared
 * `convex/captures/recordingContract.ts` module, which the server gateway and
 * the workflow reader use too. This module owns only the feature-specific
 * response policy: payload validation. Request policy and failure-code mapping
 * for the actual `fetch` belong to `read-gateway/client.ts`; the fetcher takes
 * an optional trailing transport so a test can pass a fake.
 *
 * The workspace is the live Better Auth organization supplied by
 * `WorkspaceApp`; the server re-validates the session, membership, the
 * processed row, and the pinned processor for every request, so the query
 * value is an assertion, not authorization.
 */

export type RecordingsFailureCode = ReadFailureCode;

export type RecordingsRequest<T> = ReadResult<T, RecordingsFailureCode>;

/** Read the selected frames and narration for one processed recording. */
export function fetchRecordingArtifact(
  orgId: string,
  sessionId: string,
  signal: AbortSignal,
  fetchImpl?: ReadFetch,
): Promise<RecordingsRequest<RecordingArtifact>> {
  return readSameOriginJson({
    path: recordingDetailUrl(orgId, sessionId),
    signal,
    parse: parseRecordingArtifact,
    fetch: fetchImpl,
  });
}

export function fetchRecordingInteractions(
  orgId: string,
  sessionId: string,
  signal: AbortSignal,
  fetchImpl?: ReadFetch,
): Promise<RecordingsRequest<RecordingInteractionEvidence>> {
  return readSameOriginJson({
    path: `/api/recordings/${encodeURIComponent(sessionId)}/interactions?workspace=${encodeURIComponent(orgId)}`,
    signal,
    parse: parseRecordingInteractions,
    fetch: fetchImpl,
  });
}
