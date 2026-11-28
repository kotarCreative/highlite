import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { BrandWordmark, Eyebrow, MarkerUnderline } from '@/features/portal/brand';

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

      <div className="relative mx-auto grid min-h-dvh w-full max-w-6xl items-center gap-12 px-4 py-10 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:py-16">
        <section className="hidden lg:block">
          <Link to="/" aria-label="Highlite home" className="inline-flex">
            <BrandWordmark />
          </Link>

          <div className="mt-16 max-w-xl">
            <Eyebrow>Record, review, share</Eyebrow>
            <h1 className="mt-4 font-serif text-4xl font-semibold tracking-tight text-balance text-foreground xl:text-5xl">
              <MarkerUnderline>Bug reports from the browser.</MarkerUnderline>
            </h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-muted-foreground">
              Highlite captures a browser session, lets you review it, and sends the finished
              capture to your team.
            </p>
          </div>
        </section>

        <section className="flex flex-col items-center">
          <Link to="/" aria-label="Highlite home" className="mb-8 inline-flex lg:hidden">
            <BrandWordmark />
          </Link>

          <div className="w-full max-w-md">
            <div className="mb-6 text-center lg:text-left">
              <h2 className="font-serif text-2xl font-semibold tracking-tight text-foreground">
                {title}
              </h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
            </div>

            {children}
          </div>
        </section>
      </div>
    </div>
  );
}
