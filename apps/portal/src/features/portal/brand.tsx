import { Highlighter } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-highlight-foreground/15 bg-highlight text-highlight-foreground shadow-[2px_2px_0_0_var(--brand-shadow)]',
        className,
      )}
    >
      <Highlighter className="size-4.5" strokeWidth={2.2} />
    </span>
  );
}

export function BrandWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <BrandMark />
      {compact ? null : (
        <span className="flex flex-col leading-none">
          <span className="font-serif text-xl font-semibold tracking-tight text-foreground">
            Highlite
          </span>
          <span className="mt-0.5 text-[0.625rem] font-medium tracking-[0.18em] text-muted-foreground uppercase">
            Portal
          </span>
        </span>
      )}
    </span>
  );
}

/**
 * Editorial marker stroke used behind short page titles.
 *
 * The stroke softens in dark mode so light text never sits on full-strength
 * yellow.
 */
export function MarkerUnderline({ children }: { children: ReactNode }) {
  return (
    <span className="relative inline-block">
      <span className="relative z-10">{children}</span>
      <span
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0.5 z-0 h-2.5 -rotate-[0.6deg] rounded-[2px] bg-highlight/70 dark:bg-highlight/30"
      />
    </span>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase">
      <span aria-hidden="true" className="size-2 rounded-full bg-highlight" />
      {children}
    </span>
  );
}
