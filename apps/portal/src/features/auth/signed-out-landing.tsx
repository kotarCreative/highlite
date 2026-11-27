import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  Download,
  KeyRound,
  MousePointerClick,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BrandWordmark, Eyebrow, MarkerUnderline } from '@/features/portal/brand';

const features = [
  {
    icon: MousePointerClick,
    title: 'Capture in the page',
    copy: 'The browser recorder starts from an explicit click. No background capture, no hidden upload.',
  },
  {
    icon: KeyRound,
    title: 'Register exact origins',
    copy: 'Issue a publishable key for each site. The embed only answers on the origin you configured.',
  },
  {
    icon: ShieldCheck,
    title: 'Keep proof local',
    copy: 'Screenshots, narration, and form context stay in the browser until someone downloads a ZIP.',
  },
];

export function SignedOutLanding() {
  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[32rem] bg-gradient-to-b from-primary/[0.07] via-primary/[0.02] to-transparent"
      />

      <header className="relative z-10 border-b border-border/60">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <BrandWordmark />
          <div className="flex items-center gap-2">
            <Button asChild variant="ghost" size="sm">
              <Link to="/sign-in">Sign in</Link>
            </Button>
            <Button asChild size="sm">
              <Link to="/sign-up">Get started</Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-6xl flex-1 px-4 py-12 sm:px-6 lg:py-20">
        <div className="grid items-center gap-14 lg:grid-cols-[1.05fr_0.95fr]">
          <section>
            <Eyebrow>Bug reports with a paper trail</Eyebrow>
            <h1 className="mt-4 max-w-2xl font-serif text-4xl font-semibold tracking-tight text-balance text-foreground sm:text-5xl xl:text-6xl">
              <MarkerUnderline>Capture the moment. Share the proof.</MarkerUnderline>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-muted-foreground sm:text-lg">
              Highlite is a browser recorder for bug reports and walkthroughs. Configure it for your
              team’s sites, then let people capture right where the problem happens.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button asChild size="lg" variant="highlight">
                <Link to="/sign-in">
                  Sign in to the portal
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link to="/sign-up">Create an account</Link>
              </Button>
            </div>

            <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
              <Download aria-hidden="true" className="size-3.5" />
              Nothing is uploaded. Captures export locally as a ZIP.
            </p>
          </section>

          <section aria-label="Example capture review" className="relative mx-auto w-full max-w-lg">
            <div
              aria-hidden="true"
              className="absolute -inset-6 rounded-[2rem] bg-primary/[0.05] blur-2xl"
            />
            <Card className="relative rotate-[0.6deg] gap-0 border-border/80 bg-card shadow-xl">
              <CardHeader className="gap-3 border-b border-border/70 pb-5">
                <div className="flex items-center justify-between gap-3">
                  <Badge variant="secondary" className="gap-1.5 font-normal">
                    <Sparkles aria-hidden="true" className="size-3" />
                    Capture preview
                  </Badge>
                  <Badge variant="outline" className="gap-1.5 font-normal">
                    <ShieldCheck aria-hidden="true" className="size-3" />
                    Stored locally
                  </Badge>
                </div>
                <CardTitle className="font-serif text-xl">
                  Checkout button overlaps on small screens
                </CardTitle>
                <CardDescription>
                  Reported from app.example.com · 3 annotated frames
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5 pt-5">
                <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
                  <div className="flex items-center gap-1.5 border-b border-border bg-card px-3 py-2">
                    <span className="size-2 rounded-full bg-destructive/70" />
                    <span className="size-2 rounded-full bg-highlight-orange" />
                    <span className="size-2 rounded-full bg-highlight" />
                    <span className="ml-2 truncate text-[0.625rem] text-muted-foreground">
                      app.example.com/checkout
                    </span>
                  </div>
                  <div className="space-y-3 px-4 py-5">
                    <div className="h-2.5 w-2/3 rounded-full bg-foreground/15" />
                    <div className="h-2.5 w-1/2 rounded-full bg-foreground/10" />
                    <div className="relative mt-4 h-24 rounded-md border border-dashed border-border bg-card p-3">
                      <div className="h-2 w-24 rounded-full bg-foreground/15" />
                      <div className="mt-2 h-2 w-32 rounded-full bg-foreground/10" />
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-2 right-6 h-7 w-20 -rotate-[2deg] rounded-[2px] bg-highlight opacity-80"
                      />
                      <span className="absolute bottom-2 right-8 text-[0.625rem] font-semibold text-highlight-foreground">
                        fix here
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-foreground">Ready to share</p>
                    <p className="text-xs text-muted-foreground">ZIP created in the browser</p>
                  </div>
                  <Button type="button" size="sm" disabled>
                    <Download aria-hidden="true" className="size-4" />
                    Download ZIP
                  </Button>
                </div>
              </CardContent>
            </Card>
          </section>
        </div>

        <section
          aria-label="How Highlite works"
          className="mt-16 grid gap-4 sm:grid-cols-3 lg:mt-24"
        >
          {features.map(({ icon: Icon, title, copy }) => (
            <Card key={title} className="gap-4 border-border/70 bg-card/70 shadow-sm">
              <CardHeader className="gap-3 pb-0">
                <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-background text-foreground shadow-sm">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <CardTitle className="text-base">{title}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm leading-6 text-muted-foreground">{copy}</p>
              </CardContent>
            </Card>
          ))}
        </section>
      </main>

      <footer className="relative z-10 border-t border-border/60">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>Highlite Portal</p>
          <p>Browser capture only. No capture upload endpoint.</p>
        </div>
      </footer>
    </div>
  );
}
