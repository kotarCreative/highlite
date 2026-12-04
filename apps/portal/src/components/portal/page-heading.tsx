import type { ReactNode } from 'react';

import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';

interface PageHeadingProps {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageHeading({ eyebrow, title, description, actions }: PageHeadingProps) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 border-b pb-6">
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
