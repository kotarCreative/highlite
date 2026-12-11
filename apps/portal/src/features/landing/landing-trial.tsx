import { createHighlite } from '@highlite/sdk';
import { ArrowDownRight, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  processTrialArchive,
  readTrialEndpoint,
  TrialCompilerError,
  type TrialReview,
} from './trial-compiler';

export function LandingTrial({ trialEndpoint }: { trialEndpoint?: string | undefined } = {}) {
  const endpoint = readTrialEndpoint(trialEndpoint ?? import.meta.env.VITE_HIGHLITE_TRIAL_ENDPOINT);
  const endpointUrl = endpoint.kind === 'ok' ? endpoint.endpoint : null;
  const [review, setReview] = useState<TrialReview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const titleRef = useRef<HTMLHeadingElement>(null);
  const reviewTitleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!endpointUrl) return;

    function mountRecorder(url: string): () => void {
      const lifecycle = new AbortController();
      const { signal } = lifecycle;
      const controller = createHighlite({
        ui: 'floating',
        // Keep the site's result dialog above the recorder.
        zIndex: 40,
        startOnLaunch: true,
        capture: {
          microphone: true,
          frames: 'prompt',
          video: false,
          interactions: true,
          formValues: false,
        },
        privacy: {
          redactSelectors: ['[data-private]', '[data-highlite-private]', 'input[type="password"]'],
          includeQueryString: false,
        },
        uiCopy: {
          stopLabel: 'Stop & process',
          disclosure:
            'Stop & process sends your recording, including any microphone narration, to the trial compiler. Selected frames and a transcript are returned for review in this page only. Share only this tab and avoid sensitive content.',
        },
      });

      controller.on('recording-started', () => {
        if (signal.aborted) return;
        setReview(null);
        setFailure(null);
        setStatus('Recording. Use the floating toolbar to annotate or Stop & process.');
      });
      controller.on('cancelled', () => {
        if (signal.aborted) return;
        setStatus('Recording discarded. Nothing was sent.');
      });
      controller.on('recording-stopped', ({ deliberate }) => {
        if (signal.aborted || !deliberate) return;
        controller.setLauncherFeedback({
          kind: 'busy',
          message: 'Processing your trial recording.',
        });
        setStatus('Sending the recording to the trial compiler…');
      });
      controller.on('processing-complete', ({ deliberate }) => {
        if (signal.aborted) return;
        void finish(deliberate);
      });

      async function finish(deliberate: boolean): Promise<void> {
        let result: TrialReview | undefined;
        try {
          if (deliberate) {
            const archive = await controller.export({ download: false });
            result = await processTrialArchive(url, archive, { signal });
          }
        } catch (error) {
          if (!signal.aborted) {
            setFailure(
              error instanceof TrialCompilerError
                ? error.message
                : 'The trial recording could not be processed. Try a shorter session.',
            );
          }
        } finally {
          await controller.discard();
          if (!signal.aborted) {
            setStatus(deliberate ? '' : 'Capture stopped without processing. Nothing was sent.');
            setReview(result ?? null);
            controller.setLauncherFeedback(
              result ? { kind: 'success', message: 'Your trial review is ready.' } : null,
            );
          }
        }
      }

      return () => {
        lifecycle.abort();
        void controller
          .discard()
          .finally(() => controller.destroy())
          .catch(() => {});
      };
    }

    const url = endpointUrl;
    let disposeRecorder: (() => void) | undefined;
    function mount(): void {
      if (disposeRecorder) return;
      try {
        disposeRecorder = mountRecorder(url);
      } catch {
        setFailure('The Highlite recorder could not start in this browser.');
      }
    }
    function unmount(): void {
      disposeRecorder?.();
      disposeRecorder = undefined;
    }
    function restore(event: PageTransitionEvent): void {
      if (!event.persisted) return;
      setStatus('');
      setReview(null);
      setFailure(null);
      mount();
    }

    mount();
    window.addEventListener('pagehide', unmount);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', unmount);
      window.removeEventListener('pageshow', restore);
      unmount();
    };
  }, [endpointUrl]);

  const setupMessage =
    endpoint.kind === 'missing'
      ? 'Trial compiler is not configured for this deployment.'
      : endpoint.kind === 'invalid'
        ? endpoint.message
        : null;

  return (
    <section
      id="landing-trial"
      aria-labelledby="landing-trial-title"
      className="min-w-0 scroll-mt-8"
    >
      <p className="landing-kicker text-muted-foreground">02 / Live trial</p>
      <h2
        ref={titleRef}
        tabIndex={-1}
        id="landing-trial-title"
        className="mt-3 font-serif text-3xl tracking-tight sm:text-4xl"
      >
        Try Highlite right here.
      </h2>
      <p className="mt-3 max-w-sm text-sm leading-6 text-muted-foreground">
        Record this page, mark up what matters, then choose <strong>Stop &amp; process</strong> to
        review selected key frames and a transcript of any narration. No account needed.
      </p>

      {setupMessage ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {setupMessage}
        </p>
      ) : (
        <>
          <p className="mt-5 flex items-center gap-2 text-sm font-semibold">
            <ArrowDownRight aria-hidden="true" className="size-5 shrink-0" />
            Look for Highlite in the bottom-right corner.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            Share this tab and choose whether to narrate with your microphone.
          </p>
        </>
      )}

      <p role="status" className="mt-3 text-sm text-muted-foreground">
        {status}
      </p>
      {failure && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {failure}
        </p>
      )}

      <Dialog
        open={review !== null}
        onOpenChange={(open) => {
          if (open) return;
          setReview(null);
          setStatus('Trial review discarded from this page.');
        }}
      >
        {review && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl motion-reduce:animate-none"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              reviewTitleRef.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              titleRef.current?.focus();
            }}
          >
            <DialogHeader className="pr-6">
              <p className="landing-kicker text-muted-foreground">Trial result</p>
              <DialogTitle
                ref={reviewTitleRef}
                tabIndex={-1}
                className="font-serif text-2xl tracking-tight"
              >
                Selected frames &amp; transcript
              </DialogTitle>
              <DialogDescription>
                Closing this pop-up discards your trial results.
              </DialogDescription>
            </DialogHeader>

            {review.frames.length > 0 ? (
              <ol className="mt-4 grid gap-3 sm:grid-cols-2">
                {review.frames.map((frame, index) => (
                  <li key={index} className="overflow-hidden rounded-lg border">
                    <img
                      src={frame.image}
                      alt={
                        frame.caption
                          ? `Frame ${index + 1}: ${frame.caption}`
                          : `Frame ${index + 1}`
                      }
                      className="block aspect-video w-full bg-muted object-contain"
                    />
                    <p className="border-t px-3 py-2 text-xs leading-5">
                      {frame.caption || 'No caption returned.'}
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">The compiler returned no frames.</p>
            )}

            <div className="border-t pt-4">
              <h3 className="landing-kicker text-muted-foreground">Transcript</h3>
              <p className="mt-2 whitespace-pre-wrap text-sm leading-6">
                {review.transcript.trim() || 'No narration was transcribed.'}
              </p>
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" size="sm" variant="outline">
                  <Trash2 aria-hidden="true" /> Discard review
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
