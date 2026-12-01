import { useConvexAuth, useQuery_experimental } from 'convex/react';

import { api } from '@/features/backend/api';
import type { QueuedRecordingsState } from '@/features/sessions/queued-recordings';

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
 * take down the compiled session list that shares the page.
 */
export function useQueuedRecordings(orgId: string): QueuedRecordingsState {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const result = useQuery_experimental({
    query: api.captureUploads.listQueued,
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
