import { Images, TriangleAlert } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { StatePanel } from '@/components/portal/state-panel';
import { Skeleton } from '@/components/ui/skeleton';
import type { RecordingsFailureCode } from '@/features/recordings/api';
import { recordingsErrorCopy } from '@/features/recordings/error-copy';
import { RecordingFrames } from '@/features/recordings/recording-frames';
import { RecordingInteractions } from '@/features/recordings/recording-interactions';
import { RecordingLabels } from '@/features/recordings/processed-recordings';
import { PageBackLink, PageHeading } from '@/components/portal/page-heading';
import { formatSessionDate } from '@/features/sessions/format';
import {
  useProcessedRecordings,
  useRecordingArtifact,
  useRecordingInteractions,
  type ProcessedRecording,
} from '@/features/recordings/use-processed-recordings';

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
      <PageHeading
        title="Processed recording"
        description={
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span>Uploaded {formatSessionDate(recording.createdAt)}</span>
            <span>Available until {formatSessionDate(recording.expiresAt)}</span>
            <span className="font-mono text-xs break-all">{recording.sessionId}</span>
          </div>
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
  const interactions = useRecordingInteractions(orgId, recording.sessionId);
  const framePositions = new Map(
    artifact.status === 'ready' ? artifact.data.frames.map(({ index }, i) => [index, i + 1]) : [],
  );

  return (
    <>
      <section aria-labelledby="recording-interactions-heading" className="space-y-3">
        <div className="space-y-1">
          <h2
            id="recording-interactions-heading"
            className="font-serif text-xl font-semibold tracking-tight text-foreground"
          >
            Interaction evidence
          </h2>
          <p className="text-sm leading-6 text-muted-foreground">
            Recorded actions in order. Related frames may show a nearby moment.
          </p>
        </div>
        {interactions.status === 'loading' ? (
          <div role="status">
            <span className="sr-only">Loading interaction evidence</span>
            <Skeleton className="h-24 w-full" />
          </div>
        ) : interactions.status === 'error' ? (
          interactions.code === 'not_found' ? (
            <p className="text-sm text-muted-foreground">
              Interaction evidence isn’t available for this recording.
            </p>
          ) : (
            <ErrorNotice
              title="Couldn’t load interaction evidence"
              description={recordingsErrorCopy(interactions.code, 'recording').description}
              onRetry={
                recordingsErrorCopy(interactions.code, 'recording').retry
                  ? interactions.retry
                  : undefined
              }
            />
          )
        ) : (
          <RecordingInteractions
            actions={interactions.data.actions}
            framePositions={framePositions}
          />
        )}
      </section>
      <section aria-labelledby="recording-frames-heading" className="space-y-3">
        <div className="space-y-1">
          <h2
            id="recording-frames-heading"
            className="font-serif text-xl font-semibold tracking-tight text-foreground"
          >
            Selected frames
          </h2>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
            Key moments from the recording, with narration where available.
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
    </>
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
      <div className="space-y-3">
        <PageBackLink to="/sessions">All sessions</PageBackLink>
        <RecordingHeading recording={recording} />
      </div>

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
      <PageBackLink to="/sessions">All sessions</PageBackLink>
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
        <PageBackLink to="/sessions">All sessions</PageBackLink>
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
