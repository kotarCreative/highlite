import { createHighlite, type HighliteController } from '@highlite/sdk';
import {
  AlertTriangle,
  Check,
  Circle,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  processTrialArchive,
  readTrialEndpoint,
  TrialCompilerError,
  type TrialReview,
} from './trial-compiler';

type Phase = 'idle' | 'starting' | 'recording' | 'processing' | 'review' | 'failed';

function trialErrorMessage(error: unknown): string {
  if (error instanceof TrialCompilerError) return error.message;
  return 'The trial recording could not be processed. Try again with a shorter session.';
}

export function LandingTrial({
  trialEndpoint,
}: {
  trialEndpoint?: string | undefined;
} = {}) {
  const endpoint = readTrialEndpoint(trialEndpoint ?? import.meta.env.VITE_HIGHLITE_TRIAL_ENDPOINT);
  const [phase, setPhase] = useState<Phase>('idle');
  const [microphone, setMicrophone] = useState(false);
  const [review, setReview] = useState<TrialReview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const controllerRef = useRef<HighliteController | null>(null);
  const processingRef = useRef(false);
  const stoppingRef = useRef(false);
  const mountedRef = useRef(true);
  const lifecycleRef = useRef<AbortController | null>(null);

  async function releaseController(): Promise<void> {
    const controller = controllerRef.current;
    controllerRef.current = null;
    if (!controller) return;
    try {
      await controller.discard();
    } catch {
      // A stopped capture is already released; teardown must still continue.
    }
    try {
      await controller.destroy();
    } catch {
      // The toolbar may already be gone after an interrupted start.
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    const lifecycle = new AbortController();
    lifecycleRef.current = lifecycle;

    function cleanup(): void {
      lifecycle.abort();
      void releaseController();
    }

    window.addEventListener('pagehide', cleanup);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', cleanup);
      cleanup();
    };
    // The controller ref is intentionally read at cleanup time, not captured.
  }, []);

  async function processCapture(
    endpointUrl: string,
    controller: HighliteController,
  ): Promise<void> {
    if (processingRef.current) return;
    processingRef.current = true;
    setPhase('processing');
    setStatus('Sending the recording to the trial compiler…');

    try {
      const archive = await controller.export({ download: false });
      const signal = lifecycleRef.current?.signal;
      const result = await processTrialArchive(endpointUrl, archive, signal ? { signal } : {});
      if (!mountedRef.current) return;
      setReview(result);
      setFailure(null);
      setPhase('review');
      setStatus(
        result.frames.length === 1
          ? 'Trial compiler returned 1 frame and a transcript.'
          : `Trial compiler returned ${result.frames.length} frames and a transcript.`,
      );
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      setFailure(trialErrorMessage(error));
      setReview(null);
      setPhase('failed');
      setStatus('The trial compiler did not return a review. Nothing was kept in this page.');
    } finally {
      processingRef.current = false;
      await releaseController();
    }
  }

  async function start(): Promise<void> {
    if (endpoint.kind !== 'ok' || (phase !== 'idle' && phase !== 'failed')) return;
    setReview(null);
    setFailure(null);
    setStatus('Requesting screen sharing. Choose this tab when your browser asks.');
    setPhase('starting');

    let controller: HighliteController;
    try {
      controller = createHighlite({
        ui: 'floating',
        startOnLaunch: true,
        capture: {
          microphone,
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
          startLabel: 'Start trial recording',
          stopLabel: 'Stop & process',
          disclosure: `Stop & process sends this recording's source to the trial compiler${
            microphone ? ', including microphone narration' : '. Microphone narration is off'
          }. The compiler returns selected frames and a transcript for review in this page only.`,
        },
      });
    } catch (error) {
      if (!mountedRef.current) return;
      setPhase('failed');
      setFailure(trialErrorMessage(error));
      setStatus('');
      return;
    }

    controllerRef.current = controller;
    controller.on('recording-started', ({ microphone: microphoneState }) => {
      if (!mountedRef.current) return;
      setPhase('recording');
      setStatus(
        microphoneState === 'active'
          ? 'Recording this page with microphone narration. Use the Highlite dock to annotate, mark, or Stop & process.'
          : microphoneState === 'denied'
            ? 'Recording this page without microphone narration. Use the Highlite dock to annotate, mark, or Stop & process.'
            : 'Recording this page with the microphone off. Use the Highlite dock to annotate, mark, or Stop & process.',
      );
    });
    controller.on('cancelled', () => {
      if (!mountedRef.current) {
        void releaseController();
        return;
      }
      setPhase('idle');
      setStatus('Recording discarded. Nothing was sent.');
      void releaseController();
    });
    controller.on('error', ({ message }) => {
      if (!mountedRef.current) return;
      setStatus(message);
    });
    controller.on('processing-complete', ({ deliberate }) => {
      if (!deliberate) {
        if (mountedRef.current) {
          setPhase('idle');
          setStatus('Capture stopped without processing. Nothing was sent.');
        }
        void releaseController();
        return;
      }
      void processCapture(endpoint.endpoint, controller);
    });

    try {
      await controller.start();
    } catch (error) {
      if (!mountedRef.current) {
        void releaseController();
        return;
      }
      setPhase('failed');
      setFailure(trialErrorMessage(error));
      setStatus('');
      void releaseController();
    }
  }

  function discardReview(): void {
    setReview(null);
    setFailure(null);
    setPhase('idle');
    setStatus('Trial review discarded from this page.');
  }

  async function stopRecording(): Promise<void> {
    const controller = controllerRef.current;
    if (!controller || stoppingRef.current) return;
    stoppingRef.current = true;
    setStatus('Finishing the recording…');
    try {
      await controller.stop({ deliberate: true });
    } catch {
      if (!mountedRef.current) return;
      setStatus('The recording could not be stopped.');
    } finally {
      stoppingRef.current = false;
    }
  }

  const setupMessage =
    endpoint.kind === 'missing'
      ? 'Trial compiler is not configured. Set VITE_HIGHLITE_TRIAL_ENDPOINT for this deployment.'
      : endpoint.kind === 'invalid'
        ? endpoint.message
        : null;

  return (
    <section
      id="landing-trial"
      aria-labelledby="landing-trial-title"
      className="min-w-0 scroll-mt-6"
    >
      <p className="landing-kicker text-muted-foreground">01 / Live trial</p>
      <h2 id="landing-trial-title" className="my-3 font-serif text-3xl tracking-tight">
        Record this page.
      </h2>
      <p className="mb-4 max-w-md text-sm leading-6 text-muted-foreground">
        Start a short recording of this landing page, annotate what matters with the floating
        Highlite dock, then process it here. The trial records the real page, not a sample site.
      </p>

      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="border-b px-4 py-4 sm:px-5">
          <h3 className="font-serif text-xl tracking-tight">Annotate the real landing page</h3>
          <ol className="mt-3 grid gap-2 text-sm leading-6 text-muted-foreground sm:grid-cols-2">
            <li className="flex gap-2">
              <span className="font-mono text-[0.625rem] leading-6">01</span>
              <span>Start the trial and choose this tab in the browser share prompt.</span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-[0.625rem] leading-6">02</span>
              <span>Use the Highlite dock to draw, circle, highlight, or mark what matters.</span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-[0.625rem] leading-6">03</span>
              <span>
                Choose <strong>Stop &amp; process</strong> to send the source to the trial compiler.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-[0.625rem] leading-6">04</span>
              <span>Review the returned frames and transcript here, then discard them.</span>
            </li>
          </ol>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            Annotations stay with the recording. Narration is optional and the microphone stays off
            until you enable it.
          </p>
        </div>

        <div className="px-4 py-3 sm:px-5">
          {setupMessage && (
            <p
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {setupMessage}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="status" className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
              {phase === 'idle' &&
                (status || 'Ready for a short recording. Choose this tab when your browser asks.')}
              {phase === 'starting' && (
                <span className="flex items-center gap-1.5">
                  <Circle aria-hidden="true" className="size-2 fill-warning text-warning" />
                  {status}
                </span>
              )}
              {phase === 'recording' && (
                <span className="flex items-center gap-1.5">
                  <Circle
                    aria-hidden="true"
                    className="landing-record-dot size-2 fill-destructive text-destructive"
                  />{' '}
                  {status}
                </span>
              )}
              {phase === 'processing' && (
                <span className="flex items-center gap-1.5">
                  <Circle aria-hidden="true" className="size-2 fill-warning text-warning" />
                  {status}
                </span>
              )}
              {phase === 'review' && status}
              {phase === 'failed' && (
                <span className="flex items-center gap-1.5 text-destructive">
                  <AlertTriangle aria-hidden="true" className="size-3" /> {failure}
                </span>
              )}
            </div>

            {phase === 'recording' && (
              <div className="flex flex-wrap items-center gap-3">
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  Annotate the page with the floating dock.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="highlight"
                  onClick={() => void stopRecording()}
                >
                  <Square aria-hidden="true" /> Stop &amp; process
                </Button>
              </div>
            )}

            {(phase === 'idle' || phase === 'failed') && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={microphone}
                    onChange={(event) => setMicrophone(event.currentTarget.checked)}
                    className="size-4 accent-[var(--highlight)]"
                  />
                  {microphone ? (
                    <Mic aria-hidden="true" className="size-3.5" />
                  ) : (
                    <MicOff aria-hidden="true" className="size-3.5" />
                  )}
                  Record microphone narration (optional)
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="highlight"
                  disabled={endpoint.kind !== 'ok'}
                  onClick={() => void start()}
                >
                  {phase === 'failed' ? (
                    <RotateCcw aria-hidden="true" />
                  ) : (
                    <Play aria-hidden="true" />
                  )}
                  {phase === 'failed' ? 'Try another recording' : 'Start trial recording'}
                </Button>
              </div>
            )}

            {phase === 'review' && (
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-1.5 text-xs font-medium text-success">
                  <Check aria-hidden="true" className="size-3" /> Review in memory
                </span>
                <Button type="button" size="sm" variant="outline" onClick={discardReview}>
                  <Trash2 aria-hidden="true" /> Discard review
                </Button>
              </div>
            )}
          </div>

          <p className="mt-3 text-[0.6875rem] leading-4 text-muted-foreground">
            <Square aria-hidden="true" className="mr-1 inline size-2.5 fill-current" />
            Only a visible <strong>Stop &amp; process</strong> control sends a recording. Closing
            the permission prompt, discarding the session, or leaving this page sends nothing.
          </p>
        </div>
      </div>

      {review && (
        <section
          aria-labelledby="trial-review-title"
          className="mt-4 rounded-xl border bg-card p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="landing-kicker text-muted-foreground">Trial result</p>
              <h3 id="trial-review-title" className="mt-1 font-serif text-2xl tracking-tight">
                Selected frames &amp; transcript
              </h3>
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={discardReview}>
              <Trash2 aria-hidden="true" /> Discard
            </Button>
          </div>

          {review.frames.length > 0 ? (
            <ol className="mt-4 grid gap-3 sm:grid-cols-2">
              {review.frames.map((frame, index) => (
                <li
                  key={`${index}-${frame.caption.slice(0, 24)}`}
                  className="overflow-hidden rounded-lg border"
                >
                  <img
                    src={frame.image}
                    alt={
                      frame.caption ? `Frame ${index + 1}: ${frame.caption}` : `Frame ${index + 1}`
                    }
                    className="block aspect-video w-full bg-muted object-contain"
                  />
                  <p className="border-t px-3 py-2 text-xs leading-5">
                    <span className="mr-2 font-mono text-[0.625rem] text-muted-foreground">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    {frame.caption || 'No caption returned.'}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-4 rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
              The trial compiler returned no frames. The transcript below may still describe the
              session.
            </p>
          )}

          <div className="mt-5 border-t pt-4">
            <h4 className="landing-kicker text-muted-foreground">Transcript</h4>
            <p className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap text-sm leading-6">
              {review.transcript.trim() || 'No narration was transcribed.'}
            </p>
          </div>
        </section>
      )}
    </section>
  );
}
