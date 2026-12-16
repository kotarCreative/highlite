import { useCallback, useEffect, useState } from 'react';
import { useConvexAuth, useQuery_experimental } from 'convex/react';

import { api } from '@/features/backend/api';
import { useReadResource } from '@/features/read-gateway/use-read-resource';
import type { ReadResourceState } from '@/features/read-gateway/use-read-resource';
import { fetchRecordingArtifact, fetchRecordingInteractions } from '@/features/recordings/api';
import type { RecordingsFailureCode } from '@/features/recordings/api';
import type { RecordingArtifact } from '../../../convex/captures/recordingContract';

/**
 * One terminal processing outcome for the active workspace. This is the
 * backend result DTO: it carries labels and the result state only, never a
 * frame, transcript, storage location, or credential. Frame content is read
 * separately through the authenticated artifact gateway.
 */
export interface ProcessedRecording {
  sessionId: string;
  createdAt: number;
  expiresAt: number;
  metadata: Record<string, string>;
  status: 'processed' | 'failed';
}

export type ProcessedRecordingsState =
  | { status: 'loading' }
  | { status: 'ready'; recordings: readonly ProcessedRecording[] }
  | { status: 'unavailable' };

export type ProcessedRecordingsResource = ProcessedRecordingsState & {
  retry: () => void;
};

/**
 * Read terminal processing outcomes for the active workspace.
 *
 * The workspace subtree already waits for Convex authentication and a stable
 * active organization. This hook repeats the readiness guard so a query is
 * never sent while the signed session is still settling, and passes only the
 * stale-UI `expectedOrgId` assertion. The backend derives the tenant from live
 * Better Auth membership and returns only that tenant's results. Retry
 * resubscribes only this query; sibling reads keep their own subscriptions.
 */
export function useProcessedRecordings(orgId: string): ProcessedRecordingsResource {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const [retryState, setRetryState] = useState({ skip: false, attempt: 0 });
  const retry = useCallback(() => {
    setRetryState((current) => ({ skip: true, attempt: current.attempt + 1 }));
  }, []);

  useEffect(() => {
    if (!retryState.skip) return;
    setRetryState((current) => (current.skip ? { ...current, skip: false } : current));
  }, [retryState]);

  const result = useQuery_experimental({
    query: api.captureUploads.listProcessingResults,
    args: isLoading || !isAuthenticated || retryState.skip ? 'skip' : { expectedOrgId: orgId },
  });

  if (result.status === 'success') {
    return { status: 'ready', recordings: result.data, retry };
  }

  if (result.status === 'error') {
    return { status: 'unavailable', retry };
  }

  return { status: 'loading', retry };
}

export type RecordingResourceState = ReadResourceState<RecordingArtifact, RecordingsFailureCode>;

/**
 * Read state for one recording artifact.
 *
 * The shared `read-gateway/use-read-resource` hook owns the keyed state and
 * abort lifecycle: a workspace switch or a different session id never renders
 * the previous subject while the next request is in flight, and retry remounts
 * only the request. There is no polling, interval, cache, or stored copy.
 */
export function useRecordingArtifact(orgId: string, sessionId: string): RecordingResourceState {
  const load = useCallback(
    (signal: AbortSignal) => fetchRecordingArtifact(orgId, sessionId, signal),
    [orgId, sessionId],
  );
  return useReadResource(`${orgId}\u0000${sessionId}`, load);
}

export function useRecordingInteractions(orgId: string, sessionId: string) {
  const load = useCallback(
    (signal: AbortSignal) => fetchRecordingInteractions(orgId, sessionId, signal),
    [orgId, sessionId],
  );
  return useReadResource(`${orgId}\u0000${sessionId}`, load);
}
