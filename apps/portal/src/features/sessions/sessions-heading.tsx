import type { ReactNode } from 'react';

import { MarkerUnderline } from '@/features/portal/brand';

/**
 * Page heading for the Sessions view.
 *
 * The shared page heading adds an eyebrow label; the Sessions view only needs
 * the title, a short plain-language description, and its one action.
 */
export function SessionsHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-2xl">
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">
          <MarkerUnderline>{title}</MarkerUnderline>
        </h1>
        {description ? (
          <div className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">
            {description}
          </div>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
