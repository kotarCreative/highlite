import { formatDuration } from '@/features/sessions/format';
import type { RecordingInteractionEvidence } from './interaction-contract';
import { recordingFrameAnchor } from './recording-frames';

export function RecordingInteractions({
  actions,
  framePositions,
}: {
  actions: RecordingInteractionEvidence['actions'];
  framePositions: ReadonlyMap<number, number>;
}) {
  if (actions.length === 0) {
    return <p className="text-sm text-muted-foreground">No interactions were recorded.</p>;
  }

  return (
    <ol
      aria-label="Recorded actions"
      className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-sm"
    >
      {actions.map((action) => {
        const relatedFrames = [...new Set(action.frameIndexes)].flatMap((index) => {
          const position = framePositions.get(index);
          return position === undefined ? [] : [{ index, position }];
        });

        return (
          <li key={action.seq} className="flex min-w-0 gap-3 px-4 py-3.5 text-sm sm:gap-4 sm:px-5">
            <span className="w-14 shrink-0 pt-0.5 font-mono text-xs leading-5 text-muted-foreground tabular-nums">
              {formatDuration(action.atMs)}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <p className="min-w-0 text-sm leading-6 break-words text-foreground">
                {action.action}
              </p>
              {relatedFrames.length > 0 ? (
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  {relatedFrames.map(({ index, position }) => (
                    <a
                      key={index}
                      href={`#${recordingFrameAnchor(index)}`}
                      className="focus-ring inline-flex items-center rounded-full border border-border bg-background px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    >
                      Related frame {position}
                    </a>
                  ))}
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
