import { ImageOff, Images, Info } from 'lucide-react';
import { useState } from 'react';

import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Badge } from '@/components/ui/badge';
import {
  recordingFrameUrl,
  type RecordingArtifact,
  type RecordingFrame,
} from '../../../convex/captures/recordingContract';
import { formatDuration } from '@/features/sessions/format';

export function recordingFrameAnchor(index: number): string {
  return `recording-frame-${index}`;
}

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
    <figure
      id={recordingFrameAnchor(frame.index)}
      tabIndex={-1}
      className="min-w-0 scroll-mt-24 rounded-xl outline-none target:ring-2 target:ring-ring target:ring-offset-4 target:ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div className="p-3 sm:p-4">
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
        </div>

        {caption || transcriptAvailable ? (
          <figcaption className="flex flex-1 flex-col gap-3 border-t border-border/70 px-4 py-3.5 sm:px-5 sm:py-4">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.6875rem] leading-4 text-muted-foreground tabular-nums">
                {formatDuration(frame.timestampMs)}
              </span>
              {caption ? (
                <p className="min-w-0 text-sm leading-6 font-medium break-words text-foreground">
                  {caption}
                </p>
              ) : null}
            </div>

            {transcriptAvailable ? (
              transcript ? (
                <div className="space-y-1 rounded-lg border border-border/70 bg-muted/40 px-3 py-2.5">
                  <span className="block text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
                    Narration
                  </span>
                  <p className="text-sm leading-6 break-words text-foreground">{transcript}</p>
                </div>
              ) : (
                <p className="text-xs leading-5 text-muted-foreground">
                  No narration near this screenshot.
                </p>
              )
            ) : null}
          </figcaption>
        ) : null}
      </div>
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
        className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3"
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
    </div>
  );
}
