/**
 * Canonical wire contract for the read-only Sessions view.
 *
 * This module is framework-free and safe to import from both the browser view
 * and the portal server. It owns the DTO shape, the relay's session-id/frame
 * rules, the list and field bounds, and the same-origin read URLs. The server
 * gateway validates relay responses with these helpers; the view validates the
 * JSON it receives with the same rules. Do not mirror these bounds elsewhere.
 *
 * The wire DTO deliberately excludes relay status, source, bundle/status URLs,
 * and any credential. `source` is always the v2 relay's `browser-reviewed`
 * namespace; the endpoint is pinned to `/v2/sessions`, so it is not a field the
 * view needs or may vary.
 */

export const SESSIONS_API_PATH = '/api/sessions';

/** Browser compiler and relay v2 frame ceiling. Frame reads are 1-based. */
export const SESSIONS_MAX_FRAMES = 24;

/** Upper bound for one list response. The server sets `truncated` past this. */
export const SESSIONS_MAX_LIST_ROWS = 100;

/** Relay v2 session-id rule: first character alphanumeric, no `..`, max 128. */
export const SESSIONS_MAX_ID_LENGTH = 128;

export const SESSIONS_MAX_PAGE_TITLE_LENGTH = 1_000;
export const SESSIONS_MAX_PAGE_URL_LENGTH = 4_096;
export const SESSIONS_MAX_SUMMARY_LENGTH = 32_768;
export const SESSIONS_MAX_COMMENTS_LENGTH = 8 * 1_024;
/** One compiler-aligned excerpt shown beside its matching screenshot. */
export const SESSIONS_MAX_FRAME_NARRATION_LENGTH = 1_024;

export interface SessionRow {
  sessionId: string;
  receivedAtMs: number;
  durationMs?: number;
  bytes: number;
  pageTitle?: string;
  pageUrl?: string;
  summary?: string;
  frameCount: number;
}

/** One-based frame number plus the compiler's aligned plain-text excerpt. */
export interface SessionFrameNarration {
  frame: number;
  said: string;
}

export interface SessionDetail extends SessionRow {
  comments?: string;
  frameNarration?: SessionFrameNarration[];
}

/** Normalized list. `truncated` is always a boolean for view consumers. */
export interface SessionList {
  sessions: SessionRow[];
  truncated: boolean;
}

/** Wire list shape. `truncated` is omitted unless the server capped rows. */
export interface SessionListResponse {
  sessions: SessionRow[];
  truncated?: boolean;
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FRAME_PATTERN = /^[1-9][0-9]?$/;

const MALFORMED = Symbol('malformed');

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Validate a session id using the relay's real on-disk rules, not a weaker
 * portal-only rule. This prevents path-shaped ids from ever reaching the relay.
 */
export function parseSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > SESSIONS_MAX_ID_LENGTH) return null;
  if (value.includes('..') || !SESSION_ID_PATTERN.test(value)) return null;
  return value;
}

export function isValidSessionId(value: unknown): value is string {
  return parseSessionId(value) !== null;
}

/**
 * Parse a client frame segment. Accept only a canonical decimal in 1..24 so
 * `0`, `01`, `25`, and non-numeric segments cannot reach the relay.
 */
export function parseFrameNumber(value: unknown): number | null {
  if (typeof value !== 'string' || !FRAME_PATTERN.test(value)) return null;
  const frame = Number(value);
  if (!Number.isSafeInteger(frame)) return null;
  if (frame < 1 || frame > SESSIONS_MAX_FRAMES) return null;
  return frame;
}

export function isFrameNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= SESSIONS_MAX_FRAMES
  );
}

/**
 * Bound by Unicode code points, not UTF-16 code units, so astral characters are
 * never split and a limit means the same thing here as it does in Rust.
 */
function truncateCodePoints(value: string, limit: number): string {
  // UTF-16 length is never smaller than the code-point count, so this is a
  // valid fast path that also avoids iterating a typical bounded value.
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

function sanitizeTitle(value: string): string | undefined {
  let clean = '';
  for (const character of value) {
    const code = character.charCodeAt(0);
    clean += code < 0x20 || code === 0x7f ? ' ' : character;
  }
  const title = truncateCodePoints(
    clean.replace(/\s+/g, ' ').trim(),
    SESSIONS_MAX_PAGE_TITLE_LENGTH,
  ).trimEnd();
  return title ? title : undefined;
}

function sanitizeSummary(value: string): string | undefined {
  const normalized = value.replace(/\r\n?/g, '\n');
  let summary = '';
  let count = 0;

  // Keep intentional line breaks and tabs; drop other control characters.
  for (const character of normalized) {
    const code = character.codePointAt(0) ?? 0;
    if (code !== 0x09 && code !== 0x0a && (code < 0x20 || code === 0x7f)) continue;
    summary += character;
    count += 1;
    if (count >= SESSIONS_MAX_SUMMARY_LENGTH) break;
  }

  const trimmed = summary.trim();
  return trimmed ? truncateCodePoints(trimmed, SESSIONS_MAX_SUMMARY_LENGTH).trimEnd() : undefined;
}

/**
 * Normalize one compiler-aligned excerpt as a single bounded plain-text line.
 * Build only the bounded prefix instead of materializing the whole member.
 */
function sanitizeFrameNarration(value: string): string | undefined {
  let text = '';
  let count = 0;
  let pendingSpace = false;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || /\s/u.test(character)) {
      if (text) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      if (count >= SESSIONS_MAX_FRAME_NARRATION_LENGTH) break;
      text += ' ';
      count += 1;
      pendingSpace = false;
      if (count >= SESSIONS_MAX_FRAME_NARRATION_LENGTH) break;
    }
    if (count >= SESSIONS_MAX_FRAME_NARRATION_LENGTH) break;
    text += character;
    count += 1;
  }
  const bounded = text.trimEnd();
  return bounded ? bounded : undefined;
}

/**
 * Derive a display-only URL. The compiler already removes credentials, query,
 * and fragment from known URL fields; repeat that hygiene here because the
 * relay is an external service. Credentialed or non-HTTP(S) URLs are omitted.
 */
function sanitizePageUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > SESSIONS_MAX_PAGE_URL_LENGTH) return undefined;

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.username || url.password) return undefined;
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

function optionalText(
  record: Record<string, unknown>,
  key: string,
  sanitize: (value: string) => string | undefined,
): string | undefined | typeof MALFORMED {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return MALFORMED;
  return sanitize(value);
}

/**
 * Validate one relay list/detail row. Required fields must be exact; optional
 * text is normalized and bounded, and an unsafe URL is dropped rather than
 * rejecting an otherwise valid session. Unknown extra fields never pass
 * through, so relay-only status/bundle fields or credentials cannot leak.
 */
export function parseSessionRow(value: unknown): SessionRow | null {
  const record = asRecord(value);
  if (!record) return null;

  // Defensive isolation from a mis-pinned v1 or mixed relay response.
  if (record.source !== undefined && record.source !== 'browser-reviewed') return null;
  if (record.status !== undefined && record.status !== 'ready') return null;

  const sessionId = parseSessionId(record.sessionId);
  if (!sessionId) return null;

  const receivedAtMs = record.receivedAtMs;
  const bytes = record.bytes;
  const frameCount = record.frameCount;
  if (!isSafeCount(receivedAtMs) || !isSafeCount(bytes) || !isSafeCount(frameCount)) {
    return null;
  }
  if (frameCount > SESSIONS_MAX_FRAMES) return null;

  let durationMs: number | undefined;
  if (record.durationMs !== undefined) {
    if (!isSafeCount(record.durationMs)) return null;
    durationMs = record.durationMs;
  }

  const pageTitle = optionalText(record, 'pageTitle', sanitizeTitle);
  const pageUrl = optionalText(record, 'pageUrl', sanitizePageUrl);
  const summary = optionalText(record, 'summary', sanitizeSummary);
  if (pageTitle === MALFORMED || pageUrl === MALFORMED || summary === MALFORMED) return null;

  return {
    sessionId,
    receivedAtMs,
    bytes,
    frameCount,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(pageTitle === undefined ? {} : { pageTitle }),
    ...(pageUrl === undefined ? {} : { pageUrl }),
    ...(summary === undefined ? {} : { summary }),
  };
}

/**
 * Strict payload parser for the browser view: one malformed row rejects the
 * whole list so an unexpected upstream shape is never partially rendered.
 * Rows are capped at the same bound the server enforces.
 */
export function parseSessionList(value: unknown): SessionList | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.sessions)) return null;

  const sessions: SessionRow[] = [];
  for (const item of record.sessions) {
    const row = parseSessionRow(item);
    if (!row) return null;
    sessions.push(row);
  }

  if (record.truncated !== undefined && typeof record.truncated !== 'boolean') return null;

  const capped = sessions.length > SESSIONS_MAX_LIST_ROWS;
  return {
    sessions: capped ? sessions.slice(0, SESSIONS_MAX_LIST_ROWS) : sessions,
    truncated: record.truncated === true || capped,
  };
}

/**
 * Lenient server-side list parser: unsafe or malformed rows are dropped so one
 * bad relay record cannot hide every valid session. The result is ordered
 * newest first and capped with an explicit truncation flag.
 */
export function filterSessionList(value: unknown): SessionList | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.sessions)) return null;

  const sessions: SessionRow[] = [];
  for (const item of record.sessions) {
    const row = parseSessionRow(item);
    if (row) sessions.push(row);
  }

  sessions.sort((left, right) => right.receivedAtMs - left.receivedAtMs);
  const truncated = sessions.length > SESSIONS_MAX_LIST_ROWS;
  return {
    sessions: truncated ? sessions.slice(0, SESSIONS_MAX_LIST_ROWS) : sessions,
    truncated,
  };
}

/**
 * Strict parser for detail-only per-frame narration. Entries must identify a
 * real frame in ascending order; blank or control-only excerpts are dropped.
 */
function parseFrameNarration(
  value: unknown,
  frameCount: number,
): SessionFrameNarration[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > frameCount) return null;

  const narration: SessionFrameNarration[] = [];
  let previousFrame = 0;
  for (const item of value) {
    const record = asRecord(item);
    if (!record) return null;
    const frame = record.frame;
    if (!isFrameNumber(frame) || frame > frameCount || frame <= previousFrame) return null;
    previousFrame = frame;

    if (typeof record.said !== 'string') return null;
    const said = sanitizeFrameNarration(record.said);
    if (said) narration.push({ frame, said });
  }

  return narration.length > 0 ? narration : undefined;
}

/**
 * Strict detail parser. Comments are relay-written plain text, bounded to the
 * relay's 8 KiB limit; whitespace-only comments are omitted, matching ingest.
 * Per-frame narration is optional, detail-only, and omitted when no frame has
 * an aligned excerpt.
 */
export function parseSessionDetail(value: unknown): SessionDetail | null {
  const row = parseSessionRow(value);
  if (!row) return null;

  const record = asRecord(value);
  if (!record) return null;

  const frameNarration = parseFrameNarration(record.frameNarration, row.frameCount);
  if (frameNarration === null) return null;
  const detail = frameNarration === undefined ? row : { ...row, frameNarration };

  if (record.comments === undefined) return detail;
  if (typeof record.comments !== 'string') return null;
  if (record.comments.trim().length === 0) return detail;
  if (new TextEncoder().encode(record.comments).byteLength > SESSIONS_MAX_COMMENTS_LENGTH) {
    return null;
  }

  return { ...detail, comments: record.comments };
}

function workspaceSearch(orgId: string): string {
  return new URLSearchParams({ workspace: orgId }).toString();
}

/** Same-origin list URL; `workspace` is only an assertion the server rechecks. */
export function sessionListUrl(orgId: string): string {
  return `${SESSIONS_API_PATH}?${workspaceSearch(orgId)}`;
}

export function sessionDetailUrl(orgId: string, sessionId: string): string {
  return `${SESSIONS_API_PATH}/${encodeURIComponent(sessionId)}?${workspaceSearch(orgId)}`;
}

export function sessionFrameUrl(orgId: string, sessionId: string, frameNumber: number): string {
  if (!isFrameNumber(frameNumber)) {
    throw new RangeError(`A frame number must be an integer from 1 to ${SESSIONS_MAX_FRAMES}.`);
  }
  return `${SESSIONS_API_PATH}/${encodeURIComponent(sessionId)}/frames/${frameNumber}?${workspaceSearch(orgId)}`;
}

export function sessionBundleUrl(orgId: string, sessionId: string): string {
  return `${SESSIONS_API_PATH}/${encodeURIComponent(sessionId)}/bundle.zip?${workspaceSearch(orgId)}`;
}
