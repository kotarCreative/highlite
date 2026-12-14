/** Server-only GET transport shared by the Worker and Convex actions. The
 * caller supplies a URL built from its own pinned config and validated path.
 * No incoming Request, cookies, redirects or upstream headers pass through. */
export type ReadFetch = (input: string, init?: RequestInit) => Promise<Response>;

type ReadResult<T> = { ok: true; value: T } | { ok: false; kind: 'not_found' | 'unavailable' };

interface PrivateRead {
  url: string;
  readToken: string;
  fetchImpl: ReadFetch;
  timeoutMs?: number;
}

interface JsonRead<T> extends PrivateRead {
  accept: 'application/json';
  maxBytes: number;
  parse: (value: unknown) => T | null;
}

interface BinaryRead extends PrivateRead {
  accept: 'image/png' | 'application/zip';
  match: 'exact' | 'media-type';
}

export function readPrivate<T>(request: JsonRead<T>): Promise<ReadResult<T>>;
export function readPrivate(request: BinaryRead): Promise<ReadResult<ReadableStream<Uint8Array>>>;
export async function readPrivate<T>(
  request: JsonRead<T> | BinaryRead,
): Promise<ReadResult<T | ReadableStream<Uint8Array>>> {
  const { url, readToken, fetchImpl, accept } = request;
  const controller = new AbortController();
  const timeoutMs = request.timeoutMs ?? (accept === 'application/json' ? 10_000 : 60_000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let streaming = false;

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${readToken}`,
        Accept: accept,
        'Cache-Control': 'no-store',
      },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });

    const redirected = response.redirected || response.type === 'opaqueredirect';
    const header = response.headers.get('content-type');
    const contentType =
      request.accept !== 'application/json' && request.match === 'exact'
        ? header
        : header?.split(';', 1)[0]?.trim().toLowerCase();
    if (redirected || response.status !== 200 || contentType !== accept || !response.body) {
      await response.body?.cancel().catch(() => {});
      const missing = !redirected && (response.status === 404 || response.status === 410);
      return { ok: false, kind: missing ? 'not_found' : 'unavailable' };
    }

    if (request.accept === 'application/json') {
      const value = request.parse(await readBoundedJson(response, request.maxBytes));
      return value === null ? { ok: false, kind: 'unavailable' } : { ok: true, value };
    }

    const stream = streamWithCleanup(response.body, () => clearTimeout(timer));
    streaming = true;
    return { ok: true, value: stream };
  } catch {
    return { ok: false, kind: 'unavailable' };
  } finally {
    if (!streaming) clearTimeout(timer);
  }
}

/** Content-Length is only an early rejection hint. Count actual bytes before
 * decoding each chunk, including when a UTF-8 sequence spans two chunks. */
async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing response body');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  let text = '';
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) {
      throw new Error('Response is too large');
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error('Response is too large');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** The deadline covers the whole stream, including a stalled response after
 * headers. Consumer cancellation also releases the upstream reader. */
function streamWithCleanup(body: ReadableStream<Uint8Array>, cleanup: () => void) {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          cleanup();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        cleanup();
        controller.error(error);
      }
    },
    async cancel(reason) {
      cleanup();
      await reader.cancel(reason).catch(() => {});
    },
  });
}
