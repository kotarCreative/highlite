/**
 * Shared response policy for the portal's same-origin read gateways.
 *
 * The relay Sessions gateway and the processed-recording reader return the same
 * hardened headers: every response is private, uncacheable, and same-origin,
 * and upstream status text, bodies, headers, and credentials never cross this
 * boundary. Only the stable error code reaches the browser.
 *
 * This module owns headers and response construction only. It does not know
 * about relay routes, processor routes, credentials, or authorization.
 */

/** Stable failure codes the read gateways may return to the browser. */
export type ReadGatewayErrorCode =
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
export function readGatewayErrorResponse(
  status: number,
  error: string,
  extraHeaders?: HeadersInit,
): Response {
  const headers = hardenedHeaders(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify({ error }), { status, headers });
}

/** JSON success response for a normalized read DTO. */
export function readGatewayJsonResponse(body: unknown): Response {
  const headers = hardenedHeaders();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status: 200, headers });
}

/**
 * Binary response with a fixed media type and disposition. The body streams
 * from the upstream reader, never buffered or re-encoded by the gateway.
 */
export function readGatewayBinaryResponse(
  body: ReadableStream<Uint8Array>,
  contentType: 'image/png' | 'application/zip',
  disposition: string,
): Response {
  const headers = hardenedHeaders();
  headers.set('Content-Type', contentType);
  headers.set('Content-Disposition', disposition);
  return new Response(body, { status: 200, headers });
}
