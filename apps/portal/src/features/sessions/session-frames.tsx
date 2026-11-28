import { ImageOff, Images } from 'lucide-react';
import { useId, useState } from 'react';

import { EmptyState } from '@/components/portal/state-panel';
import { Badge } from '@/components/ui/badge';
import {
  SESSIONS_MAX_FRAMES,
  sessionFrameUrl,
  type SessionFrameNarration,
} from '@/features/sessions/session-contract';
import { displayedFrameNumbers, frameNarrationByFrame } from '@/features/sessions/format';

function SessionFrame({
  orgId,
  sessionId,
  frameNumber,
  frameCount,
  narration,
}: {
  orgId: string;
  sessionId: string;
  frameNumber: number;
  frameCount: number;
  narration?: string;
}) {
  const [failed, setFailed] = useState(false);
  const source = sessionFrameUrl(orgId, sessionId, frameNumber);

  return (
    <figure className="w-[min(78vw,22rem)] shrink-0 snap-start">
      <div className="relative aspect-[16/10] overflow-hidden rounded-lg border border-border bg-muted/40">
        {failed ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
            <ImageOff aria-hidden="true" className="size-5" />
            <p>Screenshot unavailable</p>
          </div>
        ) : (
          <img
            src={source}
            alt={`Screenshot ${frameNumber} of ${frameCount}`}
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
          {frameNumber} / {frameCount}
        </Badge>
      </div>
      {narration ? (
        <figcaption className="mt-2 space-y-0.5">
          <span className="block text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
            Narration
          </span>
          <span className="block text-sm leading-5 break-words text-foreground">{narration}</span>
        </figcaption>
      ) : null}
    </figure>
  );
}

export function SessionFrameStrip({
  orgId,
  sessionId,
  frameCount,
  frameNarration,
}: {
  orgId: string;
  sessionId: string;
  frameCount: number;
  frameNarration?: readonly SessionFrameNarration[];
}) {
  const hintId = useId();
  const frameNumbers = displayedFrameNumbers(frameCount);
  const narrationByFrame = frameNarrationByFrame(frameNarration);

  if (frameNumbers.length === 0) {
    return (
      <EmptyState
        icon={Images}
        titleAs="h3"
        title="No screenshots"
        description="This session doesn’t include any screenshots."
        compact
      />
    );
  }

  const multipleFrames = frameNumbers.length > 1;

  return (
    <div className="space-y-2">
      <div
        role="region"
        aria-label="Session screenshots"
        aria-describedby={multipleFrames ? hintId : undefined}
        tabIndex={0}
        className="flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain rounded-lg focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
      >
        {frameNumbers.map((frameNumber) => (
          <SessionFrame
            key={frameNumber}
            orgId={orgId}
            sessionId={sessionId}
            frameNumber={frameNumber}
            frameCount={frameCount}
            narration={narrationByFrame.get(frameNumber)}
          />
        ))}
      </div>

      {multipleFrames ? (
        <p id={hintId} className="sr-only">
          Scroll horizontally, or focus the strip and use the arrow keys, to see every screenshot.
        </p>
      ) : null}

      {frameCount > SESSIONS_MAX_FRAMES ? (
        <p className="text-xs text-muted-foreground">
          Showing the first {SESSIONS_MAX_FRAMES} of {frameCount} screenshots. Download the ZIP for
          the rest.
        </p>
      ) : null}
    </div>
  );
}
