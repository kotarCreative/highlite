import { createLink } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';
import { cn } from '@/lib/utils';

export const PageBackLink = createLink(function BackLink({
  children,
  className,
  ...props
}: ComponentProps<'a'>) {
  return (
    <a
      {...props}
      className={cn(
        'focus-ring inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-muted-foreground transition-colors hover:text-foreground',
        className,
      )}
    >
      <ArrowLeft aria-hidden="true" className="size-4" />
      {children}
    </a>
  );
});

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
        'flex flex-wrap items-center gap-x-6 gap-y-3 border-b pb-5',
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
      {actions ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}
