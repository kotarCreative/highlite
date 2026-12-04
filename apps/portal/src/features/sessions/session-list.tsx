import { Link } from '@tanstack/react-router';
import { CalendarDays, ChevronRight, Globe2, Images, Info, Timer } from 'lucide-react';

import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  formatDuration,
  formatSessionDate,
  sessionDisplayTitle,
  sessionHost,
} from '@/features/sessions/format';
import type { SessionRow } from '@/features/sessions/session-contract';

function SessionRowLink({ session }: { session: SessionRow }) {
  const host = sessionHost(session.pageUrl);
  const summary = session.summary?.trim();

  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: session.sessionId }}
      className="group block rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:border-foreground/25 hover:bg-accent/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none sm:p-5"
    >
      <div className="flex items-start gap-3 sm:gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <h2 className="min-w-0 font-serif text-lg leading-snug font-semibold break-words text-foreground">
            {sessionDisplayTitle(session)}
          </h2>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays aria-hidden="true" className="size-3.5 shrink-0" />
              {formatSessionDate(session.receivedAtMs)}
            </span>
            {host ? (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Globe2 aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate" title={host}>
                  {host}
                </span>
              </span>
            ) : null}
          </div>

          {summary ? (
            <p className="line-clamp-2 max-w-3xl text-sm leading-6 text-muted-foreground">
              {summary}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Images aria-hidden="true" className="size-3.5 shrink-0" />
              {session.frameCount} {session.frameCount === 1 ? 'screenshot' : 'screenshots'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Timer aria-hidden="true" className="size-3.5 shrink-0" />
              {formatDuration(session.durationMs)}
            </span>
          </div>
        </div>

        <ChevronRight
          aria-hidden="true"
          className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
        />
      </div>
    </Link>
  );
}

export function SessionList({
  sessions,
  truncated,
}: {
  sessions: SessionRow[];
  truncated: boolean;
}) {
  return (
    <div className="space-y-3">
      {truncated ? (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <p>Showing the most recent sessions. Older sessions aren’t listed here.</p>
        </div>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {sessions.map((session, index) => (
          <SessionRowLink key={`${session.sessionId}:${index}`} session={session} />
        ))}
      </div>
    </div>
  );
}

export function SessionListSkeleton() {
  return (
    <div
      className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading sessions</span>
      {[0, 1, 2].map((index) => (
        <Card key={index} className="gap-3 py-4 shadow-sm">
          <CardHeader className="gap-2 px-4 sm:px-5">
            <Skeleton className="h-5 w-52 max-w-full" />
            <Skeleton className="h-4 w-40 max-w-full" />
          </CardHeader>
          <CardContent className="space-y-2 px-4 sm:px-5">
            <Skeleton className="h-4 w-full max-w-2xl" />
            <Skeleton className="h-4 w-48 max-w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
