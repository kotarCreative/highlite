import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowRight, RotateCcw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { BrandWordmark } from '@/features/portal/brand';
import { CaptureFlow } from './capture-flow';
import { LandingTrial } from './landing-trial';
import { MarkerPaper } from './marker-paper';
import { useInView } from './use-in-view';

export function SignedOutLanding() {
  const hero = useInView<HTMLElement>();
  const footer = useInView<HTMLElement>();

  return (
    <MarkerPaper>
      <header className="border-b">
        <div className="landing-shell flex min-h-16 items-center justify-between gap-3 py-2">
          <BrandWordmark />
          <Button asChild size="sm">
            <Link to="/sign-up">Create account</Link>
          </Button>
        </div>
      </header>

      <main>
        <div className="landing-hero border-b">
          <div className="landing-shell grid items-center gap-11 py-12 lg:grid-cols-2 lg:gap-14 lg:py-16">
            <section ref={hero.ref} data-in-view={hero.inView} aria-labelledby="landing-title">
              <p className="landing-kicker text-muted-foreground">
                Screen capture &amp; custom automations
              </p>
              <h1
                id="landing-title"
                className="mt-5 font-serif text-[clamp(2rem,8.6vw,4.5rem)] leading-[1.04] tracking-[-0.055em] lg:text-[min(4.55vw,4rem)]"
              >
                Show it once.
                <br />
                <em>
                  Automate <span className="landing-swipe inline-block">the follow-up.</span>
                </em>
              </h1>
              <p className="mt-5 max-w-md text-base leading-7 text-muted-foreground sm:text-lg">
                Highlight what matters on screen. Highlite captures key frames and your narration.
                Your automations can turn those details into step-by-step guides, bug reports, or
                feature requests.
              </p>
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <Button asChild size="lg" variant="highlight">
                  <a href="#how-it-works">
                    See examples <ArrowDown aria-hidden="true" />
                  </a>
                </Button>
                <Button asChild size="lg" variant="ghost">
                  <a href="#landing-trial">
                    Try Highlite <ArrowRight aria-hidden="true" />
                  </a>
                </Button>
              </div>
            </section>
            <BugReportExample />
          </div>
        </div>

        <CaptureFlow />

        <section
          ref={footer.ref}
          data-in-view={footer.inView}
          aria-labelledby="landing-cta"
          className="landing-shell grid gap-10 py-14 sm:py-18 lg:grid-cols-2 lg:gap-16"
        >
          <LandingTrial />
          <div className="flex flex-col items-start gap-6 border-t pt-10 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-12">
            <div>
              <p className="landing-kicker text-muted-foreground">03 / Bring your tools</p>
              <h2 id="landing-cta" className="mt-2 font-serif text-3xl tracking-tight sm:text-4xl">
                Connect <span className="landing-swipe">your tools.</span>
              </h2>
              <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
                Send bug reports to your tracker or publish a guide in your team wiki. Connect your
                tools through MCP and review each automation before enabling it.
              </p>
            </div>
            <Button asChild size="lg" variant="highlight">
              <Link to="/sign-up">
                Create account <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </section>
      </main>

      <footer className="border-t pb-16">
        <div className="landing-shell flex flex-wrap items-center justify-between gap-3 py-5">
          <BrandWordmark />
          <a
            href="#how-it-works"
            className="focus-ring rounded text-sm text-muted-foreground hover:underline"
          >
            Automation examples
          </a>
        </div>
      </footer>
    </MarkerPaper>
  );
}

function BugReportExample() {
  const demo = useInView<HTMLElement>();

  function replay() {
    for (const animation of demo.ref.current?.getAnimations({ subtree: true }) ?? []) {
      if (animation instanceof CSSAnimation) {
        animation.currentTime = 0;
        animation.play();
      }
    }
  }

  return (
    <figure
      ref={demo.ref}
      data-in-view={demo.inView}
      className="landing-demo mx-auto w-full max-w-lg px-2 text-sm"
    >
      <div className="-rotate-2 rounded-xl border bg-card p-5 text-card-foreground shadow-lg sm:mr-12 sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <p className="landing-kicker text-muted-foreground">Sample key frame / Checkout</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="motion-reduce:hidden"
            onClick={replay}
            aria-label="Replay bug report example"
          >
            <RotateCcw aria-hidden="true" /> Replay
          </Button>
        </div>
        <dl className="my-4 space-y-2 rounded-lg bg-muted p-5 tabular-nums">
          <div className="flex justify-between">
            <dt>Subtotal</dt>
            <dd>$80.00</dd>
          </div>
          <div className="flex justify-between">
            <dt>Discount · SAVE20</dt>
            <dd>−$20.00</dd>
          </div>
          <div className="flex justify-between border-t border-dashed pt-3 font-semibold">
            <dt>Total</dt>
            <dd className="relative">
              $80.00
              <svg
                aria-hidden="true"
                viewBox="0 0 100 46"
                className="absolute top-1/2 left-1/2 w-22 -translate-1/2 -rotate-6 fill-none stroke-highlight-orange"
                strokeWidth="4"
              >
                <path
                  pathLength="1"
                  strokeLinecap="round"
                  d="M80 6C32 -3 0 11 4 27S102 51 96 20Q92 2 34 6"
                />
              </svg>
            </dd>
          </div>
        </dl>
        <blockquote className="font-serif text-lg italic">
          “I applied SAVE20, but the total is still $80.”
        </blockquote>
      </div>
      <figcaption className="relative mt-4 ml-5 rotate-2 sm:ml-20">
        <svg
          aria-hidden="true"
          viewBox="0 0 80 80"
          className="absolute top-0 -left-20 hidden w-18 fill-none stroke-foreground sm:block"
          strokeWidth="3"
          strokeLinecap="round"
        >
          <path pathLength="1" d="M7 6Q12 68 71 58" />
          <path pathLength="1" d="M54 44L72 58L56 73" />
        </svg>
        <div className="rounded-xl border bg-card p-5 text-card-foreground shadow-xl sm:p-6">
          <span className="landing-kicker bg-highlight px-1 text-highlight-foreground">
            Example bug report
          </span>
          <p className="mt-3 text-lg font-semibold tracking-tight">
            Discount doesn’t update the total
          </p>
          <ol className="my-2 list-inside list-decimal text-muted-foreground">
            <li>Add an $80 item to the cart.</li>
            <li>Apply SAVE20 at checkout.</li>
          </ol>
          <p>
            <strong>Expected:</strong> $60 · <strong>Actual:</strong> $80
          </p>
        </div>
      </figcaption>
    </figure>
  );
}
