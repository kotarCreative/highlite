/**
 * Browser-side transport for the portal's same-origin read gateways.
 *
 * The relay Sessions gateway and the processed-recording reader share one
 * request policy: a same-origin `GET` with no cache, no referrer, same-origin
 * credentials, and an abort signal. This module owns that policy plus the
 * stable mapping from transport failure to a failure code. The transport is
 * injectable and defaults to the browser `fetch`; URL building and payload
 * validation stay with each feature, so the gateways keep distinct paths and
 * DTOs.
 *
 * Only the stable failure code leaves this module; upstream status text,
 * bodies, headers, and credentials never reach a component.
 */

/** Stable failure codes every read gateway may produce in the browser. */
export type ReadFailureCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'unavailable'
  | 'invalid_response';

/**
 * Shared fetch outcome. Aborts are a distinct outcome because a workspace
 * switch or navigation must not surface as an error.
 */
export type ReadResult<T, TCode extends string = ReadFailureCode> =
  | { status: 'ok'; data: T }
  | { status: 'error'; code: TCode }
  | { status: 'aborted' };

/**
 * Injectable transport. The default resolves the browser `fetch` at call time,
 * so a caller or test can supply its own function without replacing a global.
 */
export type ReadFetch = (path: string, init: RequestInit) => Promise<Response>;

const defaultReadFetch: ReadFetch = (path, init) => fetch(path, init);

interface SameOriginRead<T, TCode extends string> {
  /** Same-origin gateway path with its encoded query. */
  path: string;
  signal: AbortSignal;
  parse: (body: unknown) => T | null;
  parseUnavailable?: (body: unknown) => TCode | null;
  /** Transport override; the default is the browser `fetch`. */
  fetch?: ReadFetch;
}

function statusFailure(status: number): ReadFailureCode {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'not_found';
  return 'unavailable';
}

export async function readSameOriginJson<T, TCode extends string = never>(
  request: SameOriginRead<T, TCode>,
): Promise<ReadResult<T, ReadFailureCode | TCode>> {
  const { path, signal, parse, parseUnavailable } = request;
  const read = request.fetch ?? defaultReadFetch;
  let response: Response | undefined;
  try {
    response = await read(path, {
      method: 'GET',
      mode: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (!response.ok) {
      const extra =
        response.status === 503 && parseUnavailable
          ? parseUnavailable(await response.json())
          : null;
      return { status: 'error', code: extra ?? statusFailure(response.status) };
    }
    const data = parse(await response.json());
    return data === null ? { status: 'error', code: 'invalid_response' } : { status: 'ok', data };
  } catch (error) {
    if (
      signal.aborted ||
      (typeof error === 'object' && error && 'name' in error && error.name === 'AbortError')
    ) {
      return { status: 'aborted' };
    }
    return { status: 'error', code: response?.ok ? 'invalid_response' : 'unavailable' };
  }
}
