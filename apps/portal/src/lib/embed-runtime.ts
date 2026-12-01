import type { HighliteController, HighliteOptions, Processor, RelayOptions } from '@highlite/sdk';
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
export const EMBED_CONFIG_MAX_ATTEMPTS = 3;

/** Backoff between transient config attempts; length is `MAX_ATTEMPTS - 1`. */
const EMBED_CONFIG_RETRY_DELAYS_MS = [250, 750] as const;

export interface EmbedScriptLike {
  src?: string;
  dataset?: Record<string, string | undefined>;
  getAttribute?: (name: string) => string | null;
}

export interface EmbedBootstrapDependencies {
  fetchConfig: (portalOrigin: string, publicKey: string) => Promise<EmbedConfig | null>;
  createCapture: (options: HighliteOptions) => HighliteController;
  /** Optional on-device compiler processor for the v2 runtime. */
  processor?: Processor;
  /** Validated direct-relay settings. `autoUpload` is always forced off. */
  relay?: RelayOptions;
  warn?: (message: string) => void;
  /** Test seam for retry backoff; defaults to `setTimeout`. */
  wait?: (delayMs: number) => Promise<void>;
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
 * A retryable configuration failure: the network rejected, the request timed
 * out, or the portal answered 503. Permanent failures (unknown key, mismatched
 * origin, 4xx, malformed body) resolve to `null` instead.
 */
class EmbedConfigTransientError extends Error {
  constructor() {
    super('Embed configuration is temporarily unavailable.');
    this.name = 'EmbedConfigTransientError';
  }
}

/**
 * Fetch public metadata without credentials. Browser CORS sends the embedding
 * site's real Origin; the route compares it exactly with the configured origin.
 *
 * Throws `EmbedConfigTransientError` for transient failures so the caller can
 * retry a bounded number of times. Everything a retry cannot fix returns `null`.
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
  const url = buildEmbedConfigUrl(portalOrigin, publicKey);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      ...(signal ? { signal } : {}),
    });
  } catch {
    throw new EmbedConfigTransientError();
  }

  if (response.status === 503) throw new EmbedConfigTransientError();
  if (!response.ok) return null;

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new EmbedConfigTransientError();
  }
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
 * Privacy-safe defaults for the portal embed: floating, user-initiated capture,
 * a permission prompt for the approved display surface, continuous source video
 * for the required raw upload, no form values, and no microphone unless the site
 * explicitly opts in with `data-highlite-microphone="true"`.
 */
export function createEmbedCaptureOptions(options: { microphone?: boolean } = {}): HighliteOptions {
  return {
    ui: 'floating',
    capture: {
      microphone: options.microphone === true,
      frames: 'prompt',
      video: true,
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
 * Bind the embed's optional completion callback.
 *
 * Site metadata from the old public config is deliberately no longer applied
 * as session labels. Host labels come only from `window.highlite.addVar(...)`
 * and are snapshotted by the upload flow at a deliberate stop. The SDK's
 * static `metadata(scope, values)` API is unchanged for standalone callers.
 */
export function bindEmbedSession(
  controller: HighliteController,
  options: EmbedSessionOptions = {},
): () => void {
  const onProcessingComplete = (): void => {
    options.onComplete?.(controller);
  };

  if (options.onComplete) controller.on('processing-complete', onProcessingComplete);

  return () => {
    if (options.onComplete) controller.off('processing-complete', onProcessingComplete);
  };
}

type EmbedConfigLoad =
  | { status: 'ok'; config: EmbedConfig }
  | { status: 'missing' }
  | { status: 'failed' };

function waitForEmbedRetry(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/**
 * Load public config, retrying only transient failures. The retry budget is
 * consumed by network rejections, timeouts, and HTTP 503; a bad key, origin,
 * 4xx, or malformed body stops immediately because repeating it cannot help.
 */
async function loadEmbedConfig(
  deps: EmbedBootstrapDependencies,
  portalOrigin: string,
  publicKey: string,
): Promise<EmbedConfigLoad> {
  const wait = deps.wait ?? waitForEmbedRetry;

  for (let attempt = 1; attempt <= EMBED_CONFIG_MAX_ATTEMPTS; attempt += 1) {
    try {
      const config = await deps.fetchConfig(portalOrigin, publicKey);
      return config ? { status: 'ok', config } : { status: 'missing' };
    } catch (error) {
      if (!(error instanceof EmbedConfigTransientError)) return { status: 'failed' };
      if (attempt >= EMBED_CONFIG_MAX_ATTEMPTS) return { status: 'failed' };
      await wait(EMBED_CONFIG_RETRY_DELAYS_MS[attempt - 1] ?? 0);
    }
  }

  return { status: 'failed' };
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

  const loaded = await loadEmbedConfig(deps, portalOrigin, publicKey);
  if (loaded.status !== 'ok') {
    deps.warn?.(
      loaded.status === 'missing'
        ? 'Embed configuration is unavailable for this site.'
        : 'Embed configuration could not be loaded.',
    );
    return null;
  }

  // Keep rejecting a malformed public-config payload, but do not turn those
  // legacy site labels into session labels. Host labels are separate.
  const metadata = sanitizeEmbedMetadata(loaded.config.metadata);
  if (!metadata) {
    deps.warn?.('Embed configuration metadata is invalid.');
    return null;
  }

  const options = createEmbedCaptureOptions({
    microphone: readEmbedMicrophoneOptIn(script),
  });
  // A configured relay is always manual: upload only after the reviewer
  // explicitly sends the capture. No portal path may upload implicitly.
  const relay = deps.relay ? { ...deps.relay, autoUpload: false } : undefined;
  const controller = deps.createCapture({
    ...options,
    ...(deps.processor ? { processor: deps.processor } : {}),
    ...(relay ? { relay } : {}),
  });
  bindEmbedSession(controller);
  return controller;
}

/**
 * Document-wide claim shared by the embed bundles through `globalThis`.
 * A start that wins the claim holds it for the lifetime of the page; a start
 * that produces no controller releases it so a reinserted valid script can
 * recover without ever creating a second capture.
 */
export interface EmbedRuntimeScope {
  __highliteEmbedRuntimeClaim__?: boolean;
}

export interface EmbedRuntimeStartOptions {
  script: EmbedScriptLike;
  deps: EmbedBootstrapDependencies;
  /** Invoked once for the winning start; errors are contained here. */
  onController?: (controller: HighliteController) => void;
  /** Defaults to `globalThis`; inject a fresh object in tests. */
  scope?: EmbedRuntimeScope;
}

function defaultEmbedRuntimeScope(): EmbedRuntimeScope {
  return globalThis as unknown as EmbedRuntimeScope;
}

function releaseEmbedClaim(scope: EmbedRuntimeScope): void {
  delete scope.__highliteEmbedRuntimeClaim__;
}

/**
 * Start at most one embed runtime per document. Duplicate starts return `null`
 * before fetching or creating a capture, and this never rejects: startup
 * failures are warned and release the claim when no controller was created.
 */
export async function startEmbedRuntime(
  options: EmbedRuntimeStartOptions,
): Promise<HighliteController | null> {
  const scope = options.scope ?? defaultEmbedRuntimeScope();
  if (scope.__highliteEmbedRuntimeClaim__) return null;
  scope.__highliteEmbedRuntimeClaim__ = true;

  let controller: HighliteController | null = null;
  try {
    controller = await bootstrapEmbed(options.script, options.deps);
    if (!controller) {
      releaseEmbedClaim(scope);
      return null;
    }

    try {
      options.onController?.(controller);
    } catch {
      options.deps.warn?.('Embed interface could not be initialized.');
    }
    return controller;
  } catch {
    if (!controller) releaseEmbedClaim(scope);
    options.deps.warn?.('Embed runtime could not start.');
    return controller;
  }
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
