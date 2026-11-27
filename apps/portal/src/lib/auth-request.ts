/**
 * Request admission policy for the same-origin Better Auth facade.
 *
 * This module is deliberately pure: it decides whether a request may reach the
 * Convex auth proxy without reading configuration, contacting the network, or
 * constructing the upstream client. Keeping the policy here makes the security
 * boundary testable on its own and keeps `auth-server.ts` focused on transport.
 */

export const AUTH_BASE_PATH = '/api/auth';
export const AUTH_ALLOWED_METHODS = 'GET, POST';

const AUTH_METHODS = new Set(['GET', 'POST']);

export interface AdmittedAuthRequest {
  ok: true;
  pathname: string;
}

export interface RejectedAuthRequest {
  ok: false;
  status: number;
  error: string;
  headers?: Record<string, string>;
}

export type AuthRequestAdmission = AdmittedAuthRequest | RejectedAuthRequest;

/**
 * Only `/api/auth` and its descendants may be proxied. The upstream origin is
 * fixed to the configured Convex site, so this route is a same-origin facade,
 * not an open relay.
 *
 * Reject encoded traversal before forwarding. The pathname is decoded once for
 * the check; the original encoded path is what the upstream sees, so a
 * double-encoded segment cannot become traversal here.
 */
export function isAuthPath(pathname: string): boolean {
  if (pathname !== AUTH_BASE_PATH && !pathname.startsWith(`${AUTH_BASE_PATH}/`)) return false;

  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }

  return !decoded.includes('..') && !decoded.includes('\\') && !decoded.includes('//');
}

/**
 * State-changing auth requests must come from the portal's exact origin.
 *
 * GET stays unrestricted because emailed verification and reset links are
 * intentional cross-site top-level navigations. Better Auth still performs its
 * own trusted-origin and Fetch Metadata checks upstream; this is an additional
 * same-origin guard so a cross-origin POST never reaches the proxy.
 */
function isSameOriginPost(request: Request, requestOrigin: string): boolean {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false;

  const origin = request.headers.get('origin');
  if (origin === null) {
    // Non-browser callers do not send Fetch Metadata. Better Auth still
    // validates the origin/session cookie for the endpoints it protects.
    return true;
  }
  if (origin === 'null') {
    // Sandboxed same-origin contexts can send `Origin: null`. Default to
    // rejection unless Fetch Metadata explicitly confirms same-origin.
    return fetchSite === 'same-origin';
  }

  return origin === requestOrigin;
}

export function admitAuthRequest(request: Request): AuthRequestAdmission {
  if (!AUTH_METHODS.has(request.method)) {
    return {
      ok: false,
      status: 405,
      error: 'Method not allowed.',
      headers: { Allow: AUTH_ALLOWED_METHODS },
    };
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false, status: 400, error: 'A valid request URL is required.' };
  }

  if (!isAuthPath(url.pathname)) {
    return { ok: false, status: 404, error: 'Not found.' };
  }

  if (request.method === 'POST' && !isSameOriginPost(request, url.origin)) {
    return {
      ok: false,
      status: 403,
      error: 'Cross-origin authentication requests are not accepted.',
    };
  }

  return { ok: true, pathname: url.pathname };
}
