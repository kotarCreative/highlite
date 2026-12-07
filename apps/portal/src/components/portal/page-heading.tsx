import type { ReactNode } from 'react';

import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';
import { cn } from '@/lib/utils';

interface PageHeadingProps {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  centered?: boolean;
}

export function PageHeading({ eyebrow, title, description, actions, centered }: PageHeadingProps) {
  return (
    <header
      className={cn(
        'flex flex-wrap items-end gap-x-8 gap-y-4 border-b pb-6',
        centered ? 'justify-center text-center' : 'justify-between',
      )}
    >
      <div className="min-w-0 max-w-prose wrap-anywhere">
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-foreground sm:text-4xl not-first:mt-3">
          <MarkerUnderline>{title}</MarkerUnderline>
        </h1>
        {description ? (
          <div className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">
            {description}
          </div>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}
