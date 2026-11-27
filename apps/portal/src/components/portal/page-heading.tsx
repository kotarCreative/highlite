import type { ReactNode } from 'react';

import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';

interface PageHeadingProps {
  eyebrow: string;
  title: string;
  description: ReactNode;
  actions?: ReactNode;
}

export function PageHeading({ eyebrow, title, description, actions }: PageHeadingProps) {
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-2xl">
        <Eyebrow>{eyebrow}</Eyebrow>
        <h1 className="mt-3 font-serif text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">
          <MarkerUnderline>{title}</MarkerUnderline>
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">{description}</p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
