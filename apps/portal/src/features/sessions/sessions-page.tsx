import { PageHeading } from '@/components/portal/page-heading';
import { useProcessedRecordings } from '@/features/recordings/use-processed-recordings';
import { UnifiedSessionsList } from '@/features/sessions/session-list';
import type { UnifiedSessionsListProps } from '@/features/sessions/session-list';
import { useQueuedRecordings } from '@/features/sessions/use-queued-recordings';
import { useSessionList } from '@/features/sessions/use-sessions';

interface SessionsPageProps {
  orgId: string;
}

/**
 * Read-only list of recent sessions for the active workspace.
 *
 * Every role may open this view. The server verifies the session, current
 * membership, and workspace on each request; this page has no admin controls
 * and keeps no local copy of the response. Processed recordings, the raw-source
 * queue, and compiled relay sessions keep separate read adapters and retries
 * but appear in one unified, newest-first list.
 */
export function SessionsPage({ orgId }: SessionsPageProps) {
  const sessions = useSessionList(orgId);
  const processedRecordings = useProcessedRecordings(orgId);
  const queuedRecordings = useQueuedRecordings(orgId);

  return (
    <SessionsPageView
      sessions={sessions}
      processedRecordings={processedRecordings}
      queuedRecordings={queuedRecordings}
      onRetryProcessedRecordings={processedRecordings.retry}
      onRetryQueuedRecordings={queuedRecordings.retry}
    />
  );
}

/**
 * Presentation for the Sessions view.
 *
 * Processed recordings from the workspace processor, the raw-source queue, and
 * the legacy relay list remain separate reads, but render as one unified list.
 * A deployment without compiled-session reads omits that source entirely
 * instead of showing a connection error; a configured deployment keeps its
 * error and retry while other available rows remain visible.
 */
export function SessionsPageView(props: UnifiedSessionsListProps) {
  return (
    <div className="space-y-8">
      <PageHeading
        title="Sessions"
        description="Review processed recordings, queued sources, and compiled sessions for this workspace."
      />

      <UnifiedSessionsList {...props} />
    </div>
  );
}
