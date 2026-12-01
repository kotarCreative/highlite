import type { HighliteBundle, HighliteController, HighliteEventHandler } from '@highlite/sdk';
import type { EmbedCompileStatusSource } from './embed-compile-status';

const COMPILED_FILE_NAME = 'highlite-session-compiled.zip';
const RAW_FILE_NAME = 'highlite-session-raw.zip';

/** Optional free-form context is written into the ZIP as this plain-text entry. */
export const EMBED_REVIEW_COMMENTS_FILE_NAME = 'comments.txt';
/** Keeps the ZIP entry bounded while leaving room for a few paragraphs of context. */
export const EMBED_REVIEW_COMMENTS_MAX_LENGTH = 2_000;
/** Trailing debounce for rebuilding the local ZIP while the reviewer types. */
export const EMBED_REVIEW_COMMENTS_DEBOUNCE_MS = 400;

export const EMBED_REVIEW_COMMENTS_COPY = {
  label: 'General comments (optional)',
} as const;

export const EMBED_REVIEW_COPY = {
  compiled: {
    // The normal compiled review stays unbadged; only a raw fallback needs a label.
    badge: '',
    save: 'Save compiled ZIP',
  },
  raw: {
    badge: 'Raw capture — not compiled',
    save: 'Save raw ZIP',
  },
} as const;

export const EMBED_REVIEW_ZERO_FRAMES = 'No screenshots are included in this ZIP.';
export const EMBED_REVIEW_DISCLOSURE_TITLE = 'Included in this upload';

/**
 * Copy for the explicit relay-send variant. The host opts in by passing
 * `delivery`; nothing is uploaded until the reviewer activates the action.
 */
export const EMBED_REVIEW_SEND_COPY = {
  action: 'Send capture',
  sending: 'Sending capture…',
  failed: 'Could not send the capture.',
  sent: 'Capture sent.',
  done: 'Done',
} as const;

/** Labels for the single-row screenshot rail and its overflow-only controls. */
export const EMBED_REVIEW_FRAMES_COPY = {
  label: 'Screenshots included in the ZIP',
  previous: 'Previous',
  next: 'Next',
  previousLabel: 'Previous screenshot',
  nextLabel: 'Next screenshot',
} as const;

export type EmbedReviewVariant = keyof typeof EMBED_REVIEW_COPY;
export type EmbedReviewPrepareState = 'preparing' | 'ready' | 'failed';
/** Local save is the default; `send` exists only when a delivery adapter is configured. */
export type EmbedReviewDestination = 'save' | 'send';
export type EmbedReviewSendState = 'idle' | 'sending' | 'sent' | 'failed';
export type EmbedReviewDeliveryMode = 'relay' | 'upload';

/** Optional copy overrides for a delivery variant such as the raw-source upload. */
export interface EmbedReviewCopyOverrides {
  badge?: string;
  action?: string;
  sending?: string;
  failed?: string;
  sent?: string;
  done?: string;
}

/**
 * Explicit relay delivery. The host owns the endpoint, credentials, and SDK
 * transport; the review only hands over the optional extra files and a signal
 * that is aborted by discard, a new capture, destroy, or page hide.
 */
export type EmbedReviewSendCapture = (
  extraFiles: Readonly<Record<string, Blob>> | undefined,
  signal: AbortSignal,
) => Promise<void>;

/**
 * Optional explicit relay Send for the compiled review. A raw fallback is never
 * uploaded: the review keeps its local Save raw ZIP action. The review never
 * sees an endpoint or token.
 */
export interface EmbedReviewDelivery {
  send: EmbedReviewSendCapture;
  /** Relay is compiled-only by default; upload sends a raw source capture. */
  mode?: EmbedReviewDeliveryMode;
  /** Whether Send accepts only a compiled bundle or the raw source bundle. */
  accepts?: 'compiled' | 'raw';
  /** The upload requires a retained source video; a capture without one cannot be sent. */
  requiresVideo?: boolean;
  /** Fixed statements shown before the reviewer sends. */
  disclosure?: readonly string[];
  copy?: EmbedReviewCopyOverrides;
  /** Visible explanation when the capture cannot be sent. */
  blockedMessage?: string;
}

export interface EmbedReviewFrameSource {
  path: string;
  label: string;
  blob: Blob;
}

export interface EmbedReviewFrame extends EmbedReviewFrameSource {
  previewUrl: string | null;
}

export interface EmbedReviewState {
  visible: boolean;
  variant: EmbedReviewVariant;
  frames: readonly EmbedReviewFrame[];
  prepare: EmbedReviewPrepareState;
  downloadUrl: string | null;
  fileName: string;
  /** Draft comment text, capped by `EMBED_REVIEW_COMMENTS_MAX_LENGTH`; blank omits the entry. */
  comments: string;
  /** `save` keeps the local ZIP review; `send` makes explicit delivery the only action. */
  destination: EmbedReviewDestination;
  send: EmbedReviewSendState;
  deliveryMode: EmbedReviewDeliveryMode | null;
  disclosure: readonly string[];
  /** Visible reason Send is unavailable, or `null` when the capture can be sent. */
  sendBlocked: string | null;
}

export type EmbedReviewController = Pick<HighliteController, 'export' | 'discard' | 'on' | 'off'>;

export interface EmbedReviewSessionOptions {
  controller: EmbedReviewController;
  /** Gates opening while compilation is still active; the bundle marker picks the variant. */
  compileStatus: EmbedCompileStatusSource;
  /** Defaults to `URL.createObjectURL`; injectable so tests do not need a browser. */
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  /**
   * Test seam for the local ZIP build. The argument is the active comment text,
   * or `null` when the reviewer left it blank. The default builds the ZIP through
   * `controller.export({ download: false, extraFiles })` without mutating the bundle.
   */
  createArchive?: (comments: string | null) => Promise<Blob>;
  /** Trailing debounce for comment-driven rebuilds; defaults to `EMBED_REVIEW_COMMENTS_DEBOUNCE_MS`. */
  commentsDebounceMs?: number;
  /**
   * Opts into explicit relay delivery for a compiled review. The review never
   * builds a ZIP or keeps a download URL in send mode; activating Send calls the
   * policy once with the optional extra files and an abort signal. A raw
   * fallback keeps local save. Without it, the local save review is unchanged.
   */
  delivery?: EmbedReviewDelivery;
}

export interface EmbedReviewSession {
  getState(): EmbedReviewState;
  subscribe(listener: (state: EmbedReviewState) => void): () => void;
  /**
   * Replace the optional comment draft. In local save mode a change invalidates
   * and rebuilds the ZIP; in send mode the draft is read once at Send time.
   */
  setComments(text: string): void;
  /** Send the capture for the configured relay variant; a no-op in local save mode. */
  send(): void;
  /** Retry a failed local ZIP build or relay send. */
  retry(): void;
  discard(): Promise<void>;
  destroy(): void;
}

export interface EmbedReviewUiOptions extends Omit<EmbedReviewSessionOptions, 'controller'> {
  doc?: Document;
}

export interface EmbedReviewUi {
  destroy(): void;
}

function isFrameImage(path: string, blob: Blob): boolean {
  if (!path.startsWith('frames/')) return false;
  if (blob.type.startsWith('image/')) return true;
  return /\.(?:png|jpe?g|webp|gif|avif)$/i.test(path);
}

/**
 * Return the image files that the SDK will put in the ZIP, in manifest order.
 * The manifest's keyframe order is the capture/compiler order; files not
 * referenced by a keyframe still ship in the ZIP, so they follow deterministically.
 */
export function selectReviewFrames(bundle: HighliteBundle): EmbedReviewFrameSource[] {
  const files = bundle.files;
  const selected: EmbedReviewFrameSource[] = [];
  const seen = new Set<string>();

  const add = (path: string): void => {
    if (seen.has(path)) return;
    const blob = files[path];
    if (!blob || !isFrameImage(path, blob)) return;
    seen.add(path);
    selected.push({ path, label: `Screenshot ${selected.length + 1}`, blob });
  };

  for (const keyframe of bundle.manifest.keyframes) add(keyframe.imagePath);
  for (const path of Object.keys(files)) add(path);

  return selected;
}

/**
 * Cap overly long programmatic input to the same bound as the textarea. Blank or
 * whitespace-only comments are omitted; otherwise the text is preserved verbatim,
 * including internal and trailing newlines.
 */
export function normalizeReviewComments(text: string): string {
  const capped =
    text.length > EMBED_REVIEW_COMMENTS_MAX_LENGTH
      ? text.slice(0, EMBED_REVIEW_COMMENTS_MAX_LENGTH)
      : text;
  return capped.trim().length === 0 ? '' : capped;
}

/** The extra ZIP entry for the active comments, or `undefined` when none should ship. */
export function createReviewCommentFiles(
  comments: string | null,
): Readonly<Record<string, Blob>> | undefined {
  if (comments === null || comments.length === 0) return undefined;
  return {
    [EMBED_REVIEW_COMMENTS_FILE_NAME]: new Blob([comments], {
      type: 'text/plain;charset=utf-8',
    }),
  };
}

function closedState(): EmbedReviewState {
  return {
    visible: false,
    variant: 'raw',
    frames: [],
    prepare: 'preparing',
    downloadUrl: null,
    fileName: RAW_FILE_NAME,
    comments: '',
    destination: 'save',
    send: 'idle',
    deliveryMode: null,
    disclosure: [],
    sendBlocked: null,
  };
}

function isActiveCompile(phase: string): boolean {
  return phase === 'starting' || phase === 'compiling' || phase === 'rendering';
}

/**
 * The bundle's own processing marker decides what the ZIP is. A missing marker
 * is a raw capture: older bundles and unmarked fallbacks must never be labelled
 * compiled, regardless of what the compiler status happened to report.
 */
function reviewVariant(bundle: HighliteBundle): EmbedReviewVariant {
  return bundle.processing?.kind === 'compiled' ? 'compiled' : 'raw';
}

function hasSourceVideo(bundle: HighliteBundle): boolean {
  const path = bundle.manifest.artifacts.video;
  if (!path) return false;
  const video = bundle.files[path];
  return video instanceof Blob && video.size > 0;
}

function blockedReason(
  bundle: HighliteBundle,
  delivery: EmbedReviewDelivery | undefined,
): string | null {
  if (!delivery?.requiresVideo) return null;
  if (hasSourceVideo(bundle)) return null;
  return (
    delivery.blockedMessage ??
    'No source video was recorded, so this capture cannot be uploaded. Discard it and try again.'
  );
}

export function createEmbedReviewSession(options: EmbedReviewSessionOptions): EmbedReviewSession {
  const createObjectURL = options.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectURL = options.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const createArchive =
    options.createArchive ??
    ((comments: string | null) => {
      const extraFiles = createReviewCommentFiles(comments);
      return options.controller.export({
        download: false,
        ...(extraFiles ? { extraFiles } : {}),
      });
    });
  const commentsDebounceMs = options.commentsDebounceMs ?? EMBED_REVIEW_COMMENTS_DEBOUNCE_MS;
  const delivery = options.delivery;

  let state = closedState();
  let pendingBundle: HighliteBundle | null = null;
  let previewUrls: string[] = [];
  let downloadUrl: string | null = null;
  let prepareToken = 0;
  let commentsTimer: ReturnType<typeof setTimeout> | null = null;
  let sendAbort: AbortController | null = null;
  let sendToken = 0;
  let destroyed = false;
  const listeners = new Set<(state: EmbedReviewState) => void>();

  const emit = (): void => {
    const snapshot = state;
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Presentation must never break capture lifecycle cleanup.
      }
    }
  };

  const revoke = (url: string): void => {
    try {
      revokeObjectURL(url);
    } catch {
      // Revocation is best effort and must not leak a stale URL back into state.
    }
  };

  const releaseUrls = (): void => {
    for (const url of previewUrls) revoke(url);
    previewUrls = [];
    if (downloadUrl !== null) {
      revoke(downloadUrl);
      downloadUrl = null;
    }
  };

  const cancelCommentsTimer = (): void => {
    if (commentsTimer === null) return;
    clearTimeout(commentsTimer);
    commentsTimer = null;
  };

  /**
   * Invalidate any in-flight relay send and abort its transport. A late resolve or
   * rejection is ignored, so a discarded review can never report success or retry.
   */
  const abortSend = (): void => {
    sendToken += 1;
    const controller = sendAbort;
    sendAbort = null;
    if (controller === null) return;
    try {
      controller.abort();
    } catch {
      // Aborting is best effort; the generation check still ignores late outcomes.
    }
  };

  const close = (): void => {
    cancelCommentsTimer();
    abortSend();
    prepareToken += 1;
    pendingBundle = null;
    releaseUrls();
    const wasVisible = state.visible;
    state = closedState();
    if (wasVisible) emit();
  };

  const startPrepare = (): void => {
    cancelCommentsTimer();
    prepareToken += 1;
    const token = prepareToken;
    if (downloadUrl !== null) {
      revoke(downloadUrl);
      downloadUrl = null;
    }
    state = { ...state, prepare: 'preparing', downloadUrl: null };
    emit();
    const comments = state.comments.length > 0 ? state.comments : null;

    void createArchive(comments)
      .then((blob) => {
        if (destroyed || token !== prepareToken) return;
        let url: string;
        try {
          url = createObjectURL(blob);
        } catch {
          state = { ...state, prepare: 'failed', downloadUrl: null };
          emit();
          return;
        }
        downloadUrl = url;
        state = { ...state, prepare: 'ready', downloadUrl: url };
        emit();
      })
      .catch(() => {
        if (destroyed || token !== prepareToken) return;
        state = { ...state, prepare: 'failed', downloadUrl: null };
        emit();
      });
  };

  /**
   * Explicit relay delivery. The host's policy owns the URL, token, and SDK
   * transport; the review only forwards the optional extra files and an abort
   * signal. Nothing here runs until the reviewer activates Send.
   */
  const destinationFor = (variant: EmbedReviewVariant): EmbedReviewDestination =>
    delivery && (variant === 'compiled' || delivery.accepts === 'raw') ? 'send' : 'save';

  const startSend = (): void => {
    if (!delivery || destroyed || !state.visible || state.destination !== 'send') return;
    if (state.sendBlocked !== null) return;
    if (state.send === 'sending' || state.send === 'sent') return;
    sendToken += 1;
    const token = sendToken;
    if (sendAbort !== null) {
      const previous = sendAbort;
      sendAbort = null;
      try {
        previous.abort();
      } catch {
        // A replacement attempt starts with a fresh generation regardless.
      }
    }
    const controller = new AbortController();
    sendAbort = controller;
    const extraFiles = createReviewCommentFiles(state.comments.length > 0 ? state.comments : null);
    state = { ...state, send: 'sending' };
    emit();

    const attempt = (async () => delivery.send(extraFiles, controller.signal))();
    void attempt
      .then(async () => {
        if (destroyed || token !== sendToken) return;
        sendAbort = null;
        // The relay accepted the capture, so the local SDK bundle is no longer needed.
        try {
          await options.controller.discard();
        } catch {
          // Delivery still succeeded even if the SDK had already released the bundle.
        }
        if (destroyed || token !== sendToken) return;
        pendingBundle = null;
        state = { ...state, send: 'sent' };
        emit();
      })
      .catch(() => {
        if (destroyed || token !== sendToken) return;
        sendAbort = null;
        state = { ...state, send: 'failed' };
        emit();
      });
  };

  const open = (bundle: HighliteBundle, variant: EmbedReviewVariant): void => {
    pendingBundle = null;
    cancelCommentsTimer();
    abortSend();
    releaseUrls();
    prepareToken += 1;

    const frames: EmbedReviewFrame[] = selectReviewFrames(bundle).map((frame) => {
      let previewUrl: string | null = null;
      try {
        previewUrl = createObjectURL(frame.blob);
      } catch {
        // The frame stays represented; only its preview is unavailable.
      }
      return { ...frame, previewUrl };
    });
    previewUrls = frames.flatMap((frame) => (frame.previewUrl ? [frame.previewUrl] : []));
    const destination = destinationFor(variant);

    state = {
      visible: true,
      variant,
      frames,
      prepare: destination === 'send' ? 'ready' : 'preparing',
      downloadUrl: null,
      fileName: variant === 'compiled' ? COMPILED_FILE_NAME : RAW_FILE_NAME,
      comments: '',
      destination,
      send: 'idle',
      deliveryMode: delivery?.mode ?? (delivery ? 'relay' : null),
      disclosure: delivery?.disclosure ?? [],
      sendBlocked: destination === 'send' ? blockedReason(bundle, delivery) : null,
    };
    emit();
    // Send mode has no local ZIP to prepare: the SDK builds the archive only
    // if the reviewer explicitly activates Send.
    if (destination === 'save') startPrepare();
  };

  /**
   * Invalidate the current ZIP synchronously, then rebuild once typing settles.
   * A native save link must never point at a ZIP that predates the visible draft.
   */
  const scheduleCommentsPrepare = (): void => {
    cancelCommentsTimer();
    commentsTimer = setTimeout(() => {
      commentsTimer = null;
      if (destroyed || !state.visible) return;
      startPrepare();
    }, commentsDebounceMs);
  };

  const maybeOpen = (): void => {
    if (destroyed || state.visible || pendingBundle === null) return;
    const phase = options.compileStatus.get().phase;
    if (isActiveCompile(phase)) return;
    open(pendingBundle, reviewVariant(pendingBundle));
  };

  const onRecordingStarted: HighliteEventHandler<'recording-started'> = () => {
    // The SDK has already reset the old session. Never call discard() here:
    // that would cancel the capture that just began.
    close();
  };
  const onProcessingStarted: HighliteEventHandler<'processing-started'> = () => {
    close();
  };
  const onProcessingComplete: HighliteEventHandler<'processing-complete'> = ({ bundle }) => {
    pendingBundle = bundle;
    maybeOpen();
  };
  const onCancelled: HighliteEventHandler<'cancelled'> = () => {
    close();
  };

  const unsubscribeStatus = options.compileStatus.subscribe(maybeOpen);
  options.controller.on('recording-started', onRecordingStarted);
  options.controller.on('processing-started', onProcessingStarted);
  options.controller.on('processing-complete', onProcessingComplete);
  options.controller.on('cancelled', onCancelled);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setComments(text) {
      if (destroyed || !state.visible) return;
      const comments = normalizeReviewComments(text);
      if (comments === state.comments) return;
      if (state.destination === 'send') {
        // No local archive and no debounce: the draft is read once at Send time.
        if (state.send === 'sending' || state.send === 'sent') return;
        state = { ...state, comments };
        emit();
        return;
      }
      cancelCommentsTimer();
      // Invalidate immediately even before the debounce elapses: a late archive
      // for an older draft must never regain the save link.
      prepareToken += 1;
      if (downloadUrl !== null) {
        revoke(downloadUrl);
        downloadUrl = null;
      }
      state = { ...state, comments, prepare: 'preparing', downloadUrl: null };
      emit();
      scheduleCommentsPrepare();
    },
    send() {
      startSend();
    },
    retry() {
      if (destroyed || !state.visible) return;
      if (state.destination === 'send') {
        if (state.send !== 'failed' || state.sendBlocked !== null) return;
        startSend();
        return;
      }
      if (state.prepare !== 'failed') return;
      startPrepare();
    },
    async discard() {
      if (!state.visible) return;
      const alreadySent = state.destination === 'send' && state.send === 'sent';
      close();
      // A successful send already released the SDK bundle; do not discard twice.
      if (alreadySent) return;
      try {
        await options.controller.discard();
      } catch {
        // The local review is gone even if the SDK had already released it.
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelCommentsTimer();
      abortSend();
      prepareToken += 1;
      releaseUrls();
      unsubscribeStatus();
      options.controller.off('recording-started', onRecordingStarted);
      options.controller.off('processing-started', onProcessingStarted);
      options.controller.off('processing-complete', onProcessingComplete);
      options.controller.off('cancelled', onCancelled);
      const wasVisible = state.visible;
      state = closedState();
      if (wasVisible) emit();
      listeners.clear();
    },
  };
}

const REVIEW_STYLES = `
:host {
  all: initial;
  display: block;
  position: fixed;
  inset: 0;
  z-index: 2147483002;
  color-scheme: light dark;
  font: 15px/1.45 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #30232d;
}
:host([hidden]) { display: none !important; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.backdrop {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(48, 35, 45, 0.68);
  overflow: auto;
}
.panel {
  display: flex;
  width: min(960px, 100%);
  max-height: min(880px, calc(100dvh - 32px));
  flex-direction: column;
  overflow: hidden;
  border: 0;
  border-radius: 24px;
  background: #fffdf5;
  box-shadow: 0 28px 90px rgba(32, 22, 28, 0.38), 0 1px 2px rgba(48, 35, 45, 0.12);
  outline: none;
}
.header { padding: 28px 32px 0; }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 12px;
  padding: 0;
  border: 0;
  background: none;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.badge::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.badge.raw { color: #9a5700; }
.title {
  margin: 0;
  font-size: clamp(22px, 2.4vw, 28px);
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.02em;
}
.body {
  min-height: 0;
  overflow: auto;
  padding: 26px 32px 8px;
  background: transparent;
}
.comments {
  margin: 28px 0 0;
  padding: 0;
  border: 0;
  background: none;
}
.comments-label {
  display: block;
  color: #30232d;
  font-size: 13px;
  font-weight: 650;
}
.comments-input {
  display: block;
  width: 100%;
  min-height: 58px;
  margin-top: 8px;
  padding: 10px 12px;
  border: 0;
  border-radius: 12px;
  background: #f1e9da;
  color: #30232d;
  font: inherit;
  font-size: 14px;
  line-height: 1.45;
  resize: vertical;
}
.comments-input:hover { background: #ebe1d0; }
.comments-input:focus-visible {
  outline: 3px solid #a92261;
  outline-offset: 2px;
}
.frames {
  display: flex;
  gap: 20px;
  margin: 0;
  padding: 2px 2px 4px;
  list-style: none;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-x: contain;
  scroll-snap-type: x mandatory;
  scrollbar-width: thin;
}
.frames:focus-visible {
  outline: 3px solid #a92261;
  outline-offset: 3px;
  border-radius: 12px;
}
.frames > li {
  flex: 0 0 clamp(240px, 45%, 420px);
  min-width: 0;
  scroll-snap-align: center;
  scroll-snap-stop: always;
}
/* A lone screenshot keeps the full readable width of the old static layout. */
.frames > li:only-child { flex-basis: 100%; }
.frames-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}
.frames-nav button {
  min-height: 34px;
  padding: 6px 12px;
  border-radius: 9px;
  background: transparent;
  color: #6b5963;
  font-size: 13px;
  font-weight: 650;
}
.frames-nav button:hover:not(:disabled) { background: rgba(48, 35, 45, 0.06); color: #30232d; }
.frames-nav button:disabled { opacity: 0.42; cursor: default; }
figure {
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
}
img {
  display: block;
  width: 100%;
  max-height: min(54vh, 540px);
  border: 1px solid rgba(48, 35, 45, 0.12);
  border-radius: 10px;
  background: #f1ebe1;
  object-fit: contain;
}
figcaption {
  padding: 0;
  margin-top: 10px;
  color: #75636c;
  font-size: 12px;
  font-weight: 650;
  letter-spacing: 0.01em;
}
.empty {
  padding: 32px 8px;
  border: 0;
  background: none;
  color: #75636c;
  text-align: center;
}
.disclosure {
  margin: 24px 0 0;
  padding: 14px 16px;
  border-radius: 12px;
  background: #f1e9da;
}
.disclosure-title {
  margin: 0 0 6px;
  color: #30232d;
  font-size: 13px;
  font-weight: 700;
}
.disclosure-list {
  margin: 0;
  padding-left: 18px;
  color: #6b5963;
  font-size: 13px;
  line-height: 1.5;
}
.disclosure-list li + li { margin-top: 3px; }
.footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 24px 32px calc(26px + env(safe-area-inset-bottom));
  border-top: 0;
  background: transparent;
}
.status {
  min-height: 20px;
  max-width: 44ch;
  margin: 0;
  color: #75636c;
  font-size: 12px;
}
.status[data-tone='error'] { color: #b4232d; font-weight: 600; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: auto; }
button, .primary {
  min-height: 44px;
  border: 0;
  border-radius: 10px;
  padding: 10px 16px;
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}
button:focus-visible, .primary:focus-visible {
  outline: 3px solid #a92261;
  outline-offset: 2px;
}
.secondary {
  background: transparent;
  color: #6b5963;
  font-weight: 600;
}
.secondary:hover { background: rgba(48, 35, 45, 0.06); color: #30232d; }
.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #efff3d;
  color: #30232d;
  text-decoration: none;
}
.primary:hover { background: #e4f42c; }
.primary[aria-disabled='true'] {
  cursor: progress;
  opacity: 0.55;
}
button.primary:disabled {
  cursor: progress;
  opacity: 0.55;
}
.status[data-tone='success'] { color: #2f6b46; font-weight: 650; }
.comments-input:disabled { cursor: not-allowed; opacity: 0.7; }
@media (max-width: 560px) {
  .backdrop { padding: 0; }
  .panel { width: 100%; max-height: 100dvh; min-height: 100dvh; border: 0; border-radius: 0; }
  .header { padding: 20px 20px 0; }
  .body { padding: 20px 20px 8px; }
  .footer { padding: 20px 20px calc(20px + env(safe-area-inset-bottom)); }
  /* One readable screenshot per view with a sliver of the next as the swipe cue. */
  .frames { gap: 12px; }
  .frames > li { flex-basis: 86%; }
  .actions { width: 100%; }
  .actions .primary, .actions .secondary, .actions button { flex: 1 1 100%; justify-content: center; }
}
@media (prefers-color-scheme: dark) {
  :host { color: #f7efe8; }
  .panel { background: #1b1519; box-shadow: 0 28px 90px rgba(0, 0, 0, 0.66); }
  .badge.raw { color: #ffc46b; }
  figcaption, .status { color: #c4b2bc; }
  .comments-label { color: #f7efe8; }
  .disclosure { background: #2a2228; }
  .disclosure-title { color: #f7efe8; }
  .disclosure-list { color: #c4b2bc; }
  .comments-input { background: #2a2228; color: #f7efe8; }
  .comments-input:hover { background: #332a30; }
  img { border-color: rgba(247, 239, 232, 0.14); background: #2a2228; }
  .secondary { color: #c4b2bc; }
  .secondary:hover { background: rgba(255, 255, 255, 0.08); color: #f7efe8; }
  .frames-nav button { color: #c4b2bc; }
  .frames-nav button:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08); color: #f7efe8; }
  .primary { background: #efff3d; color: #30232d; }
  .primary:hover { background: #e4f42c; }
  .status[data-tone='error'] { color: #ff7b81; }
  .status[data-tone='success'] { color: #8ee0ad; }
}
@media (prefers-reduced-motion: reduce) {
  * { scroll-behavior: auto !important; }
}
`;

function appendTextElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  parent: ParentNode,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  parent.append(element);
  return element;
}

export function mountEmbedReviewUi(
  controller: EmbedReviewController,
  options: EmbedReviewUiOptions,
): EmbedReviewUi {
  const doc = options.doc ?? document;
  const host = doc.createElement('div');
  host.setAttribute('data-highlite-embed-review', '');
  host.hidden = true;
  const shadow = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = REVIEW_STYLES;
  shadow.append(style);

  const backdrop = doc.createElement('div');
  backdrop.className = 'backdrop';
  const panel = doc.createElement('div');
  panel.className = 'panel';
  panel.tabIndex = -1;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'highlite-review-title');
  backdrop.append(panel);
  shadow.append(backdrop);

  const header = doc.createElement('header');
  header.className = 'header';
  panel.append(header);
  const badge = appendTextElement(doc, header, 'span', 'badge');
  badge.hidden = true;
  const title = appendTextElement(doc, header, 'h2', 'title', 'Review your capture');
  title.id = 'highlite-review-title';

  const body = doc.createElement('div');
  body.className = 'body';
  panel.append(body);
  const framesList = appendTextElement(doc, body, 'ol', 'frames');
  framesList.setAttribute('aria-label', EMBED_REVIEW_FRAMES_COPY.label);
  framesList.tabIndex = -1;
  // The controls only appear when the row actually overflows; a lone or fitting
  // set keeps the plain, scrollbar-free presentation.
  const framesNav = appendTextElement(doc, body, 'div', 'frames-nav');
  framesNav.hidden = true;
  const previousButton = appendTextElement(
    doc,
    framesNav,
    'button',
    'rail-button',
    EMBED_REVIEW_FRAMES_COPY.previous,
  );
  previousButton.type = 'button';
  previousButton.setAttribute('aria-label', EMBED_REVIEW_FRAMES_COPY.previousLabel);
  const nextButton = appendTextElement(
    doc,
    framesNav,
    'button',
    'rail-button',
    EMBED_REVIEW_FRAMES_COPY.next,
  );
  nextButton.type = 'button';
  nextButton.setAttribute('aria-label', EMBED_REVIEW_FRAMES_COPY.nextLabel);
  const empty = appendTextElement(doc, body, 'p', 'empty');
  const disclosure = appendTextElement(doc, body, 'section', 'disclosure');
  disclosure.hidden = true;
  appendTextElement(doc, disclosure, 'h3', 'disclosure-title', EMBED_REVIEW_DISCLOSURE_TITLE);
  const disclosureList = appendTextElement(doc, disclosure, 'ul', 'disclosure-list');
  // Comments follow the previews (or the empty state) so the reviewer reads the
  // evidence first. Tab order is still declared in `focusables`, not DOM order.
  const commentsGroup = appendTextElement(doc, body, 'div', 'comments');
  const commentsLabel = appendTextElement(
    doc,
    commentsGroup,
    'label',
    'comments-label',
    EMBED_REVIEW_COMMENTS_COPY.label,
  );
  commentsLabel.htmlFor = 'highlite-review-comments';
  const commentsInput = doc.createElement('textarea');
  commentsInput.id = 'highlite-review-comments';
  commentsInput.className = 'comments-input';
  commentsInput.rows = 2;
  commentsInput.maxLength = EMBED_REVIEW_COMMENTS_MAX_LENGTH;
  // Keep the draft away from host autofill and spelling/grammar services.
  commentsInput.autocomplete = 'off';
  commentsInput.autocapitalize = 'off';
  commentsInput.setAttribute('autocorrect', 'off');
  commentsInput.spellcheck = false;
  commentsGroup.append(commentsInput);

  const footer = doc.createElement('footer');
  footer.className = 'footer';
  panel.append(footer);
  const status = appendTextElement(doc, footer, 'p', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const actions = appendTextElement(doc, footer, 'div', 'actions');
  const discardButton = appendTextElement(doc, actions, 'button', 'secondary', 'Discard');
  discardButton.type = 'button';
  const retryButton = appendTextElement(doc, actions, 'button', 'secondary', 'Try again');
  retryButton.type = 'button';
  retryButton.hidden = true;
  const saveLink = appendTextElement(doc, actions, 'a', 'primary', 'Save ZIP');
  saveLink.setAttribute('aria-disabled', 'true');
  saveLink.tabIndex = -1;
  saveLink.hidden = true;
  const sendButton = appendTextElement(
    doc,
    actions,
    'button',
    'primary',
    EMBED_REVIEW_SEND_COPY.action,
  );
  sendButton.type = 'button';
  sendButton.hidden = true;

  const session = createEmbedReviewSession({ ...options, controller });
  let wasVisible = false;
  let previousFocus: HTMLElement | null = null;
  let framesKey = '';
  let previousSend: EmbedReviewSendState = 'idle';

  const restoreFocus = (): void => {
    const target = previousFocus;
    previousFocus = null;
    if (target && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // A host page may have removed the original control.
      }
    }
  };

  const sendCopy = (): Record<keyof typeof EMBED_REVIEW_SEND_COPY, string> => ({
    ...EMBED_REVIEW_SEND_COPY,
    ...options.delivery?.copy,
  });

  const updateStatus = (current: EmbedReviewState): void => {
    if (current.destination === 'send') {
      if (current.sendBlocked !== null) {
        status.textContent = current.sendBlocked;
        status.setAttribute('data-tone', 'error');
      } else if (current.send === 'sending') {
        status.textContent = sendCopy().sending;
        status.removeAttribute('data-tone');
      } else if (current.send === 'failed') {
        status.textContent = sendCopy().failed;
        status.setAttribute('data-tone', 'error');
      } else if (current.send === 'sent') {
        status.textContent = sendCopy().sent;
        status.setAttribute('data-tone', 'success');
      } else {
        status.textContent = '';
        status.removeAttribute('data-tone');
      }
      return;
    }
    if (current.prepare === 'preparing') {
      status.textContent = 'Preparing ZIP…';
      status.removeAttribute('data-tone');
    } else if (current.prepare === 'failed') {
      status.textContent = 'The ZIP could not be prepared.';
      status.setAttribute('data-tone', 'error');
    } else {
      status.textContent = '';
      status.removeAttribute('data-tone');
    }
  };

  let railIndex = 0;

  const frameCount = (): number => session.getState().frames.length;

  const railOverflows = (): boolean => framesList.scrollWidth > framesList.clientWidth + 1;

  /**
   * Read the screenshot the rail is resting on. Layout numbers are unavailable in
   * tests and before the first paint, so callers keep the last index instead.
   */
  const measureRailIndex = (): number | null => {
    const items = [...framesList.children] as HTMLElement[];
    if (items.length === 0) return null;
    const maxScroll = Math.max(0, framesList.scrollWidth - framesList.clientWidth);
    let nearest: number | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    items.forEach((item, index) => {
      const left = item.offsetLeft;
      const width = item.offsetWidth;
      if (!Number.isFinite(left) || !Number.isFinite(width)) return;
      // Compare against each item's snap position, clamped like the browser does
      // at the first and last item where centering is not reachable.
      const snap = Math.min(maxScroll, Math.max(0, left + width / 2 - framesList.clientWidth / 2));
      const distance = Math.abs(snap - framesList.scrollLeft);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    });
    return nearest;
  };

  const scrollRailTo = (index: number): void => {
    const item = framesList.children[index] as HTMLElement | undefined;
    if (!item) return;
    if (typeof item.scrollIntoView === 'function') {
      item.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
      return;
    }
    const centered = item.offsetLeft + item.offsetWidth / 2 - framesList.clientWidth / 2;
    const maxScroll = Math.max(0, framesList.scrollWidth - framesList.clientWidth);
    const left = Number.isFinite(centered) ? Math.min(maxScroll, Math.max(0, centered)) : 0;
    if (typeof framesList.scrollTo === 'function') {
      framesList.scrollTo({ left, behavior: 'auto' });
    } else {
      framesList.scrollLeft = left;
    }
  };

  const syncRail = (): void => {
    const overflows = railOverflows();
    const count = frameCount();
    railIndex = Math.min(Math.max(railIndex, 0), Math.max(count - 1, 0));
    framesList.tabIndex = overflows ? 0 : -1;
    framesNav.hidden = !overflows;
    previousButton.disabled = !overflows || railIndex <= 0;
    nextButton.disabled = !overflows || railIndex >= count - 1;
  };

  const stepRail = (delta: number): void => {
    if (!railOverflows()) return;
    const measured = measureRailIndex();
    if (measured !== null) railIndex = measured;
    const last = Math.max(frameCount() - 1, 0);
    const target = Math.min(Math.max(railIndex + delta, 0), last);
    if (target !== railIndex) {
      railIndex = target;
      scrollRailTo(target);
    }
    syncRail();
  };

  const onRailKeyDown = (event: KeyboardEvent): void => {
    // Only the rail itself owns arrows; the comments textarea keeps native caret keys.
    if (event.target !== framesList || !railOverflows()) return;
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      railIndex = event.key === 'Home' ? 0 : Math.max(frameCount() - 1, 0);
      scrollRailTo(railIndex);
      syncRail();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    stepRail(event.key === 'ArrowRight' ? 1 : -1);
  };

  const onRailScroll = (): void => {
    const measured = measureRailIndex();
    if (measured !== null) railIndex = measured;
    syncRail();
  };

  const renderFrames = (current: EmbedReviewState): void => {
    const key = current.frames
      .map((frame) => `${frame.path}\u0000${frame.previewUrl ?? ''}\u0000${frame.label}`)
      .join('\u0001');
    if (key === framesKey) return;
    framesKey = key;

    while (framesList.firstChild) framesList.firstChild.remove();
    for (const frame of current.frames) {
      const item = doc.createElement('li');
      const figure = doc.createElement('figure');
      const image = doc.createElement('img');
      image.loading = 'lazy';
      image.decoding = 'async';
      image.alt = `${frame.label} included in the ZIP`;
      if (frame.previewUrl) {
        image.src = frame.previewUrl;
      } else {
        image.hidden = true;
      }
      const caption = doc.createElement('figcaption');
      caption.textContent = frame.label;
      figure.append(image, caption);
      item.append(figure);
      framesList.append(item);
    }
    railIndex = 0;
    framesList.scrollLeft = 0;
  };

  const focusables = (): HTMLElement[] => {
    const candidates: HTMLElement[] = [];
    // The rail and its controls join the dialog's tab loop only when it overflows.
    if (!framesNav.hidden) candidates.push(framesList, previousButton, nextButton);
    if (!commentsInput.disabled) candidates.push(commentsInput);
    candidates.push(discardButton);
    if (!retryButton.hidden) candidates.push(retryButton);
    if (!saveLink.hidden) candidates.push(saveLink);
    if (!sendButton.hidden && !sendButton.disabled) candidates.push(sendButton);
    return candidates;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!session.getState().visible) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      void session.discard();
      return;
    }
    if (event.key !== 'Tab') return;

    const items = focusables();
    if (items.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const active = shadow.activeElement as HTMLElement | null;
    const index = items.indexOf(active ?? panel);
    if (event.shiftKey) {
      if (index <= 0) {
        event.preventDefault();
        items[items.length - 1]!.focus();
      }
      return;
    }
    if (index === -1 || index === items.length - 1) {
      event.preventDefault();
      items[0]!.focus();
    }
  };

  const onCommentsInput = (): void => {
    session.setComments(commentsInput.value);
  };
  const onDiscardClick = (): void => {
    void session.discard();
  };
  const onRetryClick = (): void => {
    session.retry();
  };
  const onSendClick = (): void => {
    const current = session.getState();
    if (current.destination === 'send' && current.send === 'sent') {
      // The relay already accepted the capture; close the finished review.
      void session.discard();
      return;
    }
    session.send();
  };
  const onPreviousClick = (): void => {
    stepRail(-1);
  };
  const onNextClick = (): void => {
    stepRail(1);
  };

  doc.addEventListener('keydown', onKeyDown, true);
  commentsInput.addEventListener('input', onCommentsInput);
  discardButton.addEventListener('click', onDiscardClick);
  retryButton.addEventListener('click', onRetryClick);
  sendButton.addEventListener('click', onSendClick);
  framesList.addEventListener('keydown', onRailKeyDown);
  framesList.addEventListener('scroll', onRailScroll, { passive: true });
  previousButton.addEventListener('click', onPreviousClick);
  nextButton.addEventListener('click', onNextClick);

  const render = (current: EmbedReviewState): void => {
    const opening = current.visible && !wasVisible;
    const closing = !current.visible && wasVisible;
    if (opening) previousFocus = (doc.activeElement as HTMLElement | null) ?? null;
    // Clear a discarded draft from the DOM immediately, including while hidden.
    if (commentsInput.value !== current.comments) commentsInput.value = current.comments;
    host.hidden = !current.visible;
    if (!current.visible) {
      if (closing) restoreFocus();
      wasVisible = false;
      previousSend = 'idle';
      return;
    }

    const copy = EMBED_REVIEW_COPY[current.variant];
    const uploadMode = current.destination === 'send' && current.deliveryMode === 'upload';
    const badgeText = (uploadMode ? options.delivery?.copy?.badge : undefined) ?? copy.badge;
    badge.textContent = badgeText;
    badge.className = badgeText ? `badge ${current.variant}` : 'badge';
    badge.hidden = badgeText.length === 0;
    empty.textContent = EMBED_REVIEW_ZERO_FRAMES;
    empty.hidden = current.frames.length !== 0;
    disclosure.hidden = current.disclosure.length === 0;
    while (disclosureList.firstChild) disclosureList.firstChild.remove();
    for (const statement of current.disclosure) {
      const item = doc.createElement('li');
      item.textContent = statement;
      disclosureList.append(item);
    }
    renderFrames(current);
    syncRail();

    const sendMode = current.destination === 'send';
    commentsInput.disabled =
      sendMode &&
      (current.send === 'sending' || current.send === 'sent' || current.sendBlocked !== null);
    saveLink.textContent = copy.save;
    saveLink.download = current.fileName;
    const ready = !sendMode && current.prepare === 'ready' && current.downloadUrl !== null;
    if (ready) {
      saveLink.href = current.downloadUrl!;
      saveLink.removeAttribute('aria-disabled');
      saveLink.tabIndex = 0;
      saveLink.hidden = false;
    } else {
      saveLink.removeAttribute('href');
      saveLink.setAttribute('aria-disabled', 'true');
      saveLink.tabIndex = -1;
      saveLink.hidden = true;
    }
    if (sendMode) {
      const labels = sendCopy();
      sendButton.hidden = false;
      sendButton.disabled = current.send === 'sending' || current.sendBlocked !== null;
      if (current.send === 'sending') {
        sendButton.textContent = labels.sending;
        sendButton.setAttribute('aria-busy', 'true');
      } else if (current.send === 'sent') {
        sendButton.textContent = labels.done;
        sendButton.removeAttribute('aria-busy');
      } else {
        sendButton.textContent = current.send === 'failed' ? 'Try again' : labels.action;
        sendButton.removeAttribute('aria-busy');
      }
    } else {
      sendButton.hidden = true;
      sendButton.disabled = true;
      sendButton.removeAttribute('aria-busy');
    }
    retryButton.hidden = sendMode || current.prepare !== 'failed';
    updateStatus(current);

    // A disabled send control cannot keep focus, so move it to the actionable
    // state after failure or success and let the status region announce the change.
    if (sendMode && current.send !== previousSend) {
      if (current.send === 'sending') panel.focus();
      if (current.send === 'failed' || current.send === 'sent') sendButton.focus();
      previousSend = current.send;
    } else if (!sendMode) {
      previousSend = 'idle';
    }

    if (opening) panel.focus();
    wasVisible = true;
  };

  const unsubscribe = session.subscribe(render);
  render(session.getState());
  (doc.body ?? doc.documentElement).append(host);

  const pageWindow = doc.defaultView;
  const onPageHide = (): void => {
    void session.discard();
  };
  pageWindow?.addEventListener('pagehide', onPageHide);
  pageWindow?.addEventListener('resize', syncRail);
  const ResizeObserverCtor = pageWindow?.ResizeObserver;
  const railObserver = ResizeObserverCtor ? new ResizeObserverCtor(() => syncRail()) : null;
  railObserver?.observe(framesList);
  railObserver?.observe(panel);

  return {
    destroy() {
      unsubscribe();
      railObserver?.disconnect();
      pageWindow?.removeEventListener('pagehide', onPageHide);
      pageWindow?.removeEventListener('resize', syncRail);
      doc.removeEventListener('keydown', onKeyDown, true);
      commentsInput.removeEventListener('input', onCommentsInput);
      discardButton.removeEventListener('click', onDiscardClick);
      retryButton.removeEventListener('click', onRetryClick);
      sendButton.removeEventListener('click', onSendClick);
      framesList.removeEventListener('keydown', onRailKeyDown);
      framesList.removeEventListener('scroll', onRailScroll);
      previousButton.removeEventListener('click', onPreviousClick);
      nextButton.removeEventListener('click', onNextClick);
      session.destroy();
      host.remove();
    },
  };
}
