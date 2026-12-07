import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { BrandWordmark } from '@/features/portal/brand';
import { PageHeading } from '@/components/portal/page-heading';
import { cn } from '@/lib/utils';

export function AuthShell({
  title,
  description,
  children,
  centered,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  centered?: boolean;
}) {
  return (
    <div className={cn('relative min-h-dvh bg-background', centered && 'flex flex-col')}>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/[0.06] via-background to-background"
      />

      <div className={cn('relative', centered && 'portal-container my-auto space-y-6 py-8')}>
        <header className={cn(!centered && 'border-b')}>
          <div
            className={cn(
              'flex items-center',
              centered ? 'justify-center' : 'portal-container h-16',
            )}
          >
            <Link to="/" aria-label="Highlite home" className="focus-ring inline-flex rounded-md">
              <BrandWordmark />
            </Link>
          </div>
        </header>
        <main
          className={cn(
            'w-full space-y-6',
            centered ? 'mx-auto max-w-lg' : 'portal-container py-8 lg:py-10',
          )}
        >
          <PageHeading title={title} description={description} centered={centered} />
          <div className="w-full max-w-lg">{children}</div>
        </main>
      </div>
    </div>
  );
}
