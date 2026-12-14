/**
 * Shared request admission policy for the portal's same-origin read gateways.
 *
 * The relay Sessions gateway and the processed-recording reader accept only
 * same-origin GETs on their own exact paths, with exactly one `workspace`
 * assertion. Each feature still owns its resource mapping and route set; this
 * module owns the browser-facing rules those routes have in common.
 */

import { parsePinnedOrgId } from '../../../../shared/private-read/config';
import type { ReadGatewayErrorCode } from './responses';

type Admission<T> =
  | { ok: true; resource: T; workspace: string }
  | { ok: false; error: ReadGatewayErrorCode };

export function admitReadRequest<T>(
  request: Request,
  parseResource: (pathname: string) => T | null,
): Admission<T> {
  if (request.method !== 'GET') return { ok: false, error: 'method_not_allowed' };
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false, error: 'invalid_request' };
  }
  const resource = parseResource(url.pathname);
  if (!resource) return { ok: false, error: 'not_found' };
  if (!isSameOriginRequest(request, url.origin)) return { ok: false, error: 'forbidden' };
  const workspace = parseWorkspaceAssertion(url);
  if (!workspace) return { ok: false, error: 'invalid_request' };
  return { ok: true, resource, workspace };
}

/**
 * Decode one path segment and reject anything that could escape or reshape the
 * upstream path. Callers still apply their own id/frame rules.
 */
export function decodePathSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    if (
      decoded.length === 0 ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('..') ||
      decoded.includes('\u0000')
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Same-origin request admission. Cross-origin browser reads are rejected even
 * though the session cookie is first-party: these routes are not CORS-enabled
 * and must never become cross-site session oracles. Direct top-level navigation
 * (no Origin, `Sec-Fetch-Site: none`) remains usable for frame and download
 * links.
 */
export function isSameOriginRequest(request: Request, requestOrigin: string): boolean {
  const origin = request.headers.get('origin');
  if (origin !== null) {
    if (origin === 'null') return false;
    return origin === requestOrigin;
  }

  const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();
  return fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none';
}

/**
 * Parse the single `workspace` query value. It is a stale-UI assertion against
 * the Worker pin, never a tenant selector. Unknown keys, duplicates, blanks,
 * and out-of-shape values are rejected before any auth or upstream I/O.
 */
export function parseWorkspaceAssertion(url: URL): string | null {
  for (const key of url.searchParams.keys()) {
    if (key !== 'workspace') return null;
  }

  const values = url.searchParams.getAll('workspace');
  if (values.length !== 1) return null;

  return parsePinnedOrgId(values[0]);
}
