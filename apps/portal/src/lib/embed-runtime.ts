import type { HighliteController, HighliteOptions } from '@highlite/sdk';
import {
  buildEmbedConfigUrl,
  isSupportedPortalOrigin,
  isValidEmbedPublicKey,
  normalizeHttpOrigin,
  parseEmbedConfigResponse,
  sanitizeEmbedMetadata,
  type EmbedConfig,
} from './embed';

export const EMBED_MICROPHONE_ATTRIBUTE = 'data-highlite-microphone';
export const EMBED_CONFIG_TIMEOUT_MS = 8_000;

const EMBED_CONTEXT_VALUE_LIMIT = 140;

export interface EmbedScriptLike {
  src?: string;
  dataset?: Record<string, string | undefined>;
  getAttribute?: (name: string) => string | null;
}

export interface EmbedBootstrapDependencies {
  fetchConfig: (portalOrigin: string, publicKey: string) => Promise<EmbedConfig | null>;
  createCapture: (options: HighliteOptions) => HighliteController;
  warn?: (message: string) => void;
}

export interface EmbedSessionOptions {
  onComplete?: (controller: HighliteController) => void;
}

function readScriptAttribute(script: EmbedScriptLike, name: string): string | null {
  const attribute = script.getAttribute?.(name) ?? null;
  if (attribute !== null) return attribute;
  if (name === 'data-highlite-key') return script.dataset?.highliteKey ?? null;
  if (name === EMBED_MICROPHONE_ATTRIBUTE) return script.dataset?.highliteMicrophone ?? null;
  return null;
}

export function readEmbedScriptKey(script: EmbedScriptLike): string | null {
  const key = (readScriptAttribute(script, 'data-highlite-key') ?? '').trim();
  return isValidEmbedPublicKey(key) ? key : null;
}

export function readEmbedMicrophoneOptIn(script: EmbedScriptLike): boolean {
  return (
    (readScriptAttribute(script, EMBED_MICROPHONE_ATTRIBUTE) ?? '').trim().toLowerCase() === 'true'
  );
}

/** Derive the portal origin from the script that loaded the runtime. */
export function readEmbedPortalOrigin(script: EmbedScriptLike): string | null {
  const src = script.src?.trim();
  if (!src) return null;

  try {
    const base = typeof location === 'undefined' || !location.href ? undefined : location.href;
    return normalizeHttpOrigin(new URL(src, base).origin);
  } catch {
    return null;
  }
}

/**
 * Fetch public metadata without credentials. Browser CORS sends the embedding
 * site's real Origin; the route compares it exactly with the configured origin.
 */
export async function fetchEmbedConfig(
  portalOrigin: string,
  publicKey: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<EmbedConfig | null> {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch is unavailable in this browser.');
  }

  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(EMBED_CONFIG_TIMEOUT_MS)
      : undefined;

  const response = await fetchImpl(buildEmbedConfigUrl(portalOrigin, publicKey), {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) return null;

  const text = await response.text();
  if (!text) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return null;
  }

  return parseEmbedConfigResponse(payload);
}

/**
 * Privacy-safe defaults for a public embed: floating, user-initiated capture,
 * a permission prompt for frames, no form values, no relay/upload, and no
 * microphone unless the site explicitly opts in with
 * `data-highlite-microphone="true"`.
 */
export function createEmbedCaptureOptions(options: { microphone?: boolean } = {}): HighliteOptions {
  return {
    ui: 'floating',
    capture: {
      microphone: options.microphone === true,
      frames: 'prompt',
      interactions: true,
      formValues: false,
    },
    privacy: {
      redactSelectors: ['[data-private]', '[data-highlite-private]', 'input[type="password"]'],
      includeQueryString: false,
    },
  };
}

/**
 * Record metadata inside the session timeline. The installed SDK accepts only
 * scalar context values, collapses `\s+` to one space, and truncates each value
 * at 160 characters. The object form is attempted first (matching the shared
 * contract). If that overload is unavailable, each entry is emitted as bounded
 * `embed` context events whose value is a reversible UTF-16 escape:
 *
 *   key=<encoded-part>
 *
 * Printable ASCII except `%` is kept; every other UTF-16 code unit becomes
 * `%XXXX`. Chunks for one key are ordered and concatenate back to the encoded
 * value, so `=` and multiple entries remain unambiguous. Consumers group events
 * by the key before the first `=` and use `decodeEmbedContextValue`.
 */
export function recordEmbedMetadata(
  controller: Pick<HighliteController, 'context'>,
  metadata: Record<string, string>,
): void {
  const writer = controller as unknown as {
    context(scope: string, value: string | Record<string, string>): void;
  };

  try {
    writer.context('embed', metadata);
    return;
  } catch {
    // Fall through to the scalar-compatible representation.
  }

  for (const [key, value] of Object.entries(metadata)) {
    const encoded = encodeEmbedContextValue(value);
    const chunkSize = Math.max(1, EMBED_CONTEXT_VALUE_LIMIT - key.length - 1);
    for (let offset = 0; offset < encoded.length || offset === 0; offset += chunkSize) {
      controller.context('embed', `${key}=${encoded.slice(offset, offset + chunkSize)}`);
    }
  }
}

/**
 * Reversible scalar encoding for metadata values. Safe printable ASCII is
 * preserved; whitespace, `%`, and non-ASCII/lone-surrogate code units become
 * `%XXXX` so the SDK cannot collapse or truncate meaningful content.
 */
export function encodeEmbedContextValue(value: string): string {
  let encoded = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0x21 && code <= 0x7e && code !== 0x25) {
      encoded += value[index];
    } else {
      encoded += `%${code.toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return encoded;
}

/** Decode the scalar representation written by `recordEmbedMetadata`. */
export function decodeEmbedContextValue(value: string): string {
  let decoded = '';
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '%' && index + 4 < value.length) {
      const hex = value.slice(index + 1, index + 5);
      if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
        decoded += String.fromCharCode(Number.parseInt(hex, 16));
        index += 4;
        continue;
      }
    }
    decoded += value[index];
  }
  return decoded;
}

/**
 * Bind metadata to every session start. This must run before the user clicks
 * the SDK's start button; `start()` recreates the timeline, then emits
 * `recording-started`, and does not clear context after that event.
 */
export function bindEmbedSession(
  controller: HighliteController,
  metadata: Record<string, string>,
  options: EmbedSessionOptions = {},
): () => void {
  const onRecordingStarted = (): void => {
    recordEmbedMetadata(controller, metadata);
  };
  const onProcessingComplete = (): void => {
    options.onComplete?.(controller);
  };

  controller.on('recording-started', onRecordingStarted);
  if (options.onComplete) controller.on('processing-complete', onProcessingComplete);

  return () => {
    controller.off('recording-started', onRecordingStarted);
    if (options.onComplete) controller.off('processing-complete', onProcessingComplete);
  };
}

/**
 * Bootstrap the public embed from a validated script tag. Returns `null` when
 * the key, origin, or metadata is missing so nothing can capture without a
 * known project configuration.
 */
export async function bootstrapEmbed(
  script: EmbedScriptLike,
  deps: EmbedBootstrapDependencies,
): Promise<HighliteController | null> {
  const publicKey = readEmbedScriptKey(script);
  const portalOrigin = readEmbedPortalOrigin(script);

  if (!publicKey || !portalOrigin) {
    deps.warn?.('Embed script is missing a valid data-highlite-key or source URL.');
    return null;
  }

  if (!isSupportedPortalOrigin(portalOrigin)) {
    deps.warn?.(
      'Embed script source must use HTTPS or a loopback development origin; an HTTP network address cannot be embedded on an HTTPS site.',
    );
    return null;
  }

  let config: EmbedConfig | null;
  try {
    config = await deps.fetchConfig(portalOrigin, publicKey);
  } catch {
    deps.warn?.('Embed configuration could not be loaded.');
    return null;
  }

  if (!config) {
    deps.warn?.('Embed configuration is unavailable for this site.');
    return null;
  }

  const metadata = sanitizeEmbedMetadata(config.metadata);
  if (!metadata) {
    deps.warn?.('Embed configuration metadata is invalid.');
    return null;
  }

  const controller = deps.createCapture(
    createEmbedCaptureOptions({ microphone: readEmbedMicrophoneOptIn(script) }),
  );
  bindEmbedSession(controller, metadata);
  return controller;
}

/** The deferred script that is currently executing, with a conservative fallback. */
export function currentEmbedScript(doc: Document = document): HTMLScriptElement | null {
  const current = doc.currentScript;
  if (current && current.tagName.toLowerCase() === 'script') {
    return current as HTMLScriptElement;
  }
  return doc.querySelector<HTMLScriptElement>('script[data-highlite-key]');
}

export function warnEmbed(message: string): void {
  if (typeof console !== 'undefined') {
    // oxlint-disable-next-line no-console -- one concise warning is the only signal available in the host page.
    console.warn(`[highlite] ${message}`);
  }
}

export interface EmbedDownloadUi {
  show(): void;
  destroy(): void;
}

/**
 * The SDK intentionally does not ship a ZIP button in its floating toolbar.
 * Mount a small, isolated download control that appears once a bundle is ready
 * and calls the SDK's own `export()` (which includes `embed` context).
 */
export function mountEmbedDownloadUi(
  controller: Pick<HighliteController, 'export' | 'on' | 'off'>,
  doc: Document = document,
): EmbedDownloadUi {
  const host = doc.createElement('div');
  host.setAttribute('data-highlite-embed-download', '');
  host.style.position = 'fixed';
  host.style.left = '20px';
  host.style.bottom = '20px';
  host.style.zIndex = '2147483001';
  host.style.pointerEvents = 'none';
  host.hidden = true;

  const shadow = host.attachShadow({ mode: 'open' });
  const panel = doc.createElement('div');
  panel.style.display = 'grid';
  panel.style.gap = '6px';
  panel.style.justifyItems = 'start';
  panel.style.pointerEvents = 'none';
  panel.style.fontFamily =
    'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.style.maxWidth = '280px';
  status.style.borderRadius = '8px';
  status.style.background = 'rgba(48, 35, 45, 0.94)';
  status.style.color = '#fffdf5';
  status.style.padding = '8px 10px';
  status.style.fontSize = '12px';
  status.style.lineHeight = '1.4';
  status.style.boxShadow = '0 8px 24px rgba(20, 10, 16, 0.25)';
  status.style.pointerEvents = 'auto';
  status.hidden = true;

  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Download capture';
  button.setAttribute('aria-label', 'Download Highlite capture as a ZIP file');
  button.style.border = '0';
  button.style.borderRadius = '8px';
  button.style.background = '#a92261';
  button.style.color = '#fffdf5';
  button.style.padding = '10px 14px';
  button.style.fontSize = '13px';
  button.style.fontWeight = '650';
  button.style.cursor = 'pointer';
  button.style.boxShadow = '0 8px 24px rgba(20, 10, 16, 0.3)';
  button.style.pointerEvents = 'auto';

  // The SDK's `export()` triggers a download from an async callback, which some
  // browsers block because the original click's user activation has expired.
  // Preparing the Blob and exposing a real link keeps the save action a direct
  // user gesture and avoids claiming a download that may never happen.
  const saveLink = doc.createElement('a');
  saveLink.textContent = 'Save ZIP';
  saveLink.download = 'highlite-session.zip';
  saveLink.hidden = true;
  saveLink.style.display = 'none';
  saveLink.style.borderRadius = '8px';
  saveLink.style.background = '#a92261';
  saveLink.style.color = '#fffdf5';
  saveLink.style.padding = '10px 14px';
  saveLink.style.fontSize = '13px';
  saveLink.style.fontWeight = '650';
  saveLink.style.textDecoration = 'none';
  saveLink.style.boxShadow = '0 8px 24px rgba(20, 10, 16, 0.3)';
  saveLink.style.pointerEvents = 'auto';

  let downloadUrl: string | null = null;

  const clearSaveLink = (): void => {
    if (downloadUrl !== null) {
      URL.revokeObjectURL(downloadUrl);
      downloadUrl = null;
    }
    saveLink.removeAttribute('href');
    saveLink.hidden = true;
    saveLink.style.display = 'none';
  };

  const setStatus = (text: string): void => {
    status.textContent = text;
    status.hidden = !text;
  };

  const onClick = (): void => {
    if (button.disabled) return;
    clearSaveLink();
    button.disabled = true;
    button.textContent = 'Preparing download…';
    setStatus('Building the ZIP on this device. Nothing is uploaded.');

    void controller
      .export({ download: false })
      .then((blob) => {
        downloadUrl = URL.createObjectURL(blob);
        saveLink.href = downloadUrl;
        saveLink.hidden = false;
        saveLink.style.display = 'inline-block';
        button.textContent = 'Prepare again';
        setStatus('ZIP ready. Save it to keep the capture on this device.');
      })
      .catch(() => {
        button.textContent = 'Try again';
        setStatus('The ZIP could not be prepared. Try again.');
      })
      .finally(() => {
        button.disabled = false;
      });
  };

  const onComplete = (): void => {
    host.hidden = false;
    clearSaveLink();
    button.disabled = false;
    button.textContent = 'Download capture';
    setStatus('Capture ready. Download the ZIP to keep it.');
  };

  const onRecordingStarted = (): void => {
    // Do not offer a previous session's ZIP while a new capture is running.
    host.hidden = true;
    clearSaveLink();
    button.disabled = false;
    button.textContent = 'Download capture';
    setStatus('');
  };

  button.addEventListener('click', onClick);
  controller.on('recording-started', onRecordingStarted);
  controller.on('processing-complete', onComplete);
  panel.append(status, button, saveLink);
  shadow.append(panel);
  (doc.body ?? doc.documentElement).append(host);

  return {
    show: onComplete,
    destroy: () => {
      clearSaveLink();
      button.removeEventListener('click', onClick);
      controller.off('recording-started', onRecordingStarted);
      controller.off('processing-complete', onComplete);
      host.remove();
    },
  };
}
