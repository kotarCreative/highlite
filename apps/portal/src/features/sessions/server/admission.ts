import { parseFrameNumber, parseSessionId } from '../session-contract';
import type { SessionErrorCode } from './errors';

export type SessionResource =
  | { kind: 'list' }
  | { kind: 'detail'; sessionId: string }
  | { kind: 'bundle'; sessionId: string }
  | { kind: 'frame'; sessionId: string; frame: number };

export type SessionAdmission =
  | { ok: true; resource: SessionResource; workspace: string }
  | {
      ok: false;
      status: number;
      error: SessionErrorCode;
      headers?: Record<string, string>;
    };

const MAX_WORKSPACE_CHARS = 191;
const WORKSPACE_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;

function decodeSegment(segment: string): string | null {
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
 * Map the exact `/api/sessions` paths. The route files are thin, but the
 * gateway still parses the path itself so an unexpected rewrite cannot turn a
 * detail URL into a frame/bundle read or an arbitrary relay path.
 */
export function parseSessionResource(pathname: string): SessionResource | null {
  const parts = pathname.split('/');
  if (parts[0] !== '' || parts[1] !== 'api' || parts[2] !== 'sessions') return null;

  if (parts.length === 3) return { kind: 'list' };

  const idSegment = parts[3];
  if (!idSegment) return null;
  const sessionId = parseSessionId(decodeSegment(idSegment));
  if (!sessionId) return null;

  if (parts.length === 4) return { kind: 'detail', sessionId };

  if (parts.length === 5 && parts[4] === 'bundle.zip') {
    return { kind: 'bundle', sessionId };
  }

  if (parts.length === 6 && parts[4] === 'frames') {
    const frameSegment = parts[5];
    const decodedFrame = frameSegment ? decodeSegment(frameSegment) : null;
    const frame = parseFrameNumber(decodedFrame);
    if (!frame) return null;
    return { kind: 'frame', sessionId, frame };
  }

  return null;
}

/**
 * Same-origin GET admission. Cross-origin browser reads are rejected even
 * though the session cookie is first-party: this route is not CORS-enabled and
 * must never become a cross-site session oracle. Direct top-level navigation
 * (no Origin, `Sec-Fetch-Site: none`) remains usable for frame/bundle links.
 */
function isSameOriginRequest(request: Request, requestOrigin: string): boolean {
  const origin = request.headers.get('origin');
  if (origin !== null) {
    if (origin === 'null') return false;
    return origin === requestOrigin;
  }

  const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();
  return fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none';
}

export function admitSessionRequest(request: Request): SessionAdmission {
  if (request.method !== 'GET') {
    return {
      ok: false,
      status: 405,
      error: 'method_not_allowed',
      headers: { Allow: 'GET' },
    };
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false, status: 400, error: 'invalid_request' };
  }

  const resource = parseSessionResource(url.pathname);
  if (!resource) return { ok: false, status: 404, error: 'not_found' };

  if (!isSameOriginRequest(request, url.origin)) {
    return { ok: false, status: 403, error: 'forbidden' };
  }

  let workspace: string | null = null;
  for (const key of url.searchParams.keys()) {
    if (key !== 'workspace') return { ok: false, status: 400, error: 'invalid_request' };
  }
  const workspaceValues = url.searchParams.getAll('workspace');
  if (workspaceValues.length !== 1) {
    return { ok: false, status: 400, error: 'invalid_request' };
  }
  workspace = workspaceValues[0]?.trim() ?? '';
  if (!workspace || workspace.length > MAX_WORKSPACE_CHARS || !WORKSPACE_PATTERN.test(workspace)) {
    return { ok: false, status: 400, error: 'invalid_request' };
  }

  return { ok: true, resource, workspace };
}
