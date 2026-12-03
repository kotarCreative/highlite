import {
  parseRecordingFrameIndex,
  parseRecordingId,
} from '../../../../convex/lib/recordingContract';
import type { RecordingErrorCode } from './errors';

export type RecordingResource =
  | { kind: 'detail'; sessionId: string }
  | { kind: 'frame'; sessionId: string; index: number };

export type RecordingAdmission =
  | { ok: true; resource: RecordingResource; workspace: string }
  | {
      ok: false;
      status: number;
      error: RecordingErrorCode;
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
 * Map the exact `/api/recordings` paths. The route files are thin, but the
 * reader still parses the path itself so an unexpected rewrite cannot turn a
 * detail URL into a frame read, a list, or an arbitrary processor path.
 */
export function parseRecordingResource(pathname: string): RecordingResource | null {
  const parts = pathname.split('/');
  if (parts[0] !== '' || parts[1] !== 'api' || parts[2] !== 'recordings') return null;

  const idSegment = parts[3];
  if (!idSegment) return null;
  const sessionId = parseRecordingId(decodeSegment(idSegment));
  if (!sessionId) return null;

  if (parts.length === 4) return { kind: 'detail', sessionId };

  if (parts.length === 6 && parts[4] === 'frames') {
    const frameSegment = parts[5];
    const decodedFrame = frameSegment ? decodeSegment(frameSegment) : null;
    const index = parseRecordingFrameIndex(decodedFrame);
    if (index === null) return null;
    return { kind: 'frame', sessionId, index };
  }

  return null;
}

/**
 * Same-origin GET admission. Cross-origin browser reads are rejected even
 * though the session cookie is first-party: this route is not CORS-enabled and
 * must never become a cross-site session oracle. Direct top-level navigation
 * (no Origin, `Sec-Fetch-Site: none`) remains usable for frame links.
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

export function admitRecordingRequest(request: Request): RecordingAdmission {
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

  const resource = parseRecordingResource(url.pathname);
  if (!resource) return { ok: false, status: 404, error: 'not_found' };

  if (!isSameOriginRequest(request, url.origin)) {
    return { ok: false, status: 403, error: 'forbidden' };
  }

  for (const key of url.searchParams.keys()) {
    if (key !== 'workspace') return { ok: false, status: 400, error: 'invalid_request' };
  }
  const workspaceValues = url.searchParams.getAll('workspace');
  if (workspaceValues.length !== 1) {
    return { ok: false, status: 400, error: 'invalid_request' };
  }
  const workspace = workspaceValues[0]?.trim() ?? '';
  if (!workspace || workspace.length > MAX_WORKSPACE_CHARS || !WORKSPACE_PATTERN.test(workspace)) {
    return { ok: false, status: 400, error: 'invalid_request' };
  }

  return { ok: true, resource, workspace };
}
