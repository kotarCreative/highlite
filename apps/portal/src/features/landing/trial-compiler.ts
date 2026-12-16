/**
 * The signed-out landing page's ephemeral trial compiler contract.
 *
 * This is the standalone SDK path, not the workspace embed: a short local
 * capture is sent directly to one operator-configured compiler URL. Nothing
 * here knows about Convex, upload capabilities, relays, or workspaces.
 */

/** The trial compiler accepts at most this many source ZIP bytes. */
export const TRIAL_INPUT_MAX_BYTES = 50 * 1024 * 1024;
/** Bound how much of a compiler response we are willing to buffer or render. */
export const TRIAL_RESPONSE_MAX_BYTES = 24 * 1024 * 1024;
export const TRIAL_MAX_FRAMES = 24;
/** A single PNG data URL may not exceed this many characters. */
export const TRIAL_MAX_FRAME_CHARS = 3 * 1024 * 1024;
/** Bound all rendered frame data together, not just each frame. */
export const TRIAL_MAX_TOTAL_FRAME_CHARS = 18 * 1024 * 1024;
export const TRIAL_MAX_CAPTION_CHARS = 500;
export const TRIAL_MAX_TRANSCRIPT_CHARS = 40_000;

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

export type TrialEndpointConfig =
  | { kind: 'ok'; endpoint: string }
  | { kind: 'missing' }
  | { kind: 'invalid'; message: string };

export interface TrialFrame {
  /** A validated PNG data URL. The page never renders any other media type. */
  image: string;
  caption: string;
}

export interface TrialReview {
  frames: TrialFrame[];
  transcript: string;
}

export class TrialCompilerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrialCompilerError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Accept one exact compiler URL: HTTPS anywhere, or plain HTTP only for a
 * loopback development server. Credentials, queries, and fragments are never
 * part of this public endpoint and are rejected instead of being normalized
 * away.
 */
export function readTrialEndpoint(value: unknown): TrialEndpointConfig {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length === 0) return { kind: 'missing' };

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'invalid', message: 'The trial compiler URL is not a valid URL.' };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { kind: 'invalid', message: 'The trial compiler URL must use HTTPS.' };
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    return {
      kind: 'invalid',
      message: 'Plain HTTP is allowed only for a loopback trial compiler during development.',
    };
  }
  if (url.username || url.password) {
    return { kind: 'invalid', message: 'The trial compiler URL must not contain credentials.' };
  }
  if (url.search || url.hash) {
    return {
      kind: 'invalid',
      message: 'The trial compiler URL must not contain a query string or fragment.',
    };
  }

  return { kind: 'ok', endpoint: url.href };
}

function isPngDataUrl(value: string): boolean {
  if (!value.startsWith(PNG_DATA_URL_PREFIX)) return false;
  if (value.length > TRIAL_MAX_FRAME_CHARS) return false;

  const base64 = value.slice(PNG_DATA_URL_PREFIX.length);
  if (base64.length === 0 || base64.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return false;

  // A short prefix check keeps non-PNG bytes from being presented as an image
  // even if their base64 wrapper is well formed. The full payload stays lazy in
  // the browser's image decoder.
  try {
    const header = atob(base64.slice(0, 16));
    return (
      header.charCodeAt(0) === 0x89 &&
      header.slice(1, 4) === 'PNG' &&
      header.charCodeAt(4) === 0x0d &&
      header.charCodeAt(5) === 0x0a &&
      header.charCodeAt(6) === 0x1a &&
      header.charCodeAt(7) === 0x0a
    );
  } catch {
    return false;
  }
}

function boundedCaption(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > TRIAL_MAX_CAPTION_CHARS
    ? `${text.slice(0, TRIAL_MAX_CAPTION_CHARS - 1)}…`
    : text;
}

function boundedTranscript(value: string): string {
  if (value.length <= TRIAL_MAX_TRANSCRIPT_CHARS) return value;
  return `${value.slice(0, TRIAL_MAX_TRANSCRIPT_CHARS - 1)}…`;
}

/**
 * Validate the compiler's JSON in one place. Callers receive only bounded,
 * plain text and PNG data URLs; extra fields never reach the page.
 */
export function parseTrialResponse(payload: unknown): TrialReview {
  if (
    !isRecord(payload) ||
    !Array.isArray(payload.frames) ||
    typeof payload.transcript !== 'string'
  )
    throw new TrialCompilerError('The trial compiler returned an unexpected response.');

  const frames: TrialFrame[] = [];
  let totalFrameChars = 0;
  for (const entry of payload.frames.slice(0, TRIAL_MAX_FRAMES)) {
    if (
      !isRecord(entry) ||
      typeof entry.image !== 'string' ||
      typeof entry.caption !== 'string' ||
      !isPngDataUrl(entry.image)
    )
      throw new TrialCompilerError('The trial compiler returned an invalid frame.');

    totalFrameChars += entry.image.length;
    if (totalFrameChars > TRIAL_MAX_TOTAL_FRAME_CHARS)
      throw new TrialCompilerError('The trial compiler returned too much frame data.');

    frames.push({ image: entry.image, caption: boundedCaption(entry.caption) });
  }

  return { frames, transcript: boundedTranscript(payload.transcript) };
}

async function readResponseText(response: Response): Promise<string> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > TRIAL_RESPONSE_MAX_BYTES)
      throw new TrialCompilerError('The trial compiler returned too much data.');
    return text;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > TRIAL_RESPONSE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new TrialCompilerError('The trial compiler returned too much data.');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The reader may already be closed after cancel.
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Send exactly one raw-source ZIP to the trial compiler and validate its
 * bounded result. There is no retry, fallback, credential, or workspace
 * routing in this path.
 */
export async function processTrialArchive(
  endpoint: string,
  archive: Blob,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<TrialReview> {
  if (archive.size > TRIAL_INPUT_MAX_BYTES)
    throw new TrialCompilerError(
      `This recording is larger than the ${TRIAL_INPUT_MAX_BYTES / (1024 * 1024)} MiB trial limit.`,
    );

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function')
    throw new TrialCompilerError('This browser cannot send the trial recording.');

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', Accept: 'application/json' },
      body: archive,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new TrialCompilerError('The trial compiler could not be reached.');
  }

  if (!response.ok) {
    throw new TrialCompilerError(
      `The trial compiler could not process this recording (HTTP ${response.status}).`,
    );
  }

  const text = await readResponseText(response);
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : undefined;
  } catch {
    throw new TrialCompilerError('The trial compiler returned an unexpected response.');
  }
  return parseTrialResponse(payload);
}
