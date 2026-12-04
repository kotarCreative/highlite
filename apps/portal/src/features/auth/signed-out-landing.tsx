import { Link } from '@tanstack/react-router';
import { ArrowRight, Eye, MousePointerClick, Send, Sparkles } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BrandWordmark, Eyebrow, MarkerUnderline } from '@/features/portal/brand';

const features = [
  {
    icon: MousePointerClick,
    title: 'Record in the page',
    copy: 'Start the recorder on the page where the issue happens.',
  },
  {
    icon: Send,
    title: 'Stop & upload',
    copy: 'Finish the recording and upload it to your workspace in one step.',
  },
  {
    icon: Eye,
    title: 'Review in Sessions',
    copy: 'See selected frames and any narration once the recording is processed.',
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
        <div className="portal-gutter flex min-h-16 w-full flex-wrap items-center justify-between gap-2 py-2">
          <BrandWordmark />
          <div className="flex items-center gap-2">
            <Button asChild variant="ghost" size="sm">
              <Link to="/sign-in">Sign in</Link>
            </Button>
            <Button asChild size="sm">
              <Link to="/sign-up">Create account</Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="portal-gutter relative z-10 w-full flex-1 py-12 lg:py-16">
        <div className="grid items-center gap-14 lg:grid-cols-[1.05fr_0.95fr]">
          <section>
            <Eyebrow>Bug reports with context</Eyebrow>
            <h1 className="mt-4 max-w-2xl font-serif text-4xl font-semibold tracking-tight text-balance text-foreground sm:text-5xl xl:text-6xl">
              <MarkerUnderline>Show what happened in the browser.</MarkerUnderline>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-muted-foreground sm:text-lg">
              Record bugs and walkthroughs on your site, then review them with your team in
              Highlite.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button asChild size="lg" variant="highlight">
                <Link to="/sign-in">
                  Sign in
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link to="/sign-up">Create account</Link>
              </Button>
            </div>
          </section>

          <section aria-label="Example processed recording" className="relative w-full min-w-0">
            <div
              aria-hidden="true"
              className="absolute -inset-6 rounded-[2rem] bg-primary/[0.05] blur-2xl"
            />
            <Card className="relative gap-0 border-border/80 bg-card shadow-lg">
              <CardHeader className="gap-3 border-b border-border/70 pb-5">
                <div className="flex items-center justify-between gap-3">
                  <Badge variant="secondary" className="gap-1.5 font-normal">
                    <Sparkles aria-hidden="true" className="size-3" />
                    Example recording
                  </Badge>
                  <Badge variant="outline" className="gap-1.5 font-normal">
                    <Eye aria-hidden="true" className="size-3" />
                    Processed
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
    </div>
  );
}
