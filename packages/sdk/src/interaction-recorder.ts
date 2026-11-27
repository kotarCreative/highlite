/**
 * Interaction bookkeeping that is independent of DOM event wiring.
 *
 * Text edits are sampled and coalesced, while a click on a submit control is held for
 * one task so a real `submit` event can supersede it. A click is only evidence of a
 * blocked or validation-failed submit when no submit event follows.
 */

/** Delay before a coalesced text edit is committed without another interaction. */
export const TEXT_EDIT_IDLE_MS = 500;

export interface CoalescedTextEdit {
  key: string;
  firstAtMs: number;
  lastAtMs: number;
  value: string;
}

/** Text fields are sampled, never logged keystroke by keystroke. */
export class TextEditCoalescer {
  readonly #maxWindowMs: number;
  #pending: CoalescedTextEdit | undefined;

  constructor(maxWindowMs = 2_000) {
    this.#maxWindowMs = maxWindowMs;
  }

  get hasPending(): boolean {
    return this.#pending !== undefined;
  }

  /**
   * Add a sample. Returns the previous edit when it must be committed: the user moved
   * to another field, or the edit has been open for the maximum window.
   */
  push(key: string, value: string, atMs: number): CoalescedTextEdit | undefined {
    const pending = this.#pending;
    if (!pending) {
      this.#pending = { key, value, firstAtMs: atMs, lastAtMs: atMs };
      return undefined;
    }
    if (pending.key !== key) {
      this.#pending = { key, value, firstAtMs: atMs, lastAtMs: atMs };
      return { ...pending };
    }
    pending.value = value;
    pending.lastAtMs = atMs;
    if (atMs - pending.firstAtMs >= this.#maxWindowMs) {
      this.#pending = undefined;
      return { ...pending };
    }
    return undefined;
  }

  flush(): CoalescedTextEdit | undefined {
    const pending = this.#pending;
    this.#pending = undefined;
    return pending ? { ...pending } : undefined;
  }

  clear(): void {
    this.#pending = undefined;
  }
}

interface DeferredSubmitClick<Form, Payload> {
  form: Form;
  payload: Payload;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export interface InteractionRecorderOptions<Payload> {
  /** Record a held submit click that was not followed by a submit event. */
  recordClick(payload: Payload): void;
  recordTextEdit(edit: CoalescedTextEdit): void;
  /** A capture that stopped must not record a late click or edit. */
  isRecording(): boolean;
  textIdleMs?: number;
  /** Maximum time one coalesced text edit may stay open. */
  textWindowMs?: number;
}

export class InteractionRecorder<Form, Payload> {
  readonly #options: InteractionRecorderOptions<Payload>;
  readonly #pendingSubmitClicks = new Set<DeferredSubmitClick<Form, Payload>>();
  readonly #textEdits: TextEditCoalescer;
  #textEditTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: InteractionRecorderOptions<Payload>) {
    this.#options = options;
    this.#textEdits = new TextEditCoalescer(options.textWindowMs);
  }

  /**
   * Commit preceding text, then hold a submit-control click for one task. A
   * synchronous `submit` event cancels it; otherwise the click is the only evidence
   * that the attempt was blocked.
   */
  deferSubmitClick(form: Form, payload: Payload): void {
    this.flushTextEdit();
    const pending: DeferredSubmitClick<Form, Payload> = {
      form,
      payload,
      timer: undefined,
    };
    pending.timer = setTimeout(() => {
      this.#pendingSubmitClicks.delete(pending);
      if (this.#options.isRecording()) this.#options.recordClick(pending.payload);
    }, 0);
    this.#pendingSubmitClicks.add(pending);
  }

  /** Record every held click now, in click order. */
  flushSubmitClicks(): void {
    for (const pending of this.#pendingSubmitClicks) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      this.#pendingSubmitClicks.delete(pending);
      if (this.#options.isRecording()) this.#options.recordClick(pending.payload);
    }
  }

  /** Drop held clicks without recording them; used when a capture ends or resets. */
  clearSubmitClicks(): void {
    for (const pending of this.#pendingSubmitClicks) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
    }
    this.#pendingSubmitClicks.clear();
  }

  /** A submit event proves the most recent held click for this form was redundant. */
  cancelSubmitClick(form: Form): void {
    let latest: DeferredSubmitClick<Form, Payload> | undefined;
    for (const pending of this.#pendingSubmitClicks) {
      if (pending.form === form) latest = pending;
    }
    if (!latest) return;
    if (latest.timer !== undefined) clearTimeout(latest.timer);
    this.#pendingSubmitClicks.delete(latest);
  }

  /** Sample a text field; commits the previous field or a max-window edit immediately. */
  pushTextEdit(key: string, value: string, atMs: number): void {
    const committed = this.#textEdits.push(key, value, atMs);
    if (committed) this.#options.recordTextEdit(committed);
    this.#scheduleTextEditFlush();
  }

  /** Commit one coalesced edit now. A stopped capture discards it instead. */
  flushTextEdit(): void {
    if (this.#textEditTimer !== undefined) {
      clearTimeout(this.#textEditTimer);
      this.#textEditTimer = undefined;
    }
    if (!this.#options.isRecording()) {
      this.#textEdits.clear();
      return;
    }
    const edit = this.#textEdits.flush();
    if (edit) this.#options.recordTextEdit(edit);
  }

  /** Cancel every timer and discard pending state without recording anything. */
  clear(): void {
    this.clearSubmitClicks();
    if (this.#textEditTimer !== undefined) {
      clearTimeout(this.#textEditTimer);
      this.#textEditTimer = undefined;
    }
    this.#textEdits.clear();
  }

  #scheduleTextEditFlush(): void {
    if (this.#textEditTimer !== undefined) clearTimeout(this.#textEditTimer);
    this.#textEditTimer = setTimeout(() => {
      this.#textEditTimer = undefined;
      this.flushTextEdit();
    }, this.#options.textIdleMs ?? TEXT_EDIT_IDLE_MS);
  }
}
