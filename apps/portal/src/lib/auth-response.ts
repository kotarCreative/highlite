/**
 * Response policy for the same-origin Better Auth facade.
 *
 * Auth responses are first-party browser traffic. Any CORS response headers
 * from the Convex site are therefore unnecessary and dangerous: reflecting
 * `Access-Control-Allow-Origin` with `Access-Control-Allow-Credentials: true`
 * would let another origin read auth responses from the portal. Every proxied
 * response and every local error goes through the same no-store /
 * security-header policy so the two paths cannot drift.
 */

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const;

function isCorsResponseHeader(name: string): boolean {
  const header = name.toLowerCase();
  return header.startsWith('access-control-') || header === 'timing-allow-origin';
}

/**
 * Prefer the standard `getSetCookie()`. Older Workers/edge runtimes expose the
 * legacy `getAll()` instead; without either, a plain `Headers` copy can
 * collapse multiple cookies into one comma-separated value.
 */
function readSetCookies(headers: Headers): string[] {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();

  const legacy = headers as Headers & { getAll?: (name: string) => string[] };
  if (typeof legacy.getAll === 'function') return legacy.getAll('set-cookie');

  return [];
}

function addVary(headers: Headers, tokens: readonly string[]): void {
  const current = headers.get('Vary');
  if (current?.trim() === '*') return;

  const values = current
    ? current
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];

  for (const token of tokens) {
    if (!values.some((value) => value.toLowerCase() === token.toLowerCase())) {
      values.push(token);
    }
  }

  if (values.length > 0) headers.set('Vary', values.join(', '));
}

export function applyAuthResponseSecurity(headers: Headers): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }

  // `no-store` wins, but stale `Expires` values make shared caches behave
  // inconsistently across runtimes. Auth responses never need one.
  headers.delete('Expires');

  addVary(headers, ['Cookie', 'Origin']);
}

export function hardenAuthResponse(response: Response): Response {
  const headers = new Headers();
  const setCookies = readSetCookies(response.headers);

  response.headers.forEach((value, key) => {
    const header = key.toLowerCase();

    // `getSetCookie()` preserves multiple Set-Cookie headers that a plain
    // `Headers` copy would collapse into one.
    if (header === 'set-cookie' && setCookies.length > 0) return;
    if (isCorsResponseHeader(header)) return;

    headers.append(key, value);
  });

  for (const cookie of setCookies) headers.append('set-cookie', cookie);

  applyAuthResponseSecurity(headers);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function authJsonError(status: number, error: string, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  applyAuthResponseSecurity(headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');

  return new Response(JSON.stringify({ error }), { status, headers });
}
