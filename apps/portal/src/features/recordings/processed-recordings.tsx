/**
 * Bounded, untrusted host labels captured at Stop & upload. They are display
 * text only: never markup, a URL, or an authorization input.
 */
export function RecordingLabels({
  metadata,
  className,
  ariaLabel = 'Recording labels',
}: {
  metadata: Record<string, string>;
  className?: string;
  ariaLabel?: string;
}) {
  const labels = Object.entries(metadata).sort(([left], [right]) => left.localeCompare(right));
  if (labels.length === 0) return null;

  return (
    <dl className={className} aria-label={ariaLabel}>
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
