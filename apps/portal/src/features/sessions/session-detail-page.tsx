import { Download } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { PageBackLink, PageHeading } from '@/components/portal/page-heading';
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

function SessionDetailView({ session, orgId }: { session: SessionDetail; orgId: string }) {
  const host = sessionHost(session.pageUrl);
  const bundleUrl = sessionBundleUrl(orgId, session.sessionId);
  const size = formatBytes(session.bytes);
  const timing =
    session.durationMs === undefined ? size : `${formatDuration(session.durationMs)} · ${size}`;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <PageBackLink to="/sessions">All sessions</PageBackLink>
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
      </div>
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
      <div className="space-y-3" aria-hidden="true">
        <Skeleton className="h-5 w-24" />
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b pb-5">
          <div className="min-w-0 max-w-prose space-y-2">
            <Skeleton className="h-9 w-96 max-w-full" />
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
              <Skeleton className="h-5 w-28" />
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-5 w-24" />
            </div>
          </div>
          <Skeleton className="h-9 w-32 rounded-md" />
        </div>
      </div>

      <section className="space-y-3" aria-hidden="true">
        <Skeleton className="h-7 w-36" />
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <figure key={index} className="min-w-0">
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
                <div className="p-3 sm:p-4">
                  <Skeleton className="aspect-[16/10] w-full rounded-lg" />
                </div>
                <figcaption className="space-y-1 border-t border-border/70 px-4 py-3.5 sm:px-5 sm:py-4">
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-4 w-3/4 max-w-full" />
                </figcaption>
              </div>
            </figure>
          ))}
        </div>
      </section>

      <div
        className="grid items-start gap-5 lg:grid-cols-[repeat(auto-fit,minmax(min(100%,26rem),1fr))]"
        aria-hidden="true"
      >
        {[0, 1].map((index) => (
          <div key={index} className="rounded-xl border bg-card py-6 shadow-sm">
            <div className="space-y-3 px-6">
              <Skeleton className="h-6 w-32" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            </div>
          </div>
        ))}
      </div>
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
        <PageBackLink to="/sessions">All sessions</PageBackLink>
        <SessionsErrorNotice code={session.code} subject="session" onRetry={session.retry} />
      </div>
    );
  }

  return <SessionDetailView session={session.data} orgId={orgId} />;
}
