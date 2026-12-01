/**
 * Stable outcomes for every recording artifact response.
 *
 * Processor status text, JSON error bodies, headers, storage paths, and
 * credentials are never forwarded. These codes are the whole contract the
 * browser view sees.
 */

export type RecordingErrorCode =
  | 'invalid_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'method_not_allowed'
  | 'unavailable';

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
export function recordingErrorResponse(
  status: number,
  error: RecordingErrorCode,
  extraHeaders?: HeadersInit,
): Response {
  const headers = hardenedHeaders(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify({ error }), { status, headers });
}

/** JSON success response for the normalized artifact DTO. */
export function recordingJsonResponse(body: unknown): Response {
  const headers = hardenedHeaders();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status: 200, headers });
}

/**
 * Binary frame response. The body streams from the processor, never buffered
 * or re-encoded by the gateway, and is always inline — never a download.
 */
export function recordingFrameResponse(body: ReadableStream<Uint8Array>, index: number): Response {
  const headers = hardenedHeaders();
  headers.set('Content-Type', 'image/png');
  headers.set('Content-Disposition', `inline; filename="frame-${index}.png"`);
  return new Response(body, { status: 200, headers });
}
