import {
  filterSessionList,
  parseSessionDetail,
  type SessionDetail,
  type SessionList,
} from '../session-contract';
import type { SessionViewerConfig } from './config';

/**
 * Server-only relay reader. It uses exactly one configured read token, never
 * forwards browser cookies or headers, never follows a redirect, bounds every
 * JSON read before parsing, and streams binary bodies without buffering.
 */

export type RelayFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type RelayFailureKind = 'not_found' | 'unavailable';

export type RelayResult<T> = { ok: true; value: T } | { ok: false; kind: RelayFailureKind };

export interface RelayBinary {
  body: ReadableStream<Uint8Array>;
}

export const RELAY_JSON_TIMEOUT_MS = 10_000;
export const RELAY_BINARY_TIMEOUT_MS = 60_000;
export const RELAY_LIST_MAX_BYTES = 8 * 1_024 * 1_024;
export const RELAY_DETAIL_MAX_BYTES = 512 * 1_024;

function relayUrl(config: SessionViewerConfig, suffix = ''): string {
  return `${config.endpoint.href}${suffix}`;
}

function requestInit(
  config: SessionViewerConfig,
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

function classifyStatus(
  response: Response,
  missingIsNotFound: boolean,
): 'ok' | 'missing' | 'unavailable' {
  if (response.redirected || response.type === 'opaqueredirect') return 'unavailable';
  if (response.status >= 300 && response.status < 400) return 'unavailable';
  if (response.status === 200) return 'ok';
  if (missingIsNotFound && (response.status === 404 || response.status === 410)) {
    return 'missing';
  }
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
 * cancelled before JSON parsing so a hostile or misconfigured relay cannot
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
  config: SessionViewerConfig,
  fetchImpl: RelayFetch,
  url: string,
  maxBytes: number,
  timeoutMs: number,
  missingIsNotFound: boolean,
): Promise<RelayResult<unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(
      url,
      requestInit(config, 'application/json', controller.signal),
    );
    const classified = classifyStatus(response, missingIsNotFound);
    if (classified === 'missing') {
      await discard(response);
      return { ok: false, kind: 'not_found' };
    }
    if (classified !== 'ok' || !isJsonResponse(response)) {
      await discard(response);
      return { ok: false, kind: 'unavailable' };
    }

    return { ok: true, value: await readBoundedJson(response, maxBytes) };
  } catch {
    return { ok: false, kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

async function requestBinary(
  config: SessionViewerConfig,
  fetchImpl: RelayFetch,
  url: string,
  contentType: 'image/png' | 'application/zip',
  timeoutMs: number,
): Promise<RelayResult<RelayBinary>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let handedOff = false;

  try {
    const response = await fetchImpl(url, requestInit(config, contentType, controller.signal));
    const classified = classifyStatus(response, true);
    if (classified === 'missing') {
      await discard(response);
      return { ok: false, kind: 'not_found' };
    }
    if (classified !== 'ok') {
      await discard(response);
      return { ok: false, kind: 'unavailable' };
    }

    // Fixed type or reject: never trust a relay content type we did not pin.
    if (response.headers.get('content-type') !== contentType || !response.body) {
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

export async function readRelaySessionList(
  config: SessionViewerConfig,
  fetchImpl: RelayFetch,
  timeoutMs = RELAY_JSON_TIMEOUT_MS,
): Promise<RelayResult<SessionList>> {
  const result = await requestJson(
    config,
    fetchImpl,
    relayUrl(config),
    RELAY_LIST_MAX_BYTES,
    timeoutMs,
    false,
  );
  if (!result.ok) return result;

  const list = filterSessionList(result.value);
  return list ? { ok: true, value: list } : { ok: false, kind: 'unavailable' };
}

export async function readRelaySessionDetail(
  config: SessionViewerConfig,
  fetchImpl: RelayFetch,
  sessionId: string,
  timeoutMs = RELAY_JSON_TIMEOUT_MS,
): Promise<RelayResult<SessionDetail>> {
  const result = await requestJson(
    config,
    fetchImpl,
    relayUrl(config, `/${encodeURIComponent(sessionId)}`),
    RELAY_DETAIL_MAX_BYTES,
    timeoutMs,
    true,
  );
  if (!result.ok) return result;

  const detail = parseSessionDetail(result.value);
  return detail ? { ok: true, value: detail } : { ok: false, kind: 'unavailable' };
}

export async function readRelayBundle(
  config: SessionViewerConfig,
  fetchImpl: RelayFetch,
  sessionId: string,
  timeoutMs = RELAY_BINARY_TIMEOUT_MS,
): Promise<RelayResult<RelayBinary>> {
  return await requestBinary(
    config,
    fetchImpl,
    relayUrl(config, `/${encodeURIComponent(sessionId)}/bundle.zip`),
    'application/zip',
    timeoutMs,
  );
}

export async function readRelayFrame(
  config: SessionViewerConfig,
  fetchImpl: RelayFetch,
  sessionId: string,
  frame: number,
  timeoutMs = RELAY_BINARY_TIMEOUT_MS,
): Promise<RelayResult<RelayBinary>> {
  return await requestBinary(
    config,
    fetchImpl,
    relayUrl(config, `/${encodeURIComponent(sessionId)}/frames/${frame}`),
    'image/png',
    timeoutMs,
  );
}
