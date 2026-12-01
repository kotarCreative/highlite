import { Link } from '@tanstack/react-router';
import { ChevronRight, CircleCheck, Images, TriangleAlert } from 'lucide-react';

import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatSessionDate } from '@/features/sessions/format';
import type {
  ProcessedRecording,
  ProcessedRecordingsState,
} from '@/features/recordings/use-processed-recordings';
import type { ReactNode } from 'react';

/**
 * Bounded, untrusted host labels captured at Stop & upload. They are display
 * text only: never markup, a URL, or an authorization input.
 */
export function RecordingLabels({
  metadata,
  className,
}: {
  metadata: Record<string, string>;
  className?: string;
}) {
  const labels = Object.entries(metadata).sort(([left], [right]) => left.localeCompare(right));
  if (labels.length === 0) return null;

  return (
    <dl className={className} aria-label="Recording labels">
      <div className="flex flex-wrap gap-1.5">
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
      </div>
    </dl>
  );
}

function StatusBadge({ status }: { status: ProcessedRecording['status'] }) {
  if (status === 'processed') {
    return (
      <Badge variant="success">
        <CircleCheck aria-hidden="true" />
        Processed
      </Badge>
    );
  }

  return (
    <Badge variant="destructive">
      <TriangleAlert aria-hidden="true" />
      Processing failed
    </Badge>
  );
}

function RecordingRowContent({ recording }: { recording: ProcessedRecording }) {
  return (
    <div className="flex items-start gap-3 sm:gap-4">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <StatusBadge status={recording.status} />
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

        {recording.status === 'failed' ? (
          <p className="text-xs leading-5 text-muted-foreground">
            This recording couldn’t be processed, so there are no frames to show. Processing isn’t
            retried from the portal.
          </p>
        ) : null}
      </div>

      {recording.status === 'processed' ? (
        <ChevronRight
          aria-hidden="true"
          className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
        />
      ) : null}
    </div>
  );
}

function ProcessedRecordingRow({ recording }: { recording: ProcessedRecording }) {
  if (recording.status === 'failed') {
    return (
      <li className="rounded-xl border border-dashed border-border bg-card/60 p-4 sm:p-5">
        <RecordingRowContent recording={recording} />
      </li>
    );
  }

  return (
    <li>
      <Link
        to="/sessions/recordings/$sessionId"
        params={{ sessionId: recording.sessionId }}
        className="group block rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:border-foreground/25 hover:bg-accent/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none sm:p-5"
      >
        <RecordingRowContent recording={recording} />
      </Link>
    </li>
  );
}

export function ProcessedRecordingsList({
  recordings,
}: {
  recordings: readonly ProcessedRecording[];
}) {
  return (
    <ul className="space-y-2">
      {recordings.map((recording) => (
        <ProcessedRecordingRow key={recording.sessionId} recording={recording} />
      ))}
    </ul>
  );
}

/**
 * Processed and failed outcomes for raw sources processed for this workspace.
 *
 * The section is independent of the legacy relay list: a processing read
 * failure never hides relay sessions, and a missing processor leaves the other
 * Sessions sections intact. Retry reloads this read only; it never re-runs
 * processing.
 */
export function ProcessedRecordingsSection({
  state,
  onRetry,
}: {
  state: ProcessedRecordingsState;
  onRetry: () => void;
}): ReactNode {
  return (
    <section aria-labelledby="processed-recordings-heading" className="space-y-3">
      <div className="space-y-1">
        <h2
          id="processed-recordings-heading"
          className="font-serif text-xl font-semibold tracking-tight text-foreground"
        >
          Processed recordings
        </h2>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Selected frames and associated narration from raw sources processed for this workspace.
          Raw sources, audio, and full bundles aren’t offered here, and these recordings are
          separate from relay sessions.
        </p>
      </div>

      {state.status === 'loading' ? (
        <StatePanel compact loading title="Checking processed recordings…" />
      ) : state.status === 'unavailable' ? (
        <StatePanel
          compact
          icon={Images}
          title="Couldn’t load processed recordings"
          description="The result list couldn’t be read. Retrying reloads this list only; it doesn’t re-run processing."
          action={
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
          }
        />
      ) : state.recordings.length === 0 ? (
        <EmptyState
          compact
          icon={Images}
          title="No processed recordings yet"
          description="When the workspace processor finishes a queued recording, its selected frames and narration appear here."
        />
      ) : (
        <ProcessedRecordingsList recordings={state.recordings} />
      )}
    </section>
  );
}
