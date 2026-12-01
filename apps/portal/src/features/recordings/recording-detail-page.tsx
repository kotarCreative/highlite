import { Link } from '@tanstack/react-router';
import { ArrowLeft, Images, TriangleAlert } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { StatePanel } from '@/components/portal/state-panel';
import { Skeleton } from '@/components/ui/skeleton';
import type { RecordingsFailureCode } from '@/features/recordings/api';
import { recordingsErrorCopy } from '@/features/recordings/error-copy';
import { RecordingFrames } from '@/features/recordings/recording-frames';
import { RecordingLabels } from '@/features/recordings/processed-recordings';
import { SessionsHeading } from '@/features/sessions/sessions-heading';
import { formatSessionDate } from '@/features/sessions/format';
import {
  useProcessedRecordings,
  useRecordingArtifact,
  type ProcessedRecording,
} from '@/features/recordings/use-processed-recordings';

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

function RecordingErrorNotice({
  code,
  onRetry,
}: {
  code: RecordingsFailureCode;
  onRetry: () => void;
}) {
  const copy = recordingsErrorCopy(code, 'recording');
  return (
    <ErrorNotice
      title={copy.title}
      description={copy.description}
      onRetry={copy.retry ? onRetry : undefined}
    />
  );
}

function RecordingDetailSkeleton() {
  return (
    <div className="space-y-6" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading recording</span>
      <Skeleton className="h-5 w-24" />
      <div className="space-y-3">
        <Skeleton className="h-9 w-80 max-w-full" />
        <Skeleton className="h-4 w-64 max-w-full" />
        <Skeleton className="h-4 w-52 max-w-full" />
      </div>
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

function RecordingHeading({ recording }: { recording: ProcessedRecording }) {
  return (
    <div className="space-y-3">
      <SessionsHeading
        title="Processed recording"
        description={
          <>
            <span className="block">Processed {formatSessionDate(recording.createdAt)}</span>
            <span className="block">Available until {formatSessionDate(recording.expiresAt)}</span>
            <span className="block font-mono text-xs break-all text-muted-foreground">
              {recording.sessionId}
            </span>
          </>
        }
      />
      <RecordingLabels metadata={recording.metadata} />
    </div>
  );
}

function ProcessedRecordingArtifact({
  orgId,
  recording,
}: {
  orgId: string;
  recording: ProcessedRecording;
}) {
  const artifact = useRecordingArtifact(orgId, recording.sessionId);

  return (
    <section aria-labelledby="recording-frames-heading" className="space-y-3">
      <div className="space-y-1">
        <h2
          id="recording-frames-heading"
          className="font-serif text-xl font-semibold tracking-tight text-foreground"
        >
          Selected frames
        </h2>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          The frames the processor selected, with any narration aligned to each one.
        </p>
      </div>

      {artifact.status === 'loading' ? (
        <Skeleton className="h-56 w-full" />
      ) : artifact.status === 'error' ? (
        <RecordingErrorNotice code={artifact.code} onRetry={artifact.retry} />
      ) : (
        <RecordingFrames
          key={`${orgId}:${recording.sessionId}`}
          orgId={orgId}
          sessionId={recording.sessionId}
          artifact={artifact.data}
        />
      )}
    </section>
  );
}

function RecordingDetailView({
  orgId,
  recording,
}: {
  orgId: string;
  recording: ProcessedRecording;
}) {
  return (
    <div className="space-y-6">
      <BackToSessions />
      <RecordingHeading recording={recording} />

      {recording.status === 'failed' ? (
        <StatePanel
          icon={TriangleAlert}
          titleAs="h2"
          title="Processing failed"
          description="The processor couldn’t produce frames for this recording, so there’s nothing to preview. Processing isn’t retried from the portal; the raw source expires at the end of its retention window."
        />
      ) : (
        <ProcessedRecordingArtifact orgId={orgId} recording={recording} />
      )}
    </div>
  );
}

function RecordingNotFound() {
  return (
    <div className="space-y-6">
      <BackToSessions />
      <StatePanel
        icon={Images}
        titleAs="h2"
        title="Recording not found"
        description="It may have been removed or reached the end of its retention window. Reload the Sessions view to see the recordings still available to this workspace."
      />
    </div>
  );
}

function RecordingDetailQuery({
  orgId,
  sessionId,
  onRetry,
}: {
  orgId: string;
  sessionId: string;
  onRetry: () => void;
}) {
  const list = useProcessedRecordings(orgId);

  if (list.status === 'loading') return <RecordingDetailSkeleton />;

  if (list.status === 'unavailable') {
    return (
      <div className="space-y-6">
        <BackToSessions />
        <ErrorNotice
          title="Couldn’t load this recording"
          description="The recording result couldn’t be read. Retrying reloads this read only; it doesn’t re-run processing."
          onRetry={onRetry}
        />
      </div>
    );
  }

  const recording = list.recordings.find((row) => row.sessionId === sessionId);
  if (!recording) return <RecordingNotFound />;

  return <RecordingDetailView orgId={orgId} recording={recording} />;
}

/**
 * Detail view for one processed recording in the active workspace.
 *
 * The result row is read live from the pinned tenant, and frame content is
 * read through the authenticated artifact gateway. A tenant switch unmounts
 * this subtree, and both reads are keyed by organization, so the previous
 * workspace's frames are never painted while the next read settles.
 */
export function RecordingDetailPage({ orgId, sessionId }: { orgId: string; sessionId: string }) {
  const [attempt, setAttempt] = useState(0);

  return (
    <RecordingDetailQuery
      key={`${orgId}:${sessionId}:${attempt}`}
      orgId={orgId}
      sessionId={sessionId}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
