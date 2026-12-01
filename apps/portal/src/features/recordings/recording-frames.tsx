import { ImageOff, Images, Info } from 'lucide-react';
import { useState } from 'react';

import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Badge } from '@/components/ui/badge';
import {
  recordingFrameUrl,
  type RecordingArtifact,
  type RecordingFrame,
} from '@/features/recordings/recording-contract';
import { formatDuration } from '@/features/sessions/format';

function RecordingFrameFigure({
  orgId,
  sessionId,
  frame,
  position,
  frameCount,
  transcriptAvailable,
}: {
  orgId: string;
  sessionId: string;
  frame: RecordingFrame;
  /** One-based position in the selected set, for display only. */
  position: number;
  frameCount: number;
  transcriptAvailable: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const source = recordingFrameUrl(orgId, sessionId, frame.index);
  const caption = frame.caption.trim();
  const transcript = frame.transcript.trim();

  return (
    <figure className="w-[min(78vw,22rem)] shrink-0 snap-start">
      <div className="relative aspect-[16/10] overflow-hidden rounded-lg border border-border bg-muted/40">
        {failed ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
            <ImageOff aria-hidden="true" className="size-5" />
            <p>Frame unavailable</p>
          </div>
        ) : (
          <img
            src={source}
            alt={caption || `Selected frame ${position} of ${frameCount}`}
            referrerPolicy="no-referrer"
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailed(true)}
            className="h-full w-full object-contain"
          />
        )}
        <Badge
          aria-hidden="true"
          variant="secondary"
          className="absolute top-2 left-2 border border-border/60 font-mono text-[0.6875rem] font-normal shadow-sm"
        >
          {position} / {frameCount}
        </Badge>
      </div>

      <figcaption className="mt-2 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          <span className="font-mono">{formatDuration(frame.timestampMs)}</span>
          {caption ? (
            <span className="min-w-0 leading-5 break-words text-foreground">{caption}</span>
          ) : null}
        </div>

        {transcriptAvailable ? (
          transcript ? (
            <div className="space-y-0.5">
              <span className="block text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
                Narration
              </span>
              <span className="block text-sm leading-5 break-words text-foreground">
                {transcript}
              </span>
            </div>
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">
              No narration near this screenshot.
            </p>
          )
        ) : null}
      </figcaption>
    </figure>
  );
}

/**
 * Selected frames with their associated narration.
 *
 * The recording-level `transcriptAvailable` flag is authoritative: when it is
 * false, the view explains that no transcript exists instead of implying that
 * each frame is missing narration. When it is true, a frame without an aligned
 * excerpt says so explicitly.
 */
export function RecordingFrames({
  orgId,
  sessionId,
  artifact,
}: {
  orgId: string;
  sessionId: string;
  artifact: RecordingArtifact;
}) {
  const { frames, transcriptAvailable } = artifact;

  if (frames.length === 0) {
    return (
      <EmptyState
        icon={Images}
        titleAs="h3"
        title="No selected frames"
        description="This recording finished processing without selected frames, so there’s no preview to show."
        compact
      />
    );
  }

  return (
    <div className="space-y-3">
      {!transcriptAvailable ? (
        <StatePanel
          compact
          icon={Info}
          title="No recording transcript"
          description="This recording was processed without narration, so there’s no transcript for these frames. Captions and screenshots are still shown."
        />
      ) : null}

      <div
        role="region"
        aria-label="Selected recording frames"
        tabIndex={0}
        className="flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain rounded-lg focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
      >
        {frames.map((frame, index) => (
          <RecordingFrameFigure
            key={`${frame.index}:${index}`}
            orgId={orgId}
            sessionId={sessionId}
            frame={frame}
            position={index + 1}
            frameCount={frames.length}
            transcriptAvailable={transcriptAvailable}
          />
        ))}
      </div>

      {frames.length > 1 ? (
        <p className="sr-only">
          Scroll horizontally, or focus the strip and use the arrow keys, to see every selected
          frame.
        </p>
      ) : null}
    </div>
  );
}
