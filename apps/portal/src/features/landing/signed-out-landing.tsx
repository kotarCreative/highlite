import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowRight, Highlighter } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { BrandWordmark } from '@/features/portal/brand';
import { CaptureFlow } from './capture-flow';
import { DemoBrowser } from './demo-browser';
import { MarkerPaper } from './marker-paper';
import { useInView } from './use-in-view';

export function SignedOutLanding() {
  const [markerActive, setMarkerActive] = useState(false);
  const markerToggle = useRef<HTMLButtonElement>(null);
  const closeMarker = useCallback(() => {
    setMarkerActive(false);
    markerToggle.current?.focus({ preventScroll: true });
  }, []);
  const hero = useInView<HTMLElement>();
  const footer = useInView<HTMLElement>();

  return (
    <div className="landing-page min-h-dvh bg-background">
      <header className="border-b">
        <div className="landing-shell flex min-h-16 items-center justify-between gap-3 py-2">
          <BrandWordmark />
          <Button asChild size="sm">
            <Link to="/sign-up">Create account</Link>
          </Button>
        </div>
      </header>

      <MarkerPaper active={markerActive} onExit={closeMarker}>
        <div className="landing-hero border-b">
          <div className="landing-shell grid items-center gap-11 py-14 sm:py-19 lg:grid-cols-[1fr_1.04fr] lg:gap-14 lg:py-24">
            <section ref={hero.ref} data-in-view={hero.inView} aria-labelledby="landing-title">
              <p className="landing-kicker text-muted-foreground">
                Annotated recordings &amp; custom automations
              </p>
              <h1
                id="landing-title"
                className="mt-5 max-w-[12ch] font-serif text-[clamp(2.75rem,6vw,5.25rem)] leading-[0.99] tracking-[-0.055em]"
              >
                Show it once.{' '}
                <span className="landing-swipe inline-block italic">Put it to work.</span>
              </h1>
              <p className="mt-5 max-w-md text-base leading-7 text-muted-foreground sm:text-lg">
                Record a walkthrough and point out what matters. Your automation can turn a
                suggestion into a feature request, write steps to reproduce an issue, or check
                whether a recording backs up a bug report.
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Button asChild size="lg" variant="highlight">
                  <a href="#how-it-works">
                    Explore automations <ArrowDown aria-hidden="true" />
                  </a>
                </Button>
              </div>
            </section>
            <DemoBrowser />
          </div>
        </div>

        <CaptureFlow />

        <section
          ref={footer.ref}
          data-in-view={footer.inView}
          aria-labelledby="landing-cta"
          className="landing-shell py-14 sm:py-18"
        >
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="landing-kicker text-muted-foreground">03 / Bring your tools</p>
              <h2 id="landing-cta" className="mt-2 font-serif text-3xl tracking-tight sm:text-4xl">
                Give your agent <span className="landing-swipe">tools to act.</span>
              </h2>
              <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
                Connect the tools your team uses through MCP, then describe the follow-up you want.
                File bugs in your tracker, send feedback to your product backlog, or publish a
                walkthrough in your team wiki.
              </p>
            </div>
            <Button asChild size="lg" variant="highlight">
              <Link to="/sign-up">
                Create account <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </section>
      </MarkerPaper>

      <footer className="border-t">
        <div className="landing-shell flex flex-wrap items-center justify-between gap-3 py-5">
          <BrandWordmark />
          <div className="flex items-center gap-2">
            <a
              href="#how-it-works"
              className="focus-ring rounded text-sm text-muted-foreground hover:underline"
            >
              Automation examples
            </a>
            <Button
              ref={markerToggle}
              type="button"
              variant={markerActive ? 'highlight' : 'ghost'}
              size="icon-sm"
              aria-label="Marker mode"
              title="Marker mode"
              aria-pressed={markerActive}
              onClick={() => setMarkerActive((active) => !active)}
            >
              <Highlighter aria-hidden="true" />
            </Button>
          </div>
        </div>
      </footer>
    </div>
  );
}
