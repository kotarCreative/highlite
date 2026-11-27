import { KeyRound, LockKeyhole, MousePointerClick } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';

import { BrandWordmark, Eyebrow, MarkerUnderline } from '@/features/portal/brand';

const highlights = [
  {
    icon: MousePointerClick,
    title: 'Browser-first recording',
    copy: 'Captures start from a deliberate click and stay in the visitor’s browser.',
  },
  {
    icon: KeyRound,
    title: 'Per-origin embed keys',
    copy: 'Each site gets its own publishable key tied to an exact origin.',
  },
  {
    icon: LockKeyhole,
    title: 'Verified team workspaces',
    copy: 'Email-verified accounts and workspace roles keep every team in its own place.',
  },
];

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
          <Link to="/" aria-label="Highlite portal home" className="inline-flex">
            <BrandWordmark />
          </Link>

          <div className="mt-16 max-w-xl">
            <Eyebrow>Capture, don’t upload</Eyebrow>
            <h1 className="mt-4 font-serif text-4xl font-semibold tracking-tight text-balance text-foreground xl:text-5xl">
              <MarkerUnderline>Set up the recorder. Keep the proof local.</MarkerUnderline>
            </h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-muted-foreground">
              The Highlite portal configures browser embeds for your team. It never receives
              screenshots, recordings, narration, or form values.
            </p>
          </div>

          <ul className="mt-10 space-y-5">
            {highlights.map(({ icon: Icon, title: highlightTitle, copy }) => (
              <li key={highlightTitle} className="flex gap-3.5">
                <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground shadow-sm">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-foreground">{highlightTitle}</p>
                  <p className="mt-1 max-w-sm text-sm leading-6 text-muted-foreground">{copy}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="flex flex-col items-center">
          <Link to="/" aria-label="Highlite portal home" className="mb-8 inline-flex lg:hidden">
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

          <p className="mt-8 max-w-sm text-center text-xs leading-5 text-muted-foreground">
            Captures stay local to the browser. Download a ZIP from the recorder when you are ready
            to share.
          </p>
        </section>
      </div>
    </div>
  );
}
