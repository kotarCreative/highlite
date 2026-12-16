import { readPrivate, type ReadFetch } from '../../shared/private-read/transport';
import type { RecordingArtifactConfig } from './recordingArtifactConfig';
import { parseRecordingArtifact } from './recordingContract';
import { parseSessionContext } from './sessionContextContract';

export type RecordingFetch = ReadFetch;

/** The Worker and the workflow runner read exactly the same bounded artifact. */
export function readRecordingArtifact(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  sessionId: string,
  timeoutMs?: number,
) {
  return readPrivate({
    url: new URL(`/recordings/${encodeURIComponent(sessionId)}`, config.origin).href,
    readToken: config.readToken,
    fetchImpl,
    timeoutMs,
    accept: 'application/json',
    maxBytes: 512 * 1_024,
    parse: parseRecordingArtifact,
  });
}

/** Read the bounded sanitized session context for one processed recording. */
export function readRecordingContext(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  sessionId: string,
  timeoutMs?: number,
) {
  return readPrivate({
    url: new URL(`/recordings/${encodeURIComponent(sessionId)}/context`, config.origin).href,
    readToken: config.readToken,
    fetchImpl,
    timeoutMs,
    accept: 'application/json',
    maxBytes: 2 * 1_024 * 1_024,
    parse: parseSessionContext,
  });
}

export function readRecordingFrame(
  config: RecordingArtifactConfig,
  fetchImpl: RecordingFetch,
  sessionId: string,
  index: number,
  timeoutMs?: number,
) {
  return readPrivate({
    url: new URL(`/recordings/${encodeURIComponent(sessionId)}/frames/${index}`, config.origin)
      .href,
    readToken: config.readToken,
    fetchImpl,
    timeoutMs,
    accept: 'image/png',
    match: 'media-type',
  });
}
