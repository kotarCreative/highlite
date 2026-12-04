import { Images } from 'lucide-react';
import type { ReactNode } from 'react';

import { EmptyState } from '@/components/portal/state-panel';
import { PageHeading } from '@/components/portal/page-heading';
import { ProcessedRecordingsPanel } from '@/features/recordings/processed-recordings-panel';
import { QueuedRecordingsPanel } from '@/features/sessions/queued-recordings-panel';
import { SessionList, SessionListSkeleton } from '@/features/sessions/session-list';
import { SessionsErrorNotice } from '@/features/sessions/sessions-notice';
import type { SessionsResource } from '@/features/sessions/use-sessions';
import { useSessionList } from '@/features/sessions/use-sessions';
import type { SessionList as SessionListDto } from '@/features/sessions/session-contract';

interface SessionsPageProps {
  orgId: string;
}

/**
 * True only when the gateway reported that this deployment has no compiled
 * session read configuration. A configured deployment whose relay fails keeps
 * `unavailable`, so a real failure is never shown as "not set up".
 */
function isCompiledSessionsUnconfigured(sessions: SessionsResource<SessionListDto>): boolean {
  return sessions.status === 'error' && sessions.code === 'not_configured';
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
  const compiledSessionsAvailable = !isCompiledSessionsUnconfigured(sessions);

  return (
    <SessionsPageView
      sessions={sessions}
      processedRecordings={<ProcessedRecordingsPanel orgId={orgId} />}
      queuedRecordings={
        <QueuedRecordingsPanel
          orgId={orgId}
          compiledSessionsAvailable={compiledSessionsAvailable}
        />
      }
    />
  );
}

/**
 * Presentation for the Sessions view.
 *
 * Processed recordings from the workspace processor and the raw-source queue
 * are separate from the legacy relay list. A deployment without compiled-
 * session reads omits that section entirely instead of showing a connection
 * error: the queued and processed sections then carry the empty and setup
 * information. A configured deployment keeps the list, its loading state, and
 * its retryable error.
 */
export function SessionsPageView({
  sessions,
  processedRecordings,
  queuedRecordings,
}: {
  sessions: SessionsResource<SessionListDto>;
  processedRecordings?: ReactNode;
  queuedRecordings: ReactNode;
}) {
  return (
    <div className="space-y-8">
      <PageHeading
        title="Sessions"
        description="Review processed recordings and check what’s still in the queue."
      />

      {processedRecordings}

      {queuedRecordings}

      {isCompiledSessionsUnconfigured(sessions) ? null : (
        <CompiledSessionsSection sessions={sessions} />
      )}
    </div>
  );
}

function CompiledSessionsSection({ sessions }: { sessions: SessionsResource<SessionListDto> }) {
  return (
    <section aria-labelledby="compiled-sessions-heading" className="space-y-3">
      <div className="space-y-1">
        <h2
          id="compiled-sessions-heading"
          className="font-serif text-xl font-semibold tracking-tight text-foreground"
        >
          Compiled sessions
        </h2>
        <p className="text-sm leading-6 text-muted-foreground">
          Browser-compiled sessions sent to your relay.
        </p>
      </div>

      {sessions.status === 'loading' ? (
        <SessionListSkeleton />
      ) : sessions.status === 'error' ? (
        <SessionsErrorNotice code={sessions.code} subject="list" onRetry={sessions.retry} />
      ) : sessions.data.sessions.length === 0 ? (
        <EmptyState
          icon={Images}
          titleAs="h2"
          title="No sessions yet"
          description="Captures sent by standalone clients appear here."
        />
      ) : (
        <SessionList sessions={sessions.data.sessions} truncated={sessions.data.truncated} />
      )}
    </section>
  );
}
