import type { HighliteBundle, HighliteController, HighliteEventHandler } from '@highlite/sdk';
import type { EmbedCompileStatusSource } from './embed-compile-status';

const COMPILED_FILE_NAME = 'highlite-session-compiled.zip';
const RAW_FILE_NAME = 'highlite-session-raw.zip';

export const EMBED_REVIEW_COPY = {
  compiled: {
    badge: 'Compiled on this device',
    description: 'Check the screenshots that will be included in the compiled ZIP.',
    notice: '',
    save: 'Save compiled ZIP',
  },
  raw: {
    badge: 'Raw capture — not compiled',
    description: 'Check the screenshots that will be included in the raw ZIP.',
    notice:
      'The compiler did not finish, so this ZIP is the raw capture. It is not a compiled bundle.',
    save: 'Save raw ZIP',
  },
} as const;

export const EMBED_REVIEW_ZERO_FRAMES =
  'No screenshots are included in this ZIP. The rest of the capture is still in the ZIP.';

export type EmbedReviewVariant = keyof typeof EMBED_REVIEW_COPY;
export type EmbedReviewPrepareState = 'preparing' | 'ready' | 'failed';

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
}

export type EmbedReviewController = Pick<HighliteController, 'export' | 'discard' | 'on' | 'off'>;

export interface EmbedReviewSessionOptions {
  controller: EmbedReviewController;
  compileStatus: EmbedCompileStatusSource;
  /** Defaults to `URL.createObjectURL`; injectable so tests do not need a browser. */
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  /** Test seam for the local ZIP build; defaults to `controller.export({ download: false })`. */
  createArchive?: () => Promise<Blob>;
}

export interface EmbedReviewSession {
  getState(): EmbedReviewState;
  subscribe(listener: (state: EmbedReviewState) => void): () => void;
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

function closedState(): EmbedReviewState {
  return {
    visible: false,
    variant: 'raw',
    frames: [],
    prepare: 'preparing',
    downloadUrl: null,
    fileName: RAW_FILE_NAME,
  };
}

function isActiveCompile(phase: string): boolean {
  return phase === 'starting' || phase === 'compiling' || phase === 'rendering';
}

export function createEmbedReviewSession(options: EmbedReviewSessionOptions): EmbedReviewSession {
  const createObjectURL = options.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectURL = options.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const createArchive =
    options.createArchive ?? (() => options.controller.export({ download: false }));

  let state = closedState();
  let pendingBundle: HighliteBundle | null = null;
  let previewUrls: string[] = [];
  let downloadUrl: string | null = null;
  let prepareToken = 0;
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

  const close = (): void => {
    prepareToken += 1;
    pendingBundle = null;
    releaseUrls();
    const wasVisible = state.visible;
    state = closedState();
    if (wasVisible) emit();
  };

  const startPrepare = (): void => {
    prepareToken += 1;
    const token = prepareToken;
    if (downloadUrl !== null) {
      revoke(downloadUrl);
      downloadUrl = null;
    }
    state = { ...state, prepare: 'preparing', downloadUrl: null };
    emit();

    void createArchive()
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

  const open = (bundle: HighliteBundle, variant: EmbedReviewVariant): void => {
    pendingBundle = null;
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

    state = {
      visible: true,
      variant,
      frames,
      prepare: 'preparing',
      downloadUrl: null,
      fileName: variant === 'compiled' ? COMPILED_FILE_NAME : RAW_FILE_NAME,
    };
    emit();
    startPrepare();
  };

  const maybeOpen = (): void => {
    if (destroyed || state.visible || pendingBundle === null) return;
    const phase = options.compileStatus.get().phase;
    if (isActiveCompile(phase)) return;
    open(pendingBundle, phase === 'ready' ? 'compiled' : 'raw');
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
    retry() {
      if (destroyed || !state.visible || state.prepare !== 'failed') return;
      startPrepare();
    },
    async discard() {
      if (!state.visible) return;
      close();
      try {
        await options.controller.discard();
      } catch {
        // The local review is gone even if the SDK had already released it.
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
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
  border: 1px solid #c9b7bd;
  border-radius: 20px;
  background: #fffdf5;
  box-shadow: 0 24px 80px rgba(32, 22, 28, 0.4), 0 2px 0 rgba(48, 35, 45, 0.16);
  outline: none;
}
.header {
  padding: 20px 24px 16px;
  border-bottom: 1px solid #eadfda;
  background:
    radial-gradient(circle at 88% 0%, rgba(239, 255, 61, 0.5), transparent 42%),
    #fffdf5;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 3px 10px;
  border: 1px solid #c9b7bd;
  border-radius: 999px;
  background: #ffffff;
  color: #30232d;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.01em;
}
.badge.compiled { border-color: #a9d7bf; background: #e9f7ef; color: #087443; }
.badge.raw { border-color: #f0c98f; background: #fff5e5; color: #9a5700; }
.title {
  margin: 12px 0 0;
  font-size: clamp(21px, 2.4vw, 27px);
  line-height: 1.15;
  letter-spacing: -0.02em;
}
.title span {
  background: linear-gradient(transparent 58%, #efff3d 58%, #efff3d 92%, transparent 92%);
  padding: 0 2px;
}
.description {
  max-width: 68ch;
  margin: 8px 0 0;
  color: #75636c;
  font-size: 14px;
}
.notice {
  margin-top: 12px;
  padding: 9px 12px;
  border: 1px solid #f0c98f;
  border-radius: 10px;
  background: #fff5e5;
  color: #7b4704;
  font-size: 13px;
  font-weight: 600;
}
.body {
  min-height: 0;
  overflow: auto;
  padding: 18px 24px 20px;
  background: #ffffff;
}
.summary {
  margin: 0 0 12px;
  color: #75636c;
  font-size: 13px;
  font-weight: 600;
}
.frames {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 14px;
  margin: 0;
  padding: 0;
  list-style: none;
}
figure {
  margin: 0;
  padding: 8px;
  border: 1px solid #eadfda;
  border-radius: 14px;
  background: #fffbf0;
  box-shadow: 0 2px 0 rgba(48, 35, 45, 0.06);
}
img {
  display: block;
  width: 100%;
  max-height: min(54vh, 540px);
  border-radius: 8px;
  background: #f3eee8;
  object-fit: contain;
}
figcaption {
  padding: 8px 2px 1px;
  color: #75636c;
  font-size: 12px;
  font-weight: 650;
}
.empty {
  padding: 26px 20px;
  border: 1px dashed #c9b7bd;
  border-radius: 14px;
  background: #fffbf0;
  color: #75636c;
  text-align: center;
}
.footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 24px calc(14px + env(safe-area-inset-bottom));
  border-top: 1px solid #eadfda;
  background: #fffdf5;
}
.status {
  min-height: 20px;
  max-width: 44ch;
  margin: 0;
  color: #75636c;
  font-size: 12px;
}
.status[data-tone='error'] { color: #b4232d; font-weight: 600; }
.hint { color: #75636c; font-size: 11px; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-left: auto; }
button, .primary {
  min-height: 42px;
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
  border: 1px solid #c9b7bd;
  background: #ffffff;
  color: #30232d;
}
.secondary:hover { background: #fff0f6; }
.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #30232d;
  background: #efff3d;
  color: #30232d;
  text-decoration: none;
  box-shadow: 2px 2px 0 #30232d;
}
.primary:hover { background: #e0ef2a; }
.primary[aria-disabled='true'] {
  cursor: progress;
  opacity: 0.58;
  box-shadow: none;
}
@media (max-width: 560px) {
  .backdrop { padding: 0; }
  .panel { width: 100%; max-height: 100dvh; min-height: 100dvh; border: 0; border-radius: 0; }
  .header { padding: 16px 16px 14px; }
  .body { padding: 14px 16px 18px; }
  .footer { padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); }
  .actions { width: 100%; }
  .actions .primary, .actions .secondary, .actions button { flex: 1 1 100%; justify-content: center; }
  .hint { width: 100%; }
}
@media (prefers-color-scheme: dark) {
  :host { color: #f7efe8; }
  .panel { border-color: #5b4a54; background: #1b1519; box-shadow: 0 24px 80px rgba(0, 0, 0, 0.62); }
  .header { border-color: #40333b; background: radial-gradient(circle at 88% 0%, rgba(239, 255, 61, 0.15), transparent 42%), #1b1519; }
  .badge { border-color: #5b4a54; background: #241d22; color: #f7efe8; }
  .badge.compiled { border-color: #2c5c45; background: #173528; color: #5bd39a; }
  .badge.raw { border-color: #6b4c1f; background: #382a16; color: #ffc46b; }
  .description, .summary, figcaption, .status, .hint { color: #c4b2bc; }
  .notice { border-color: #6b4c1f; background: #382a16; color: #ffc46b; }
  .body { background: #241d22; }
  figure, .empty { border-color: #40333b; background: #2a2228; }
  img { background: #332b30; }
  .footer { border-color: #40333b; background: #1b1519; }
  .secondary { border-color: #5b4a54; background: #241d22; color: #f7efe8; }
  .secondary:hover { background: #3a2230; }
  .primary { border-color: #f7efe8; background: #efff3d; color: #30232d; box-shadow: 2px 2px 0 #f7efe8; }
  .status[data-tone='error'] { color: #ff7b81; }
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
  panel.setAttribute('aria-describedby', 'highlite-review-description highlite-review-notice');
  backdrop.append(panel);
  shadow.append(backdrop);

  const header = doc.createElement('header');
  header.className = 'header';
  panel.append(header);
  const badge = appendTextElement(doc, header, 'span', 'badge');
  const title = appendTextElement(doc, header, 'h2', 'title');
  title.id = 'highlite-review-title';
  appendTextElement(doc, title, 'span', '', 'Review your capture');
  const description = appendTextElement(doc, header, 'p', 'description');
  description.id = 'highlite-review-description';
  const notice = appendTextElement(doc, header, 'p', 'notice');
  notice.id = 'highlite-review-notice';
  notice.hidden = true;

  const body = doc.createElement('div');
  body.className = 'body';
  panel.append(body);
  const summary = appendTextElement(doc, body, 'p', 'summary');
  const framesList = appendTextElement(doc, body, 'ol', 'frames');
  framesList.setAttribute('aria-label', 'Screenshots included in the ZIP');
  const empty = appendTextElement(doc, body, 'p', 'empty');

  const footer = doc.createElement('footer');
  footer.className = 'footer';
  panel.append(footer);
  const status = appendTextElement(doc, footer, 'p', 'status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  appendTextElement(doc, footer, 'span', 'hint', 'Esc discards this capture');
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

  const session = createEmbedReviewSession({ ...options, controller });
  let wasVisible = false;
  let previousFocus: HTMLElement | null = null;
  let framesKey = '';
  let saved = false;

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

  const updateStatus = (current: EmbedReviewState): void => {
    if (current.prepare === 'preparing') {
      saved = false;
      status.textContent = 'Preparing the ZIP on this device…';
      status.removeAttribute('data-tone');
    } else if (current.prepare === 'failed') {
      saved = false;
      status.textContent = 'The ZIP could not be prepared. Try again, or discard this capture.';
      status.setAttribute('data-tone', 'error');
    } else if (current.downloadUrl) {
      status.textContent = saved
        ? 'ZIP saved to this device. Nothing was uploaded.'
        : `ZIP ready. ${EMBED_REVIEW_COPY[current.variant].save} to keep it. Nothing is uploaded.`;
      status.removeAttribute('data-tone');
    } else {
      status.textContent = 'The ZIP could not be prepared.';
      status.setAttribute('data-tone', 'error');
    }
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
  };

  const focusables = (): HTMLElement[] => {
    const candidates: HTMLElement[] = [discardButton];
    if (!retryButton.hidden) candidates.push(retryButton);
    if (!saveLink.hidden) candidates.push(saveLink);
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

  const onDiscardClick = (): void => {
    void session.discard();
  };
  const onRetryClick = (): void => {
    saved = false;
    session.retry();
  };
  const onSaveClick = (event: Event): void => {
    const current = session.getState();
    if (!current.downloadUrl) {
      event.preventDefault();
      return;
    }
    saved = true;
    updateStatus(current);
  };

  doc.addEventListener('keydown', onKeyDown, true);
  discardButton.addEventListener('click', onDiscardClick);
  retryButton.addEventListener('click', onRetryClick);
  saveLink.addEventListener('click', onSaveClick);

  const render = (current: EmbedReviewState): void => {
    const opening = current.visible && !wasVisible;
    const closing = !current.visible && wasVisible;
    if (opening) previousFocus = (doc.activeElement as HTMLElement | null) ?? null;
    host.hidden = !current.visible;
    if (!current.visible) {
      if (closing) restoreFocus();
      wasVisible = false;
      return;
    }

    const copy = EMBED_REVIEW_COPY[current.variant];
    badge.textContent = copy.badge;
    badge.className = `badge ${current.variant}`;
    description.textContent = copy.description;
    notice.textContent = copy.notice;
    notice.hidden = copy.notice.length === 0;
    summary.textContent =
      current.frames.length === 1
        ? '1 screenshot included.'
        : `${current.frames.length} screenshots included.`;
    summary.hidden = current.frames.length === 0;
    empty.textContent = EMBED_REVIEW_ZERO_FRAMES;
    empty.hidden = current.frames.length !== 0;
    renderFrames(current);

    saveLink.textContent = copy.save;
    saveLink.download = current.fileName;
    const ready = current.prepare === 'ready' && current.downloadUrl !== null;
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
    retryButton.hidden = current.prepare !== 'failed';
    updateStatus(current);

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

  return {
    destroy() {
      unsubscribe();
      pageWindow?.removeEventListener('pagehide', onPageHide);
      doc.removeEventListener('keydown', onKeyDown, true);
      discardButton.removeEventListener('click', onDiscardClick);
      retryButton.removeEventListener('click', onRetryClick);
      saveLink.removeEventListener('click', onSaveClick);
      session.destroy();
      host.remove();
    },
  };
}
