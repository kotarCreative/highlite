import { useCallback, useEffect, useState } from 'react';
import { useConvexAuth, useQuery_experimental } from 'convex/react';

import { api } from '@/features/backend/api';
import type { QueuedRecordingsState } from '@/features/sessions/queued-recordings';

export type QueuedRecordingsResource = QueuedRecordingsState & {
  retry: () => void;
};

/**
 * Read the raw-source queue for the active workspace.
 *
 * The workspace subtree already waits for Convex authentication and a stable
 * active organization. This hook repeats the readiness guard so a query is
 * never sent while the signed session is still settling, and passes only the
 * stale-UI `expectedOrgId` assertion. The backend derives the tenant from live
 * Better Auth membership and returns only that tenant's queued rows.
 *
 * A failed or not-yet-deployed read is reported as `unavailable`; it must not
 * take down the compiled session list that shares the page. Retry resubscribes
 * only this query; sibling reads keep their own subscriptions.
 */
export function useQueuedRecordings(orgId: string): QueuedRecordingsResource {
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
    query: api.captureUploads.listQueued,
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
