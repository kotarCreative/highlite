import { decodePathSegment } from '../../read-gateway/server/admission';
import {
  parseRecordingFrameIndex,
  parseRecordingId,
} from '../../../../convex/captures/recordingContract';

export type RecordingResource =
  | { kind: 'detail'; sessionId: string }
  | { kind: 'interactions'; sessionId: string }
  | { kind: 'frame'; sessionId: string; index: number };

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
  if (parts.length === 5 && parts[4] === 'interactions') {
    return { kind: 'interactions', sessionId };
  }

  if (parts.length === 6 && parts[4] === 'frames') {
    const frameSegment = parts[5];
    const decodedFrame = frameSegment ? decodePathSegment(frameSegment) : null;
    const index = parseRecordingFrameIndex(decodedFrame);
    if (index === null) return null;
    return { kind: 'frame', sessionId, index };
  }

  return null;
}
