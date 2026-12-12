import {
  decodePathSegment,
  isSameOriginRequest,
  parseWorkspaceAssertion,
} from '../../read-gateway/server/admission';
import type { ReadGatewayErrorCode } from '../../read-gateway/server/responses';
import {
  parseRecordingFrameIndex,
  parseRecordingId,
} from '../../../../convex/captures/recordingContract';

export type RecordingResource =
  | { kind: 'detail'; sessionId: string }
  | { kind: 'frame'; sessionId: string; index: number };

export type RecordingAdmission =
  | { ok: true; resource: RecordingResource; workspace: string }
  | {
      ok: false;
      status: number;
      error: ReadGatewayErrorCode;
      headers?: Record<string, string>;
    };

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
  const sessionId = parseRecordingId(decodePathSegment(idSegment));
  if (!sessionId) return null;

  if (parts.length === 4) return { kind: 'detail', sessionId };

  if (parts.length === 6 && parts[4] === 'frames') {
    const frameSegment = parts[5];
    const decodedFrame = frameSegment ? decodePathSegment(frameSegment) : null;
    const index = parseRecordingFrameIndex(decodedFrame);
    if (index === null) return null;
    return { kind: 'frame', sessionId, index };
  }

  return null;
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

  const workspace = parseWorkspaceAssertion(url);
  if (!workspace) return { ok: false, status: 400, error: 'invalid_request' };

  return { ok: true, resource, workspace };
}
