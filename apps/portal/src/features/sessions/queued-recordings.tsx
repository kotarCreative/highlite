import { Hourglass, RefreshCw, Search, X } from 'lucide-react';
import { useState } from 'react';

import { StatePanel } from '@/components/portal/state-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatBytes, formatSessionDate } from '@/features/sessions/format';

/**
 * A raw source waiting for processing.
 *
 * This is the backend queue DTO, not a compiled relay session. It deliberately
 * carries no preview, bundle, or storage location. `metadata` is the bounded
 * host-label map supplied at Stop & upload; labels are untrusted display text,
 * never markup, a URL, or an authorization input.
 */
export interface QueuedRecording {
  sessionId: string;
  createdAt: number;
  sizeBytes: number;
  status: 'queued';
  metadata: Record<string, string>;
}

export type QueuedRecordingsState =
  | { status: 'loading' }
  | { status: 'ready'; recordings: readonly QueuedRecording[] }
  | { status: 'unavailable' };

/**
 * Generic label filter over the already-bounded queue (at most 20 rows).
 *
 * The query stays in component state. It is never put in the URL, sent to the
 * backend, or logged; matching only decides which already-authorized rows are
 * visible.
 */
export function filterQueuedRecordings(
  recordings: readonly QueuedRecording[],
  query: string,
): readonly QueuedRecording[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return recordings;

  return recordings.filter((recording) =>
    Object.entries(recording.metadata).some(([key, value]) => {
      const label = `${key}=${value}`.toLowerCase();
      return label.includes(needle) || key.toLowerCase().includes(needle);
    }),
  );
}

function QueuedRecordingRow({ recording }: { recording: QueuedRecording }) {
  const labels = Object.entries(recording.metadata).sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return (
    <li className="rounded-xl border border-dashed border-border bg-card/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant="outline">
          <Hourglass aria-hidden="true" />
          Awaiting processing
        </Badge>
        <span className="text-xs text-muted-foreground">
          {formatSessionDate(recording.createdAt)} · {formatBytes(recording.sizeBytes)}
        </span>
      </div>

      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        <span className="font-medium text-foreground">Session ID</span>{' '}
        <code className="font-mono break-all select-all text-foreground">
          {recording.sessionId}
        </code>
      </p>

      {labels.length > 0 ? (
        <dl className="mt-3 flex flex-wrap gap-1.5" aria-label="Session labels">
          {labels.map(([key, value]) => (
            <div
              key={key}
              className="inline-flex max-w-full items-center gap-0 rounded-full border border-border bg-background px-2 py-0.5 text-xs"
            >
              <dt className="shrink-0 font-mono text-muted-foreground">{key}</dt>
              <span aria-hidden="true" className="mx-1 text-muted-foreground">
                =
              </span>
              <dd className="truncate font-mono text-foreground">{value || '""'}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

/**
 * Bounded list plus its local generic filter. Exported separately so the
 * empty-versus-no-match states can be exercised without a browser.
 */
export function QueuedRecordingsList({
  recordings,
  filter,
  onFilterChange,
}: {
  recordings: readonly QueuedRecording[];
  filter: string;
  onFilterChange: (value: string) => void;
}) {
  const filtered = filterQueuedRecordings(recordings, filter);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
            placeholder="Filter by label or value"
            aria-label="Filter queued recordings"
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
        Showing {filtered.length} of {recordings.length} queued{' '}
        {recordings.length === 1 ? 'recording' : 'recordings'}.
      </p>

      {filtered.length === 0 ? (
        <StatePanel
          compact
          icon={Search}
          title="No recordings match this filter"
          description="Try a different label or value, or clear the filter."
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => onFilterChange('')}>
              Clear filter
            </Button>
          }
        />
      ) : (
        <ul className="space-y-2">
          {filtered.map((recording) => (
            <QueuedRecordingRow key={recording.sessionId} recording={recording} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The pending queue, kept visually separate from compiled relay sessions.
 *
 * When compiled sessions are available, an empty or loading queue renders
 * nothing, so a workspace that has not opted into raw intake keeps the page
 * clean. When this deployment has no compiled session reads at all, the queue
 * is the whole view: it always renders, explains the empty state, and carries
 * the setup note. A queue read failure renders a compact fallback and never
 * prevents the compiled session list from loading.
 */
export function QueuedRecordingsSection({
  state,
  compiledSessionsAvailable,
  onRetry,
}: {
  state: QueuedRecordingsState;
  /** False when this deployment has no compiled-session read configuration. */
  compiledSessionsAvailable: boolean;
  onRetry: () => void;
}) {
  const [filter, setFilter] = useState('');

  if (compiledSessionsAvailable && state.status === 'loading') return null;
  if (compiledSessionsAvailable && state.status === 'ready' && state.recordings.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="queued-recordings-heading" className="space-y-3">
      <div className="space-y-1">
        <h2
          id="queued-recordings-heading"
          className="font-serif text-xl font-semibold tracking-tight text-foreground"
        >
          Queued recordings
        </h2>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          {compiledSessionsAvailable
            ? 'Raw sources waiting to be processed. They aren’t compiled sessions, so there’s no preview or download here. Use the session ID if you need to hand the source to processing.'
            : 'Raw sources waiting to be processed. They aren’t compiled sessions, so there’s no preview or download here. Compiled sessions aren’t set up on this deployment, so this queue is the whole Sessions view.'}
        </p>
      </div>

      {state.status === 'loading' ? (
        <StatePanel compact loading title="Checking queued recordings…" />
      ) : state.status === 'unavailable' ? (
        <StatePanel
          compact
          icon={Hourglass}
          title="Couldn’t check queued recordings"
          description={
            compiledSessionsAvailable
              ? 'Compiled sessions are still available below.'
              : 'The queue couldn’t be read. Try again in a moment.'
          }
          action={
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              <RefreshCw aria-hidden="true" className="size-4" />
              Try again
            </Button>
          }
        />
      ) : state.recordings.length === 0 ? (
        <StatePanel
          compact
          icon={Hourglass}
          title="No recordings waiting"
          description="When someone activates Stop & upload on your site, the raw source appears here. If nothing appears after a recording, an operator may still need to enable uploads for this deployment."
        />
      ) : (
        <QueuedRecordingsList
          recordings={state.recordings}
          filter={filter}
          onFilterChange={setFilter}
        />
      )}
    </section>
  );
}
