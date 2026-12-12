/**
 * Wire contract for the private, workspace-pinned recording artifact reader.
 *
 * This module is framework-free and safe to import from the browser view, the
 * portal server, and the Convex workflow reader. It owns the artifact DTO, the
 * capture-session/frame rules, the display bounds, and the same-origin read
 * URLs. The server gateway and the workflow reader validate processor
 * responses with these helpers; the browser validates the JSON it receives
 * with the same rules. Do not mirror these bounds elsewhere.
 *
 * It lives under `convex/lib` because the Convex bundler only supports modules
 * rooted there, while every other caller imports the same file.
 *
 * The DTO deliberately excludes raw storage locations, full bundles, audio,
 * processor status, and every credential. Only selected frames and their
 * associated narration cross this boundary.
 */

export const RECORDINGS_API_PATH = '/api/recordings';

/**
 * The canonical compiler caps selected keyframes at 24 and the capture
 * processor enforces the same cap when it publishes or reuses an artifact, so
 * a processor result can never legitimately exceed that. Frame indexes are
 * one-based, matching the compiler's frame numbering and the processor
 * artifact contract.
 */
export const RECORDINGS_MAX_FRAMES = 24;

/** One-based frame index ceiling for the processor's `frames/{index}` route. */
export const RECORDINGS_MAX_FRAME_INDEX = RECORDINGS_MAX_FRAMES;

export const RECORDINGS_MAX_CAPTION_LENGTH = 1_000;
export const RECORDINGS_MAX_NARRATION_LENGTH = 2_048;

/** Opaque capture-session ID shape minted by the Convex intake. */
const RECORDING_ID_PATTERN = /^cap_[A-Za-z0-9_-]{20,64}$/;
const FRAME_INDEX_PATTERN = /^(?:0|[1-9][0-9]*)$/;

export interface RecordingFrame {
  index: number;
  timestampMs: number;
  caption: string;
  /** Empty when no narration was aligned with this frame. */
  transcript: string;
}

export interface RecordingArtifact {
  frames: RecordingFrame[];
  /** False when the recording had no transcribable narration at all. */
  transcriptAvailable: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Accept only the exact capture-session ID shape. A malformed or path-shaped
 * value never reaches the processor's `/recordings/{cap_id}` route.
 */
export function parseRecordingId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return RECORDING_ID_PATTERN.test(value) ? value : null;
}

export function isRecordingId(value: unknown): value is string {
  return parseRecordingId(value) !== null;
}

/**
 * Parse a frame path segment as a canonical decimal, so `01`, `+1`, `1.0`,
 * and non-numeric shapes cannot reach the processor. The upper bound is the
 * compiler's frame ceiling.
 */
export function parseRecordingFrameIndex(value: unknown): number | null {
  if (typeof value !== 'string' || !FRAME_INDEX_PATTERN.test(value)) return null;
  const index = Number(value);
  if (!Number.isSafeInteger(index)) return null;
  if (index < 1 || index > RECORDINGS_MAX_FRAME_INDEX) return null;
  return index;
}

export function isRecordingFrameIndex(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= RECORDINGS_MAX_FRAME_INDEX
  );
}

/** Bound by Unicode code points so astral characters are never split. */
function truncateCodePoints(value: string, limit: number): string {
  if (value.length <= limit) return value;
  let bounded = '';
  let count = 0;
  for (const character of value) {
    if (count >= limit) break;
    bounded += character;
    count += 1;
  }
  return bounded;
}

/**
 * Normalize untrusted processor text to one bounded plain-text line. Control
 * characters and collapsed whitespace keep captions and narration readable
 * while React continues to escape the text on render.
 */
function sanitizeText(value: string, limit: number): string {
  let clean = '';
  let count = 0;
  let pendingSpace = false;

  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || /\s/u.test(character)) {
      if (clean) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      if (count >= limit) break;
      clean += ' ';
      count += 1;
      pendingSpace = false;
      if (count >= limit) break;
    }
    if (count >= limit) break;
    clean += character;
    count += 1;
  }

  return truncateCodePoints(clean.trimEnd(), limit);
}

function parseFrame(value: unknown): RecordingFrame | null {
  const record = asRecord(value);
  if (!record) return null;

  const index = record.index;
  const timestampMs = record.timestampMs;
  const caption = record.caption;
  const transcript = record.transcript;
  if (!isRecordingFrameIndex(index)) return null;
  if (!isSafeCount(timestampMs)) return null;
  if (typeof caption !== 'string' || typeof transcript !== 'string') return null;

  return {
    index,
    timestampMs,
    caption: sanitizeText(caption, RECORDINGS_MAX_CAPTION_LENGTH),
    transcript: sanitizeText(transcript, RECORDINGS_MAX_NARRATION_LENGTH),
  };
}

/**
 * Strict parser for one processor artifact payload. Every field is required,
 * frame indexes are unique and inside the compiler ceiling, and unknown fields
 * never pass through. A malformed payload rejects the whole response so a
 * partial artifact is never rendered as complete.
 */
export function parseRecordingArtifact(value: unknown): RecordingArtifact | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.frames)) return null;
  if (typeof record.transcriptAvailable !== 'boolean') return null;
  if (record.frames.length > RECORDINGS_MAX_FRAMES) return null;

  const frames: RecordingFrame[] = [];
  const seen = new Set<number>();
  for (const item of record.frames) {
    const frame = parseFrame(item);
    if (!frame) return null;
    if (seen.has(frame.index)) return null;
    seen.add(frame.index);
    frames.push(frame);
  }

  return { frames, transcriptAvailable: record.transcriptAvailable };
}

function workspaceSearch(orgId: string): string {
  return new URLSearchParams({ workspace: orgId }).toString();
}

/** Same-origin detail URL; `workspace` is only an assertion the server rechecks. */
export function recordingDetailUrl(orgId: string, sessionId: string): string {
  return `${RECORDINGS_API_PATH}/${encodeURIComponent(sessionId)}?${workspaceSearch(orgId)}`;
}

export function recordingFrameUrl(orgId: string, sessionId: string, index: number): string {
  if (!isRecordingFrameIndex(index)) {
    throw new RangeError('A recording frame index must be an integer from 1 to 24.');
  }
  return `${RECORDINGS_API_PATH}/${encodeURIComponent(sessionId)}/frames/${index}?${workspaceSearch(orgId)}`;
}
