import {
  decodePathSegment,
  isSameOriginRequest,
  parseWorkspaceAssertion,
} from '../../read-gateway/server/admission';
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
  const sessionId = parseSessionId(decodePathSegment(idSegment));
  if (!sessionId) return null;

  if (parts.length === 4) return { kind: 'detail', sessionId };

  if (parts.length === 5 && parts[4] === 'bundle.zip') {
    return { kind: 'bundle', sessionId };
  }

  if (parts.length === 6 && parts[4] === 'frames') {
    const frameSegment = parts[5];
    const decodedFrame = frameSegment ? decodePathSegment(frameSegment) : null;
    const frame = parseFrameNumber(decodedFrame);
    if (!frame) return null;
    return { kind: 'frame', sessionId, frame };
  }

  return null;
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

  const workspace = parseWorkspaceAssertion(url);
  if (!workspace) return { ok: false, status: 400, error: 'invalid_request' };

  return { ok: true, resource, workspace };
}
