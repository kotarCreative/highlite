import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { BrandWordmark } from '@/features/portal/brand';
import { PageHeading } from '@/components/portal/page-heading';

export function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative min-h-dvh overflow-hidden bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-primary/[0.06] via-background to-background"
      />

      <header className="portal-gutter relative flex h-16 items-center border-b">
        <Link to="/" aria-label="Highlite home" className="focus-ring inline-flex rounded-md">
          <BrandWordmark />
        </Link>
      </header>
      <main className="portal-gutter relative w-full space-y-6 py-8 lg:py-10">
        <PageHeading title={title} description={description} />
        <div className="w-full max-w-lg">{children}</div>
      </main>
    </div>
  );
}
