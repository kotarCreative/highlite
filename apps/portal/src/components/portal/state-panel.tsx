import { LoaderCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

type StatePanelTone = 'card' | 'dashed';

interface StatePanelProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  action?: ReactNode;
  /** Replaces the icon with a spinner and exposes a polite live region. */
  loading?: boolean;
  tone?: StatePanelTone;
  /** Small, left-aligned inline treatment for empty rows inside a card. */
  compact?: boolean;
  titleAs?: 'h2' | 'h3' | 'p';
  className?: string;
}

/**
 * Shared empty, loading, and placeholder panel.
 *
 * Keeps status treatment consistent across the portal: a quiet bordered
 * surface, optional icon, one clear title, supporting copy, and at most one
 * primary action. Loading panels announce themselves without exposing tenant
 * data.
 */
export function StatePanel({
  title,
  description,
  icon: Icon,
  action,
  loading = false,
  tone = 'card',
  compact = false,
  titleAs: Title = 'p',
  className,
}: StatePanelProps) {
  const Glyph = loading ? LoaderCircle : Icon;
  const surface = cn(
    'rounded-xl border',
    tone === 'dashed'
      ? 'border-dashed border-border bg-card/60'
      : 'border-border bg-card shadow-sm',
  );

  if (compact) {
    return (
      <div
        role={loading ? 'status' : undefined}
        aria-live={loading ? 'polite' : undefined}
        aria-busy={loading || undefined}
        className={cn(surface, 'px-3 py-4', className)}
      >
        <div className="flex items-start gap-2">
          {Glyph ? (
            <Glyph
              aria-hidden="true"
              className={cn(
                'mt-0.5 size-4 shrink-0 text-muted-foreground',
                loading && 'animate-spin',
              )}
            />
          ) : null}
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium text-foreground">{title}</p>
            {description ? (
              <p className="text-xs leading-5 text-muted-foreground">{description}</p>
            ) : null}
            {action ? <div className="pt-1">{action}</div> : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role={loading ? 'status' : undefined}
      aria-live={loading ? 'polite' : undefined}
      aria-busy={loading || undefined}
      className={cn(surface, 'flex flex-col items-center px-6 py-10 text-center', className)}
    >
      {Glyph ? (
        <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-background text-foreground shadow-sm">
          <Glyph aria-hidden="true" className={cn('size-5', loading && 'animate-spin')} />
        </span>
      ) : null}
      <Title
        className={cn('font-serif text-xl font-semibold text-foreground', Glyph ? 'mt-4' : 'mt-0')}
      >
        {title}
      </Title>
      {description ? (
        <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{description}</p>
      ) : null}
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** Dashed empty state; the portal's default "nothing here yet" treatment. */
export function EmptyState(props: Omit<StatePanelProps, 'tone'>) {
  return <StatePanel {...props} tone="dashed" />;
}
