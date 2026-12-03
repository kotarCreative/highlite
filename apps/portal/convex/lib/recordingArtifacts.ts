import type { RecordingArtifactConfig } from './recordingArtifactConfig';
import { parseRecordingArtifact, type RecordingArtifact } from './recordingContract';

/**
 * Server-only processor reader. It uses exactly one configured read token,
 * never forwards browser cookies or headers, never follows a redirect, bounds
 * every JSON read before parsing, and streams PNG bodies without buffering.
 *
 * This module lives under `convex/lib` so the portal Worker and the Convex
 * workflow runner share one transport and one response policy; neither
 * reimplements the read.
 */

export type RecordingFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type RecordingFailureKind = 'not_found' | 'unavailable';

export type RecordingResult<T> = { ok: true; value: T } | { ok: false; kind: RecordingFailureKind };

export interface RecordingBinary {
  body: ReadableStream<Uint8Array>;
}

export const RECORDING_JSON_TIMEOUT_MS = 10_000;
export const RECORDING_BINARY_TIMEOUT_MS = 60_000;
export const RECORDING_DETAIL_MAX_BYTES = 512 * 1_024;

function artifactUrl(config: RecordingArtifactConfig, path: string): string {
  return new URL(path, config.origin).href;
}

function requestInit(
  config: RecordingArtifactConfig,
  accept: string,
  signal: AbortSignal,
): RequestInit {
  return {
    method: 'GET',
    headers: {
      // The only credential that ever crosses this boundary.
      Authorization: `Bearer ${config.readToken}`,
      Accept: accept,
      'Cache-Control': 'no-store',
    },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'manual',
    referrerPolicy: 'no-referrer',
    signal,
  };
}

function classifyStatus(response: Response): 'ok' | 'missing' | 'unavailable' {
  if (response.redirected || response.type === 'opaqueredirect') return 'unavailable';
  if (response.status >= 300 && response.status < 400) return 'unavailable';
  if (response.status === 200) return 'ok';
  if (response.status === 404 || response.status === 410) return 'missing';
  return 'unavailable';
}

function isJsonResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type');
  if (!contentType) return false;
  return contentType.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The response is already being discarded; there is nothing to surface.
  }
}

/**
 * Read at most `maxBytes` without trusting `Content-Length`. A larger body is
 * cancelled before JSON parsing so a hostile or misconfigured processor cannot
 * exhaust Worker memory.
 */
async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await discard(response);
    throw new Error('Response is too large.');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Response has no body.');

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Response is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return JSON.parse(text) as unknown;
}

/**
 * Keep the request abort timer alive until the streamed body closes or the
 * consumer cancels. Without this the timeout would only cover response headers.
 */
function streamWithCleanup(
  body: ReadableStream<Uint8Array>,
  cleanup: () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let cleaned = false;
  const finish = () => {
    if (cleaned) return;
    cleaned = true;
    cleanup();
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      try {
        await reader.cancel(reason);
      } catch {
        // Cancellation is best effort.
      }
    },
  });
}

async function requestJson(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  url: string,
  timeoutMs: number,
): Promise<RecordingResult<unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(
      url,
      requestInit(config, 'application/json', controller.signal),
    );
    const classified = classifyStatus(response);
    if (classified === 'missing') {
      await discard(response);
      return { ok: false, kind: 'not_found' };
    }
    if (classified !== 'ok' || !isJsonResponse(response)) {
      await discard(response);
      return { ok: false, kind: 'unavailable' };
    }

    return {
      ok: true,
      value: await readBoundedJson(response, RECORDING_DETAIL_MAX_BYTES),
    };
  } catch {
    return { ok: false, kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

async function requestFrame(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  url: string,
  timeoutMs: number,
): Promise<RecordingResult<RecordingBinary>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let handedOff = false;

  try {
    const response = await fetchImpl(url, requestInit(config, 'image/png', controller.signal));
    const classified = classifyStatus(response);
    if (classified === 'missing') {
      await discard(response);
      return { ok: false, kind: 'not_found' };
    }
    if (classified !== 'ok') {
      await discard(response);
      return { ok: false, kind: 'unavailable' };
    }

    // Fixed type or reject: never trust a processor content type we did not pin.
    const contentType = response.headers
      .get('content-type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== 'image/png' || !response.body) {
      await discard(response);
      return { ok: false, kind: 'unavailable' };
    }

    handedOff = true;
    return {
      ok: true,
      value: { body: streamWithCleanup(response.body, () => clearTimeout(timer)) },
    };
  } catch {
    return { ok: false, kind: 'unavailable' };
  } finally {
    if (!handedOff) clearTimeout(timer);
  }
}

export async function readRecordingArtifact(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  sessionId: string,
  timeoutMs = RECORDING_JSON_TIMEOUT_MS,
): Promise<RecordingResult<RecordingArtifact>> {
  const result = await requestJson(
    config,
    fetchImpl,
    artifactUrl(config, `/recordings/${encodeURIComponent(sessionId)}`),
    timeoutMs,
  );
  if (!result.ok) return result;

  const artifact = parseRecordingArtifact(result.value);
  return artifact ? { ok: true, value: artifact } : { ok: false, kind: 'unavailable' };
}

export async function readRecordingFrame(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  sessionId: string,
  index: number,
  timeoutMs = RECORDING_BINARY_TIMEOUT_MS,
): Promise<RecordingResult<RecordingBinary>> {
  return await requestFrame(
    config,
    fetchImpl,
    artifactUrl(config, `/recordings/${encodeURIComponent(sessionId)}/frames/${index}`),
    timeoutMs,
  );
}
