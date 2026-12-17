import { Link } from '@tanstack/react-router';
import {
  CalendarDays,
  ChevronRight,
  CircleCheck,
  Globe2,
  Hourglass,
  Images,
  Info,
  RefreshCw,
  Search,
  Timer,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { RecordingLabels } from '@/features/recordings/processed-recordings';
import type {
  ProcessedRecording,
  ProcessedRecordingsState,
} from '@/features/recordings/use-processed-recordings';
import {
  formatBytes,
  formatDuration,
  formatSessionDate,
  sessionDisplayTitle,
  sessionHost,
} from '@/features/sessions/format';
import { SessionsErrorNotice } from '@/features/sessions/sessions-notice';
import type {
  SessionList as SessionListDto,
  SessionRow,
} from '@/features/sessions/session-contract';
import type { QueuedRecording, QueuedRecordingsState } from '@/features/sessions/queued-recordings';
import type { SessionsResource } from '@/features/sessions/use-sessions';

export type UnifiedSessionRow =
  | { kind: 'compiled'; key: string; timestamp: number; session: SessionRow }
  | { kind: 'processed'; key: string; timestamp: number; recording: ProcessedRecording }
  | { kind: 'queued'; key: string; timestamp: number; recording: QueuedRecording };

export interface UnifiedSessionsData {
  sessions: SessionsResource<SessionListDto>;
  processedRecordings: ProcessedRecordingsState;
  queuedRecordings: QueuedRecordingsState;
}

export interface UnifiedSessionsListProps extends UnifiedSessionsData {
  onRetryProcessedRecordings: () => void;
  onRetryQueuedRecordings: () => void;
}

/**
 * True only when the gateway reported that this deployment has no compiled
 * session read configuration. A configured deployment whose relay fails keeps
 * `unavailable`, so a real failure is never shown as "not set up".
 */
export function isCompiledSessionsUnconfigured(
  sessions: SessionsResource<SessionListDto>,
): boolean {
  return sessions.status === 'error' && sessions.code === 'not_configured';
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Combine the three independent read sources into one newest-first row set.
 * Each read stays separate and bounded; this only merges already-authorized
 * display DTOs for the active workspace.
 */
export function buildUnifiedSessionRows({
  sessions,
  processedRecordings,
  queuedRecordings,
}: UnifiedSessionsData): UnifiedSessionRow[] {
  const rows: UnifiedSessionRow[] = [];

  if (sessions.status === 'ready') {
    for (const session of sessions.data.sessions) {
      rows.push({
        kind: 'compiled',
        key: `compiled:${session.sessionId}`,
        timestamp: session.receivedAtMs,
        session,
      });
    }
  }

  if (processedRecordings.status === 'ready') {
    for (const recording of processedRecordings.recordings) {
      rows.push({
        kind: 'processed',
        key: `processed:${recording.sessionId}`,
        timestamp: recording.createdAt,
        recording,
      });
    }
  }

  if (queuedRecordings.status === 'ready') {
    for (const recording of queuedRecordings.recordings) {
      rows.push({
        kind: 'queued',
        key: `queued:${recording.sessionId}`,
        timestamp: recording.createdAt,
        recording,
      });
    }
  }

  return rows.sort((left, right) => {
    if (left.timestamp !== right.timestamp) return right.timestamp - left.timestamp;
    return compareText(left.key, right.key);
  });
}

function sessionRowSearchText(row: UnifiedSessionRow): string {
  if (row.kind === 'compiled') {
    return [
      row.session.sessionId,
      row.session.pageTitle ?? '',
      row.session.pageUrl ?? '',
      row.session.summary ?? '',
    ]
      .join(' ')
      .toLowerCase();
  }

  const labelText = Object.entries(row.recording.metadata)
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, value]) => [`${key}=${value}`, key, value])
    .join(' ');

  return `${row.recording.sessionId} ${labelText}`.toLowerCase();
}

/** Generic label/value filter over the already-bounded unified rows. */
export function filterUnifiedSessionRows(
  rows: readonly UnifiedSessionRow[],
  query: string,
): readonly UnifiedSessionRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => sessionRowSearchText(row).includes(needle));
}

type SessionStateTone = 'processed' | 'failed' | 'queued' | 'compiled';

const STATE_INDICATORS: Record<
  SessionStateTone,
  { icon: LucideIcon; label: string; className: string }
> = {
  processed: { icon: CircleCheck, label: 'Processed', className: 'text-success' },
  failed: { icon: TriangleAlert, label: 'Processing failed', className: 'text-destructive' },
  queued: { icon: Hourglass, label: 'Awaiting processing', className: 'text-warning' },
  compiled: { icon: Images, label: 'Compiled session', className: 'text-primary' },
};

function SessionStateIcon({ state }: { state: SessionStateTone }) {
  const { icon: Icon, label, className } = STATE_INDICATORS[state];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center justify-center ${className}`}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function CompiledSessionRow({ session }: { session: SessionRow }) {
  const host = sessionHost(session.pageUrl);
  const summary = session.summary?.trim();

  return (
    <li>
      <Link
        to="/sessions/$sessionId"
        params={{ sessionId: session.sessionId }}
        className="group block px-3 py-3 transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:px-4"
      >
        <div className="flex items-start gap-3 sm:gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex min-w-0 items-start gap-2">
              <span className="mt-1 inline-flex shrink-0">
                <SessionStateIcon state="compiled" />
              </span>
              <h3 className="min-w-0 font-serif text-lg leading-snug font-semibold break-words text-foreground">
                {sessionDisplayTitle(session)}
              </h3>
            </div>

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
    </li>
  );
}

function ProcessedRecordingRow({ recording }: { recording: ProcessedRecording }) {
  const failed = recording.status === 'failed';
  const content = (
    <div className="flex items-start gap-3 sm:gap-4">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <SessionStateIcon state={failed ? 'failed' : 'processed'} />
          <span className="text-xs text-muted-foreground">
            {formatSessionDate(recording.createdAt)}
          </span>
          <span className="text-xs text-muted-foreground">
            Available until {formatSessionDate(recording.expiresAt)}
          </span>
        </div>

        <p className="text-xs leading-5 text-muted-foreground">
          <span className="font-medium text-foreground">Session ID</span>{' '}
          <code className="font-mono break-all select-all text-foreground">
            {recording.sessionId}
          </code>
        </p>

        <RecordingLabels metadata={recording.metadata} />

        {failed ? (
          <p className="text-xs leading-5 text-muted-foreground">
            This recording couldn’t be processed, so there are no frames to show. Processing isn’t
            retried from the portal.
          </p>
        ) : null}
      </div>

      {failed ? null : (
        <ChevronRight
          aria-hidden="true"
          className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
        />
      )}
    </div>
  );

  if (failed) {
    return <li className="px-3 py-3 sm:px-4">{content}</li>;
  }

  return (
    <li>
      <Link
        to="/sessions/recordings/$sessionId"
        params={{ sessionId: recording.sessionId }}
        className="group block px-3 py-3 transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:px-4"
      >
        {content}
      </Link>
    </li>
  );
}

function QueuedRecordingRow({ recording }: { recording: QueuedRecording }) {
  return (
    <li className="px-3 py-3 sm:px-4">
      <div className="flex items-start gap-3 sm:gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <SessionStateIcon state="queued" />
            <span className="text-xs text-muted-foreground">
              {formatSessionDate(recording.createdAt)} · {formatBytes(recording.sizeBytes)}
            </span>
          </div>

          <p className="text-xs leading-5 text-muted-foreground">
            <span className="font-medium text-foreground">Session ID</span>{' '}
            <code className="font-mono break-all select-all text-foreground">
              {recording.sessionId}
            </code>
          </p>

          <RecordingLabels metadata={recording.metadata} ariaLabel="Session labels" />
        </div>
      </div>
    </li>
  );
}

function UnifiedSessionRowItem({ row }: { row: UnifiedSessionRow }) {
  if (row.kind === 'compiled') return <CompiledSessionRow session={row.session} />;
  if (row.kind === 'processed') return <ProcessedRecordingRow recording={row.recording} />;
  return <QueuedRecordingRow recording={row.recording} />;
}

/**
 * Bounded list plus its local generic filter. Exported separately so the
 * empty-versus-no-match filter states can be exercised without a browser.
 */
export function UnifiedSessionRows({
  rows,
  filter,
  onFilterChange,
}: {
  rows: readonly UnifiedSessionRow[];
  filter: string;
  onFilterChange: (value: string) => void;
}) {
  const filtered = filterUnifiedSessionRows(rows, filter);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-0 max-w-sm flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
            placeholder="Filter sessions"
            aria-label="Filter sessions"
            autoComplete="off"
            spellCheck={false}
            className="pl-9"
          />
        </div>
        {filter ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onFilterChange('')}>
            <X aria-hidden="true" className="size-4" />
            Clear filter
          </Button>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        Showing {filtered.length} of {rows.length} {rows.length === 1 ? 'session' : 'sessions'}.
      </p>

      {filtered.length === 0 ? (
        <StatePanel
          compact
          icon={Search}
          title="No sessions match this filter"
          description="Try a different label, title, or value, or clear the filter."
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => onFilterChange('')}>
              Clear filter
            </Button>
          }
        />
      ) : (
        <ul role="list" className="divide-y divide-border border-y border-border">
          {filtered.map((row, index) => (
            <UnifiedSessionRowItem key={`${row.key}:${index}`} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One unified sessions list for the active workspace.
 *
 * The three read sources stay independent: each keeps its own loading, error,
 * retry, and bounded DTO. Available rows are merged newest-first, and a source
 * failure never hides rows from another source. Compiled-session reads are
 * omitted only when the deployment has no compiled-session configuration.
 */
export function UnifiedSessionsList({
  sessions,
  processedRecordings,
  queuedRecordings,
  onRetryProcessedRecordings,
  onRetryQueuedRecordings,
}: UnifiedSessionsListProps) {
  const [filter, setFilter] = useState('');
  const compiledUnconfigured = isCompiledSessionsUnconfigured(sessions);
  const rows = buildUnifiedSessionRows({ sessions, processedRecordings, queuedRecordings });
  const hasRows = rows.length > 0;

  const errorNotices: ReactNode[] = [];
  if (sessions.status === 'error' && !compiledUnconfigured) {
    errorNotices.push(
      <SessionsErrorNotice
        key="compiled"
        code={sessions.code}
        subject="list"
        onRetry={sessions.retry}
      />,
    );
  }
  if (processedRecordings.status === 'unavailable') {
    errorNotices.push(
      <StatePanel
        key="processed"
        compact
        icon={Images}
        title="Couldn’t load processed recordings"
        description="The result list couldn’t be read. Retrying reloads this list only; it doesn’t re-run processing."
        action={
          <Button type="button" variant="outline" size="sm" onClick={onRetryProcessedRecordings}>
            <RefreshCw aria-hidden="true" className="size-4" />
            Try again
          </Button>
        }
      />,
    );
  }
  if (queuedRecordings.status === 'unavailable') {
    errorNotices.push(
      <StatePanel
        key="queued"
        compact
        icon={Hourglass}
        title="Couldn’t check queued recordings"
        description="Retrying reloads the queue only."
        action={
          <Button type="button" variant="outline" size="sm" onClick={onRetryQueuedRecordings}>
            <RefreshCw aria-hidden="true" className="size-4" />
            Try again
          </Button>
        }
      />,
    );
  }

  const loadingMessages: string[] = [];
  if (sessions.status === 'loading') {
    loadingMessages.push('Loading compiled sessions…');
  }
  if (processedRecordings.status === 'loading') {
    loadingMessages.push('Checking processed recordings…');
  }
  if (queuedRecordings.status === 'loading') {
    loadingMessages.push('Checking queued recordings…');
  }

  const loading = loadingMessages.length > 0;
  const showEmpty = !hasRows && !loading && errorNotices.length === 0;

  return (
    <div className="space-y-4">
      {errorNotices.length > 0 ? <div className="space-y-3">{errorNotices}</div> : null}

      {!hasRows && loading ? <SessionListSkeleton /> : null}

      {showEmpty ? (
        <EmptyState
          icon={Images}
          titleAs="h2"
          title="No sessions yet"
          description={
            compiledUnconfigured
              ? 'New recordings appear here after someone selects Stop & upload on your site.'
              : 'Processed recordings from the workspace processor, queued sources, and compiled sessions appear here.'
          }
        />
      ) : null}

      {hasRows ? (
        <div className="space-y-3">
          {loading ? (
            <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
              {loadingMessages.join(' ')}
            </p>
          ) : null}

          {sessions.status === 'ready' && sessions.data.truncated ? (
            <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
              <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              <p>Showing the most recent sessions. Older sessions aren’t listed here.</p>
            </div>
          ) : null}

          <UnifiedSessionRows rows={rows} filter={filter} onFilterChange={setFilter} />
        </div>
      ) : null}
    </div>
  );
}

export function SessionListSkeleton() {
  return (
    <div className="space-y-3" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading sessions</span>
      <div className="flex flex-wrap items-end gap-2" aria-hidden="true">
        <Skeleton className="h-9 w-full max-w-sm rounded-md" />
      </div>
      <div className="space-y-3" aria-hidden="true">
        <Skeleton className="h-3 w-32" />
        <div className="divide-y divide-border border-y border-border">
          <div className="flex items-start gap-3 px-3 py-3 sm:gap-4 sm:px-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex min-w-0 items-start gap-2">
                <Skeleton className="mt-1 size-4 shrink-0 rounded-sm" />
                <Skeleton className="h-6 w-56 max-w-full" />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3.5 w-36" />
              </div>
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-full max-w-3xl" />
                <Skeleton className="h-4 w-4/5 max-w-2xl" />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3.5 w-16" />
              </div>
            </div>
            <Skeleton className="mt-1 size-4 shrink-0 rounded-sm" />
          </div>

          <div className="flex items-start gap-3 px-3 py-3 sm:gap-4 sm:px-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Skeleton className="size-4 shrink-0 rounded-sm" />
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3.5 w-36" />
              </div>
              <Skeleton className="h-4 w-72 max-w-full" />
              <div className="flex flex-wrap gap-1.5">
                <Skeleton className="h-5 w-24 rounded-full" />
                <Skeleton className="h-5 w-32 rounded-full" />
              </div>
            </div>
            <Skeleton className="mt-1 size-4 shrink-0 rounded-sm" />
          </div>

          <div className="flex items-start gap-3 px-3 py-3 sm:gap-4 sm:px-4">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Skeleton className="size-4 shrink-0 rounded-sm" />
                <Skeleton className="h-3.5 w-40" />
              </div>
              <Skeleton className="h-4 w-80 max-w-full" />
              <div className="flex flex-wrap gap-1.5">
                <Skeleton className="h-5 w-28 rounded-full" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
