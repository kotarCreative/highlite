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
    <ol aria-label="Recorded actions" className="divide-y rounded-lg border px-4">
      {actions.map((action) => (
        <li key={action.seq} className="flex min-w-0 gap-3 py-3 text-sm">
          <span className="shrink-0 font-mono text-xs leading-5 text-muted-foreground">
            {formatDuration(action.atMs)}
          </span>
          <div className="min-w-0 space-y-1">
            <p className="leading-5 wrap-break-word">{action.action}</p>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {[...new Set(action.frameIndexes)].map((index) => {
                const position = framePositions.get(index);
                if (position === undefined) return null;
                return (
                  <a
                    key={index}
                    href={`#${recordingFrameAnchor(index)}`}
                    className="text-xs font-medium underline underline-offset-4"
                  >
                    Related frame {position}
                  </a>
                );
              })}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}
