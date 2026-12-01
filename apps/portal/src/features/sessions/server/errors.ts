/**
 * Stable outcomes for every Sessions gateway response.
 *
 * Upstream relay status text, JSON bodies, and headers are never forwarded.
 * These codes are the whole contract the browser view sees.
 */

export type SessionErrorCode =
  | 'invalid_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'method_not_allowed'
  | 'unavailable'
  /**
   * This Worker carries no relay read configuration, reported only to a caller
   * whose live Better Auth membership has just been validated. It is a
   * deliberate deployment state, not a relay failure.
   */
  | 'not_configured';

const HARDENED_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function hardenedHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(HARDENED_HEADERS);
  if (extra) {
    const additions = new Headers(extra);
    additions.forEach((value, name) => headers.set(name, value));
  }
  return headers;
}

/** JSON error body contains only the stable code, never an upstream message. */
export function sessionErrorResponse(
  status: number,
  error: SessionErrorCode,
  extraHeaders?: HeadersInit,
): Response {
  const headers = hardenedHeaders(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify({ error }), { status, headers });
}

/** JSON success response for the list/detail DTOs. */
export function sessionJsonResponse(body: unknown): Response {
  const headers = hardenedHeaders();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status: 200, headers });
}

/**
 * Binary response with a fixed media type and disposition. The body is streamed
 * from the relay, never re-encoded or buffered by the gateway.
 */
export function sessionBinaryResponse(
  body: ReadableStream<Uint8Array>,
  contentType: 'image/png' | 'application/zip',
  disposition: string,
): Response {
  const headers = hardenedHeaders();
  headers.set('Content-Type', contentType);
  headers.set('Content-Disposition', disposition);
  return new Response(body, { status: 200, headers });
}
