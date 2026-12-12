import { createId } from './ids';

/**
 * Recorder states. `stopped` holds a completed bundle, `cancelled` holds no
 * bundle, and `destroyed` is terminal. Only `idle`, `stopped`, and `cancelled`
 * can begin another attempt.
 */
export type CaptureState =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'processing'
  | 'stopped'
  | 'cancelled'
  | 'destroyed';

/** The identity and stale-completion token for one capture attempt. */
export interface CaptureSession {
  readonly id: string;
  readonly token: number;
}

/** States that reject `start()` while a previous capture still owns the controller. */
const START_BLOCKED_STATES: ReadonlySet<CaptureState> = new Set([
  'starting',
  'recording',
  'processing',
  'destroyed',
]);

/**
 * Owns capture state, session identity, stale-completion tokens, and the
 * discard-after-processing intent. It intentionally contains no capture work:
 * the controller performs permissions, recording, and bundle assembly, then
 * asks this lifecycle to move between states.
 */
export class CaptureLifecycle {
  #state: CaptureState = 'idle';
  #sessionId = createId();
  #captureAttempted = false;
  #sessionToken = 0;
  #discardAfterProcessing = false;

  get state(): CaptureState {
    return this.#state;
  }

  /** The current or most recent capture ID, including before the first start. */
  get sessionId(): string {
    return this.#sessionId;
  }

  /** Monotonic token used to reject work that outlives its capture. */
  get token(): number {
    return this.#sessionToken;
  }

  /** Throws when `start()` must not begin a new attempt. */
  assertStartAllowed(): void {
    if (START_BLOCKED_STATES.has(this.#state)) {
      throw new Error('This Highlite controller is already running a session.');
    }
  }

  /**
   * Allocate the next capture identity and enter `starting`. Call only after
   * any prior cancelled start has settled. A stopped or cancelled capture keeps
   * its ID for retries; every later attempt gets a fresh ID, even after release.
   */
  beginAttempt(): CaptureSession {
    if (this.#state !== 'idle' || this.#captureAttempted) this.#sessionId = createId();
    this.#captureAttempted = true;
    this.#sessionToken += 1;
    this.#discardAfterProcessing = false;
    this.#state = 'starting';
    return { id: this.#sessionId, token: this.#sessionToken };
  }

  /** Enter `recording` after the permission and capture setup has finished. */
  markRecording(): void {
    this.#state = 'recording';
  }

  /** Enter `processing`; `stop()` must already have checked for an active capture. */
  beginProcessing(): void {
    if (this.#state !== 'recording') {
      throw new Error('There is no active Highlite session to stop.');
    }
    this.#state = 'processing';
  }

  /** Enter `stopped` once the processed or raw bundle is available. */
  markStopped(): void {
    this.#state = 'stopped';
  }

  /**
   * Cancel a start or recording. Ignored for already-finished controllers and
   * rejected while processing, where teardown cannot be made safe.
   */
  cancel(): { cancelled: boolean; wasStarting: boolean } {
    if (this.#state === 'cancelled' || this.#state === 'destroyed' || this.#state === 'stopped') {
      return { cancelled: false, wasStarting: false };
    }
    if (this.#state === 'processing') {
      throw new Error('Processing has started; the Highlite session can no longer be cancelled.');
    }
    const wasStarting = this.#state === 'starting';
    this.#state = 'cancelled';
    return { cancelled: true, wasStarting };
  }

  /** Request release after the current processing pass, before completion is observable. */
  requestDiscardAfterProcessing(): void {
    this.#discardAfterProcessing = true;
  }

  /** Consume the pending discard request at the one point where release is safe. */
  takeDiscardAfterProcessing(): boolean {
    const pending = this.#discardAfterProcessing;
    this.#discardAfterProcessing = false;
    return pending;
  }

  /** Return a released capture to `idle` and invalidate all of its pending work. */
  release(): void {
    this.#sessionToken += 1;
    this.#discardAfterProcessing = false;
    this.#state = 'idle';
  }

  /** Make the controller terminal. */
  destroy(): void {
    this.#state = 'destroyed';
  }

  /** True while `token` still identifies the capture that owns in-flight work. */
  isCurrent(token: number): boolean {
    return token === this.#sessionToken;
  }
}
