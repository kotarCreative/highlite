import { Link } from '@tanstack/react-router';
import { ArrowLeft, Download } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { PageHeading } from '@/components/portal/page-heading';
import { Skeleton } from '@/components/ui/skeleton';
import { sessionBundleUrl, type SessionDetail } from '@/features/sessions/session-contract';
import {
  formatBytes,
  formatDuration,
  formatSessionDate,
  sessionDisplayTitle,
  sessionHost,
} from '@/features/sessions/format';
import { SessionFrameStrip } from '@/features/sessions/session-frames';
import { SessionCommentsCard, SessionSummaryCard } from '@/features/sessions/session-notes';
import { SessionsErrorNotice } from '@/features/sessions/sessions-notice';
import { useSessionDetail } from '@/features/sessions/use-sessions';

function BackToSessions() {
  return (
    <Link
      to="/sessions"
      className="focus-ring inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft aria-hidden="true" className="size-4" />
      All sessions
    </Link>
  );
}

function SessionDetailView({ session, orgId }: { session: SessionDetail; orgId: string }) {
  const host = sessionHost(session.pageUrl);
  const bundleUrl = sessionBundleUrl(orgId, session.sessionId);
  const size = formatBytes(session.bytes);
  const timing =
    session.durationMs === undefined ? size : `${formatDuration(session.durationMs)} · ${size}`;

  return (
    <div className="space-y-6">
      <BackToSessions />

      <PageHeading
        title={sessionDisplayTitle(session)}
        description={
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span>{formatSessionDate(session.receivedAtMs)}</span>
            {host ? <span>{host}</span> : null}
            <span>{timing}</span>
          </div>
        }
        actions={
          <Button asChild>
            <a
              href={bundleUrl}
              download
              referrerPolicy="no-referrer"
              aria-label="Download the session ZIP"
            >
              <Download aria-hidden="true" className="size-4" />
              Download ZIP
            </a>
          </Button>
        }
      />

      <section aria-labelledby="session-screenshots-heading" className="space-y-3">
        <h2
          id="session-screenshots-heading"
          className="font-serif text-xl font-semibold tracking-tight text-foreground"
        >
          Screenshots
        </h2>
        <SessionFrameStrip
          key={`${orgId}:${session.sessionId}`}
          orgId={orgId}
          sessionId={session.sessionId}
          frameCount={session.frameCount}
          frameNarration={session.frameNarration}
        />
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[repeat(auto-fit,minmax(min(100%,26rem),1fr))]">
        <SessionCommentsCard comments={session.comments} />
        <SessionSummaryCard summary={session.summary} />
      </div>
    </div>
  );
}

function SessionDetailSkeleton() {
  return (
    <div className="space-y-6" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading session</span>
      <Skeleton className="h-5 w-24" />
      <div className="space-y-3">
        <Skeleton className="h-9 w-96 max-w-full" />
        <Skeleton className="h-4 w-64 max-w-full" />
        <Skeleton className="h-4 w-40 max-w-full" />
      </div>
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

interface SessionDetailPageProps {
  orgId: string;
  sessionId: string;
}

/**
 * Detail view for one session in the active workspace.
 *
 * The hook aborts the previous request when the workspace or session id
 * changes, so a switch never paints the prior session's title, images, or
 * comments while the new read is in flight.
 */
export function SessionDetailPage({ orgId, sessionId }: SessionDetailPageProps) {
  const session = useSessionDetail(orgId, sessionId);

  if (session.status === 'loading') {
    return <SessionDetailSkeleton />;
  }

  if (session.status === 'error') {
    return (
      <div className="space-y-6">
        <BackToSessions />
        <SessionsErrorNotice code={session.code} subject="session" onRetry={session.retry} />
      </div>
    );
  }

  return <SessionDetailView session={session.data} orgId={orgId} />;
}
