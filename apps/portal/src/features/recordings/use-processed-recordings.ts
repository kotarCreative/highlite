import { useCallback, useEffect, useState } from 'react';
import { useConvexAuth, useQuery_experimental } from 'convex/react';

import { api } from '@/features/backend/api';
import { fetchRecordingArtifact } from '@/features/recordings/api';
import type { RecordingsFailureCode, RecordingsRequest } from '@/features/recordings/api';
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

/**
 * Read terminal processing outcomes for the active workspace.
 *
 * The workspace subtree already waits for Convex authentication and a stable
 * active organization. This hook repeats the readiness guard so a query is
 * never sent while the signed session is still settling, and passes only the
 * stale-UI `expectedOrgId` assertion. The backend derives the tenant from live
 * Better Auth membership and returns only that tenant's results.
 */
export function useProcessedRecordings(orgId: string): ProcessedRecordingsState {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const result = useQuery_experimental({
    query: api.captureUploads.listProcessingResults,
    args: isLoading || !isAuthenticated ? 'skip' : { expectedOrgId: orgId },
  });

  if (result.status === 'success') {
    return { status: 'ready', recordings: result.data };
  }

  if (result.status === 'error') {
    return { status: 'unavailable' };
  }

  return { status: 'loading' };
}

export type RecordingResourceState =
  | { status: 'loading'; retry: () => void }
  | { status: 'ready'; data: RecordingArtifact; retry: () => void }
  | { status: 'error'; code: RecordingsFailureCode; retry: () => void };

type ArtifactState =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; data: RecordingArtifact }
  | { key: string; status: 'error'; code: RecordingsFailureCode };

const EMPTY_STATE: ArtifactState = { key: '', status: 'loading' };

/**
 * Read state for one recording artifact.
 *
 * The state is tagged with the key that produced it, so a workspace switch or
 * a different session id never renders the previous subject while the next
 * request is in flight. Each key owns one fetch and cancels it on cleanup;
 * there is no polling, interval, cache, or stored copy.
 */
export function useRecordingArtifact(orgId: string, sessionId: string): RecordingResourceState {
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${orgId}\u0000${sessionId}\u0000${attempt}`;
  const [state, setState] = useState<ArtifactState>(EMPTY_STATE);

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setState((current) =>
      current.key === requestKey && current.status === 'loading'
        ? current
        : { key: requestKey, status: 'loading' },
    );

    const load = (signal: AbortSignal): Promise<RecordingsRequest<RecordingArtifact>> =>
      fetchRecordingArtifact(orgId, sessionId, signal);

    void load(controller.signal)
      .then((result) => {
        if (controller.signal.aborted || result.status === 'aborted') return;
        if (result.status === 'ok') {
          setState({ key: requestKey, status: 'ready', data: result.data });
          return;
        }
        setState({ key: requestKey, status: 'error', code: result.code });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ key: requestKey, status: 'error', code: 'unavailable' });
      });

    return () => {
      controller.abort();
    };
  }, [orgId, requestKey, sessionId]);

  // A mismatched key means this render belongs to a new workspace, session, or
  // retry; exposing the old subject for even one frame would leak stale data.
  if (state.key !== requestKey) {
    return { status: 'loading', retry };
  }

  if (state.status === 'ready') {
    return { status: 'ready', data: state.data, retry };
  }

  if (state.status === 'error') {
    return { status: 'error', code: state.code, retry };
  }

  return { status: 'loading', retry };
}
