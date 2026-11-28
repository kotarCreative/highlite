import { Images } from 'lucide-react';

import { EmptyState } from '@/components/portal/state-panel';
import { SessionList, SessionListSkeleton } from '@/features/sessions/session-list';
import { SessionsHeading } from '@/features/sessions/sessions-heading';
import { SessionsErrorNotice } from '@/features/sessions/sessions-notice';
import { useSessionList } from '@/features/sessions/use-sessions';

interface SessionsPageProps {
  orgId: string;
}

/**
 * Read-only list of recent sessions for the active workspace.
 *
 * Every role may open this view. The server verifies the session, current
 * membership, and workspace on each request; this page has no admin controls
 * and keeps no local copy of the response.
 */
export function SessionsPage({ orgId }: SessionsPageProps) {
  const sessions = useSessionList(orgId);

  return (
    <div className="space-y-8">
      <SessionsHeading title="Sessions" description="Browser sessions sent from your sites." />

      <section aria-label="Sessions" className="space-y-3">
        {sessions.status === 'loading' ? (
          <SessionListSkeleton />
        ) : sessions.status === 'error' ? (
          <SessionsErrorNotice code={sessions.code} subject="list" onRetry={sessions.retry} />
        ) : sessions.data.sessions.length === 0 ? (
          <EmptyState
            icon={Images}
            titleAs="h2"
            title="No sessions yet"
            description="Sessions appear here after someone sends a capture from your site."
          />
        ) : (
          <SessionList sessions={sessions.data.sessions} truncated={sessions.data.truncated} />
        )}
      </section>
    </div>
  );
}
