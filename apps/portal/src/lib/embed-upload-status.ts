import {
  estimateRawCaptureSize,
  RAW_CAPTURE_UPLOAD_MAX_BYTES,
  type HighliteBundle,
  type HighliteController,
  type HighliteEventHandler,
} from '@highlite/sdk';
import { encodeSessionMetadataHeader } from '../../convex/captures/sessionMetadata';

export const EMBED_UPLOAD_UI_ATTRIBUTE = 'data-highlite-embed-upload';

const UPLOAD_LIMIT_LABEL = `${RAW_CAPTURE_UPLOAD_MAX_BYTES / (1024 * 1024)} MiB`;

export const EMBED_UPLOAD_STATUS_COPY = {
  title: 'Highlite upload',
  preparing: 'Preparing the raw source upload…',
  uploading: 'Uploading capture…',
  queued: 'Capture uploaded and queued.',
  failed: 'Could not upload the capture.',
  retry: 'Retry',
  dismiss: 'Dismiss',
  missingVideo: 'No source video was recorded, so this capture cannot be uploaded.',
  interrupted:
    'Recording stopped before Stop & upload, so nothing was uploaded. Dismiss to discard this capture.',
  approachingLimit: `The capture is close to the ${UPLOAD_LIMIT_LABEL} upload limit.`,
  oversized: `The capture exceeds the ${UPLOAD_LIMIT_LABEL} upload limit, so nothing was uploaded. This capture cannot be retried.`,
  videoTruncated:
    'Source video reached its recording cap and was truncated. The captured portion will be uploaded.',
} as const;

export type EmbedUploadPhase = 'idle' | 'preparing' | 'uploading' | 'queued' | 'failed';

export interface EmbedUploadState {
  visible: boolean;
  phase: EmbedUploadPhase;
  message: string;
  /** Non-blocking budget or truncation advice; keeps the panel open when set. */
  notice: string | null;
  canRetry: boolean;
  canDismiss: boolean;
}

export interface EmbedUploadFlowOptions {
  endpoint: string;
  token: string;
  /**
   * Versioned workflow disclosure marker shown before recording. The embed
   * sends it with every attempt and retry of this capture's raw upload. It is
   * a consent record, never permission; the server ignores unknown versions.
   */
  workflowDisclosureHeader?: string;
  /**
   * Read the host's current labels. The flow calls this once at a deliberate
   * stop and freezes the encoded header for that capture's automatic attempt
   * and every manual retry.
   */
  getSessionMetadata?: () => Readonly<Record<string, string>>;
}

export type EmbedUploadController = Pick<
  HighliteController,
  'on' | 'off' | 'discard' | 'uploadRaw'
>;

export interface EmbedUploadFlow {
  getState(): EmbedUploadState;
  subscribe(listener: (state: EmbedUploadState) => void): () => void;
  /** Retry one failed upload with the same SDK-owned per-capture upload id. */
  retry(): void;
  dismiss(): Promise<void>;
  destroy(): void;
}

function closedState(): EmbedUploadState {
  return {
    visible: false,
    phase: 'idle',
    message: '',
    notice: null,
    canRetry: false,
    canDismiss: false,
  };
}

function hasSourceVideo(bundle: HighliteBundle): boolean {
  const path = bundle.manifest.artifacts.video;
  if (!path) return false;
  const video = bundle.files[path];
  return video instanceof Blob && video.size > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function failureDetails(error: unknown): { message: string; allowRetry: boolean } {
  const message =
    error instanceof Error && error.message ? error.message : EMBED_UPLOAD_STATUS_COPY.failed;
  // The SDK marks known failures explicitly. An older or third-party rejection
  // stays visibly retryable, matching the previous behavior.
  const allowRetry =
    isRecord(error) && typeof error.retryable === 'boolean' ? error.retryable : true;
  return { message, allowRetry };
}

/**
 * One deliberate stop produces one automatic upload attempt. The flow never
 * starts from recording, a cancelled/failed start, recording-started, or
 * teardown; only a `processing-complete` bundle whose `deliberate` flag marks
 * the visible finish control. A programmatic stop, capture limit, ended share,
 * or provider failure can still complete processing, but it fails visibly
 * without uploading and cannot be retried into an implicit upload. A failed
 * deliberate attempt waits for an explicit Retry.
 */
export function createEmbedUploadFlow(
  controller: EmbedUploadController,
  options: EmbedUploadFlowOptions,
): EmbedUploadFlow {
  let state = closedState();
  let pendingBundle: HighliteBundle | null = null;
  let abort: AbortController | null = null;
  let attemptToken = 0;
  let startedForThisStop = false;
  let retryable = false;
  let destroyed = false;
  let frozenMetadataHeader: string | undefined;
  let metadataCaptured = false;
  let captureTruncation: string | null = null;
  const listeners = new Set<(state: EmbedUploadState) => void>();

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

  const abortAttempt = (): void => {
    attemptToken += 1;
    const current = abort;
    abort = null;
    if (!current) return;
    try {
      current.abort();
    } catch {
      // The generation check still ignores a late outcome.
    }
  };

  const reset = (): void => {
    abortAttempt();
    startedForThisStop = false;
    retryable = false;
    pendingBundle = null;
    frozenMetadataHeader = undefined;
    metadataCaptured = false;
    captureTruncation = null;
    const wasVisible = state.visible;
    state = closedState();
    if (wasVisible) emit();
  };

  /**
   * Freeze one snapshot for this deliberate stop. Later host calls, logout, or
   * an SPA user change cannot alter the capture's identity or a retry.
   */
  const captureMetadata = (): void => {
    if (metadataCaptured) return;
    metadataCaptured = true;
    try {
      frozenMetadataHeader =
        encodeSessionMetadataHeader(options.getSessionMetadata?.() ?? {}) ?? undefined;
    } catch {
      frozenMetadataHeader = undefined;
    }
  };

  const fail = (message: string, allowRetry: boolean): void => {
    retryable = allowRetry;
    state = {
      visible: true,
      phase: 'failed',
      message,
      notice: captureTruncation,
      canRetry: allowRetry,
      canDismiss: true,
    };
    emit();
  };

  const start = (bundle: HighliteBundle): void => {
    if (destroyed) return;
    pendingBundle = bundle;
    if (!hasSourceVideo(bundle)) {
      // A capture without source video cannot be fixed by repeating the upload.
      fail(EMBED_UPLOAD_STATUS_COPY.missingVideo, false);
      return;
    }

    const estimate = estimateRawCaptureSize(bundle);
    if (estimate.phase === 'over_limit') {
      // The shared estimator proves the STORE archive is over the hard cap, so
      // do not build or send it. This is not a retryable failure.
      fail(EMBED_UPLOAD_STATUS_COPY.oversized, false);
      return;
    }
    retryable = true;

    const advice: string[] = [];
    if (estimate.phase === 'near_limit') {
      advice.push(EMBED_UPLOAD_STATUS_COPY.approachingLimit);
    }
    if (captureTruncation) advice.push(captureTruncation);

    abortAttempt();
    attemptToken += 1;
    const token = attemptToken;
    const current = new AbortController();
    abort = current;
    const uploadingMessage =
      advice.length > 0
        ? `${EMBED_UPLOAD_STATUS_COPY.uploading} ${advice.join(' ')}`
        : EMBED_UPLOAD_STATUS_COPY.uploading;
    state = {
      visible: true,
      phase: 'uploading',
      message: uploadingMessage,
      notice: advice.length > 0 ? advice.join(' ') : null,
      canRetry: false,
      canDismiss: true,
    };
    emit();

    void controller
      .uploadRaw({
        endpoint: options.endpoint,
        token: options.token,
        ...(frozenMetadataHeader !== undefined
          ? { sessionMetadataHeader: frozenMetadataHeader }
          : {}),
        ...(options.workflowDisclosureHeader !== undefined
          ? { workflowDisclosureHeader: options.workflowDisclosureHeader }
          : {}),
        signal: current.signal,
      })
      .then(async () => {
        if (destroyed || token !== attemptToken) return;
        abort = null;
        pendingBundle = null;
        try {
          await controller.discard();
        } catch {
          // The upload is still queued even if the SDK already released the bundle.
        }
        if (destroyed || token !== attemptToken) return;
        state = {
          visible: true,
          phase: 'queued',
          message:
            advice.length > 0
              ? `${EMBED_UPLOAD_STATUS_COPY.queued} ${advice.join(' ')}`
              : EMBED_UPLOAD_STATUS_COPY.queued,
          notice: advice.length > 0 ? advice.join(' ') : null,
          canRetry: false,
          canDismiss: true,
        };
        emit();
      })
      .catch((error: unknown) => {
        if (destroyed || token !== attemptToken) return;
        abort = null;
        const failure = failureDetails(error);
        fail(failure.message, failure.allowRetry);
      });
  };

  const onRecordingStopped: HighliteEventHandler<'recording-stopped'> = ({ deliberate }) => {
    if (destroyed || !deliberate) return;
    captureMetadata();
  };

  const onProcessingStarted: HighliteEventHandler<'processing-started'> = ({ deliberate }) => {
    if (destroyed) return;
    startedForThisStop = false;
    retryable = false;
    if (!deliberate) {
      // A programmatic stop is not an upload. Keep the panel closed until the
      // completion tells the user plainly that nothing was sent.
      const wasVisible = state.visible;
      state = closedState();
      if (wasVisible) emit();
      return;
    }
    captureMetadata();
    state = {
      visible: true,
      phase: 'preparing',
      message: EMBED_UPLOAD_STATUS_COPY.preparing,
      notice: captureTruncation,
      canRetry: false,
      canDismiss: true,
    };
    emit();
  };
  const onProcessingComplete: HighliteEventHandler<'processing-complete'> = ({
    bundle,
    deliberate,
  }) => {
    if (destroyed || startedForThisStop) return;
    startedForThisStop = true;
    pendingBundle = bundle;
    if (!deliberate) {
      fail(EMBED_UPLOAD_STATUS_COPY.interrupted, false);
      return;
    }
    captureMetadata();
    start(bundle);
  };
  const onCaptureTruncated: HighliteEventHandler<'capture-truncated'> = ({ message }) => {
    if (destroyed) return;
    captureTruncation = message || EMBED_UPLOAD_STATUS_COPY.videoTruncated;
  };
  const onRecordingStarted = (): void => {
    reset();
  };
  const onCancelled = (): void => {
    reset();
  };

  controller.on('recording-stopped', onRecordingStopped);
  controller.on('processing-started', onProcessingStarted);
  controller.on('processing-complete', onProcessingComplete);
  controller.on('capture-truncated', onCaptureTruncated);
  controller.on('recording-started', onRecordingStarted);
  controller.on('cancelled', onCancelled);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retry() {
      if (destroyed || !retryable || state.phase !== 'failed' || pendingBundle === null) return;
      start(pendingBundle);
    },
    async dismiss() {
      if (!state.visible) return;
      abortAttempt();
      retryable = false;
      const bundle = pendingBundle;
      pendingBundle = null;
      state = closedState();
      emit();
      if (!bundle) return;
      try {
        await controller.discard();
      } catch {
        // Dismissal is complete even if the SDK had already released the capture.
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      abortAttempt();
      pendingBundle = null;
      controller.off('recording-stopped', onRecordingStopped);
      controller.off('processing-started', onProcessingStarted);
      controller.off('processing-complete', onProcessingComplete);
      controller.off('capture-truncated', onCaptureTruncated);
      controller.off('recording-started', onRecordingStarted);
      controller.off('cancelled', onCancelled);
      const wasVisible = state.visible;
      state = closedState();
      if (wasVisible) emit();
      listeners.clear();
    },
  };
}

const UPLOAD_STYLES = `
:host {
  all: initial;
  display: block;
  position: fixed;
  inset: auto 16px 16px 16px;
  z-index: 2147483002;
  color-scheme: light dark;
  font: 15px/1.45 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #30232d;
}
:host([hidden]) { display: none !important; }
@media (min-width: 720px) {
  :host { inset: auto auto 20px 20px; width: min(440px, calc(100vw - 40px)); }
}
.panel {
  padding: 16px 18px;
  border: 1px solid #d8cbbd;
  border-radius: 14px;
  background: #fffdf5;
  box-shadow: 0 18px 50px rgba(32, 22, 28, 0.28);
}
.title { margin: 0 0 6px; font-size: 15px; font-weight: 700; line-height: 1.3; }
.status { margin: 0; color: #b4232d; font-size: 13px; font-weight: 600; line-height: 1.5; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
button {
  min-height: 38px;
  border: 1px solid #d8cbbd;
  border-radius: 9px;
  padding: 7px 12px;
  background: transparent;
  color: #6b5963;
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
}
button:hover { background: rgba(48, 35, 45, 0.06); color: #30232d; }
button:focus-visible { outline: 3px solid #a92261; outline-offset: 2px; }
@media (prefers-color-scheme: dark) {
  :host { color: #f7efe8; }
  .panel { background: #1b1519; border-color: #43363e; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.62); }
  .status { color: #ff7b81; }
  button { border-color: #43363e; color: #c4b2bc; }
  button:hover { background: rgba(255, 255, 255, 0.08); color: #f7efe8; }
}
`;

export interface EmbedUploadUi {
  destroy(): void;
}

export function mountEmbedUploadUi(
  controller: EmbedUploadController & Pick<HighliteController, 'setLauncherFeedback'>,
  options: EmbedUploadFlowOptions & { doc?: Document },
): EmbedUploadUi {
  const doc = options.doc ?? document;
  const flow = createEmbedUploadFlow(controller, options);
  const host = doc.createElement('div');
  host.setAttribute(EMBED_UPLOAD_UI_ATTRIBUTE, '');
  host.hidden = true;
  const shadow = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = UPLOAD_STYLES;
  shadow.append(style);

  const panel = doc.createElement('div');
  panel.className = 'panel';
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-live', 'polite');
  const title = doc.createElement('h2');
  title.className = 'title';
  title.textContent = EMBED_UPLOAD_STATUS_COPY.title;
  const status = doc.createElement('p');
  status.className = 'status';
  const actions = doc.createElement('div');
  actions.className = 'actions';
  const retryButton = doc.createElement('button');
  retryButton.type = 'button';
  retryButton.textContent = EMBED_UPLOAD_STATUS_COPY.retry;
  retryButton.hidden = true;
  const dismissButton = doc.createElement('button');
  dismissButton.type = 'button';
  dismissButton.textContent = EMBED_UPLOAD_STATUS_COPY.dismiss;
  actions.append(retryButton, dismissButton);
  panel.append(title, status, actions);
  shadow.append(panel);
  (doc.body ?? doc.documentElement).append(host);

  const render = (current: EmbedUploadState): void => {
    if (current.phase === 'preparing' || current.phase === 'uploading') {
      controller.setLauncherFeedback({ kind: 'busy', message: current.message });
    } else if (current.phase === 'queued') {
      controller.setLauncherFeedback({ kind: 'success', message: current.message });
    } else {
      controller.setLauncherFeedback(null);
    }
    // Budget and truncation advice stays visible without turning a successful
    // upload into a failure panel.
    host.hidden = current.phase !== 'failed' && current.notice === null;
    if (host.hidden) return;
    status.textContent = current.message;
    retryButton.hidden = !current.canRetry;
    dismissButton.hidden = !current.canDismiss;
  };

  const onRetry = (): void => flow.retry();
  const onDismiss = (): void => {
    void flow.dismiss();
  };
  retryButton.addEventListener('click', onRetry);
  dismissButton.addEventListener('click', onDismiss);
  const unsubscribe = flow.subscribe(render);
  render(flow.getState());

  return {
    destroy() {
      retryButton.removeEventListener('click', onRetry);
      dismissButton.removeEventListener('click', onDismiss);
      unsubscribe();
      flow.destroy();
      controller.setLauncherFeedback(null);
      host.remove();
    },
  };
}
