/**
 * Wire contract for the private, bounded session-context artifact.
 *
 * This DTO is served only to the authenticated portal gateways and the
 * server-side judge context broker. It contains a sanitized view of recorded
 * browser actions, narration, annotations, and selected-frame metadata. Raw
 * manifest payloads, storage paths, credentials, media, audio/video, and
 * unselected frames are excluded.
 */

export const SESSION_CONTEXT_SCHEMA_VERSION = 1;
export const SESSION_CONTEXT_MAX_ACTIONS = 300;
export const SESSION_CONTEXT_MAX_NARRATION = 300;
export const SESSION_CONTEXT_MAX_ENTRIES = 100;
export const SESSION_CONTEXT_MAX_NOTES = 50;
export const SESSION_CONTEXT_MAX_ANNOTATIONS = 100;
export const SESSION_CONTEXT_MAX_FRAMES = 24;

const MAX_PAGE_TITLE_CHARS = 300;
const MAX_URL_CHARS = 1_000;
const MAX_CONTEXT_NAME_CHARS = 100;
const MAX_CONTEXT_VALUE_CHARS = 2_000;
const MAX_NOTE_CHARS = 1_000;
const MAX_ACTION_CHARS = 1_000;
const MAX_LABEL_CHARS = 300;
const MAX_SELECTOR_CHARS = 300;
const MAX_FIELD_CHARS = 64;
const MAX_VALUE_CHARS = 500;
const MAX_OPTION_CHARS = 200;
const MAX_OPTION_LABELS = 16;
const MAX_NARRATION_CHARS = 2_048;
const MAX_CAPTION_CHARS = 1_000;
const MAX_TRANSCRIPT_CHARS = 2_048;
const MAX_KIND_CHARS = 32;

export interface SessionContextPage {
  initialUrl: string;
  title: string;
}

export interface SessionContextEntry {
  scope: string;
  value: string;
}

export interface SessionContextTarget {
  tag?: string;
  role?: string;
  label?: string;
  selector?: string;
}

export interface SessionContextField {
  kind: string;
  inputType?: string;
}

export interface SessionContextValue {
  captured: boolean;
  text?: string;
  optionLabel?: string;
  optionLabels?: string[];
  checked?: boolean;
  filled?: boolean;
}

export interface SessionContextSubmit {
  method?: string;
  action?: string;
  submitterLabel?: string;
}

export interface SessionContextAction {
  seq: number;
  atMs: number;
  kind: string;
  action: string;
  target?: SessionContextTarget;
  field?: SessionContextField;
  value?: SessionContextValue;
  submit?: SessionContextSubmit;
  frameIndexes: number[];
}

export interface SessionContextNarration {
  startMs: number;
  endMs: number;
  text: string;
}

export interface SessionContextAnnotation {
  atMs: number;
  kind: string;
}

export interface SessionContextFrame {
  index: number;
  timestampMs: number;
  caption: string;
  transcript: string;
}

export interface SessionContextViewport {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SessionContext {
  schemaVersion: 1;
  durationMs: number;
  page: SessionContextPage;
  viewport?: SessionContextViewport;
  environment: SessionContextEntry[];
  context: SessionContextEntry[];
  notes: string[];
  limitations: string[];
  actions: SessionContextAction[];
  narration: SessionContextNarration[];
  annotations: SessionContextAnnotation[];
  frames: SessionContextFrame[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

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

function cleanText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null;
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

function optionalText(
  record: Record<string, unknown>,
  key: string,
  limit: number,
): { ok: true; value?: string } | { ok: false } {
  const raw = record[key];
  if (raw === undefined) return { ok: true };
  const text = cleanText(raw, limit);
  if (text === null) return { ok: false };
  return text.length > 0 ? { ok: true, value: text } : { ok: true };
}

function parseEntry(value: unknown): SessionContextEntry | null {
  const record = asRecord(value);
  if (!record) return null;
  const scope = cleanText(record.scope, MAX_CONTEXT_NAME_CHARS);
  const entryValue = cleanText(record.value, MAX_CONTEXT_VALUE_CHARS);
  if (scope === null || entryValue === null) return null;
  return { scope, value: entryValue };
}

function parseTarget(value: unknown): SessionContextTarget | null {
  const record = asRecord(value);
  if (!record) return null;
  const tag = optionalText(record, 'tag', MAX_LABEL_CHARS);
  const role = optionalText(record, 'role', MAX_LABEL_CHARS);
  const label = optionalText(record, 'label', MAX_LABEL_CHARS);
  const selector = optionalText(record, 'selector', MAX_SELECTOR_CHARS);
  if (!tag.ok || !role.ok || !label.ok || !selector.ok) return null;
  return {
    ...(tag.value === undefined ? {} : { tag: tag.value }),
    ...(role.value === undefined ? {} : { role: role.value }),
    ...(label.value === undefined ? {} : { label: label.value }),
    ...(selector.value === undefined ? {} : { selector: selector.value }),
  };
}

function parseField(value: unknown): SessionContextField | null {
  const record = asRecord(value);
  if (!record) return null;
  const kind = cleanText(record.kind, MAX_FIELD_CHARS);
  const inputType = optionalText(record, 'inputType', MAX_FIELD_CHARS);
  if (kind === null || !inputType.ok) return null;
  return {
    kind,
    ...(inputType.value === undefined ? {} : { inputType: inputType.value }),
  };
}

function parseValue(value: unknown): SessionContextValue | null {
  const record = asRecord(value);
  if (!record || typeof record.captured !== 'boolean') return null;
  const text = optionalText(record, 'text', MAX_VALUE_CHARS);
  const optionLabel = optionalText(record, 'optionLabel', MAX_OPTION_CHARS);
  if (!text.ok || !optionLabel.ok) return null;
  let optionLabels: string[] | undefined;
  if (record.optionLabels !== undefined) {
    if (!Array.isArray(record.optionLabels) || record.optionLabels.length > MAX_OPTION_LABELS)
      return null;
    const labels: string[] = [];
    for (const label of record.optionLabels) {
      const clean = cleanText(label, MAX_OPTION_CHARS);
      if (clean === null) return null;
      labels.push(clean);
    }
    optionLabels = labels;
  }
  const checked = record.checked;
  const filled = record.filled;
  if (checked !== undefined && typeof checked !== 'boolean') return null;
  if (filled !== undefined && typeof filled !== 'boolean') return null;
  return {
    captured: record.captured,
    ...(text.value === undefined ? {} : { text: text.value }),
    ...(optionLabel.value === undefined ? {} : { optionLabel: optionLabel.value }),
    ...(optionLabels === undefined ? {} : { optionLabels }),
    ...(checked === undefined ? {} : { checked }),
    ...(filled === undefined ? {} : { filled }),
  };
}

function parseSubmit(value: unknown): SessionContextSubmit | null {
  const record = asRecord(value);
  if (!record) return null;
  const method = optionalText(record, 'method', MAX_FIELD_CHARS);
  const action = optionalText(record, 'action', MAX_URL_CHARS);
  const submitterLabel = optionalText(record, 'submitterLabel', MAX_LABEL_CHARS);
  if (!method.ok || !action.ok || !submitterLabel.ok) return null;
  return {
    ...(method.value === undefined ? {} : { method: method.value }),
    ...(action.value === undefined ? {} : { action: action.value }),
    ...(submitterLabel.value === undefined ? {} : { submitterLabel: submitterLabel.value }),
  };
}

function parseAction(value: unknown): SessionContextAction | null {
  const record = asRecord(value);
  if (!record) return null;
  if (!isSafeCount(record.seq) || !isSafeCount(record.atMs)) return null;
  const kind = cleanText(record.kind, MAX_KIND_CHARS);
  const action = cleanText(record.action, MAX_ACTION_CHARS);
  if (kind === null || kind.length === 0 || action === null) return null;
  if (
    !Array.isArray(record.frameIndexes) ||
    record.frameIndexes.length > SESSION_CONTEXT_MAX_FRAMES
  )
    return null;
  const frameIndexes: number[] = [];
  const seen = new Set<number>();
  for (const index of record.frameIndexes) {
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 1 ||
      index > SESSION_CONTEXT_MAX_FRAMES ||
      seen.has(index)
    )
      return null;
    seen.add(index);
    frameIndexes.push(index);
  }
  let target: SessionContextTarget | undefined;
  if (record.target !== undefined) {
    const parsed = parseTarget(record.target);
    if (parsed === null) return null;
    target = parsed;
  }
  let field: SessionContextField | undefined;
  if (record.field !== undefined) {
    const parsed = parseField(record.field);
    if (parsed === null) return null;
    field = parsed;
  }
  let fieldValue: SessionContextValue | undefined;
  if (record.value !== undefined) {
    const parsed = parseValue(record.value);
    if (parsed === null) return null;
    fieldValue = parsed;
  }
  let submit: SessionContextSubmit | undefined;
  if (record.submit !== undefined) {
    const parsed = parseSubmit(record.submit);
    if (parsed === null) return null;
    submit = parsed;
  }
  return {
    seq: record.seq,
    atMs: record.atMs,
    kind,
    action,
    ...(target === undefined ? {} : { target }),
    ...(field === undefined ? {} : { field }),
    ...(fieldValue === undefined ? {} : { value: fieldValue }),
    ...(submit === undefined ? {} : { submit }),
    frameIndexes,
  };
}

function parseNarration(value: unknown): SessionContextNarration | null {
  const record = asRecord(value);
  if (!record) return null;
  if (!isSafeCount(record.startMs) || !isSafeCount(record.endMs)) return null;
  if (record.endMs < record.startMs) return null;
  const text = cleanText(record.text, MAX_NARRATION_CHARS);
  if (text === null) return null;
  return { startMs: record.startMs, endMs: record.endMs, text };
}

function parseAnnotation(value: unknown): SessionContextAnnotation | null {
  const record = asRecord(value);
  if (!record || !isSafeCount(record.atMs)) return null;
  const kind = cleanText(record.kind, MAX_KIND_CHARS);
  if (kind === null || kind.length === 0) return null;
  return { atMs: record.atMs, kind };
}

function parseFrame(value: unknown): SessionContextFrame | null {
  const record = asRecord(value);
  if (!record) return null;
  if (
    typeof record.index !== 'number' ||
    !Number.isSafeInteger(record.index) ||
    record.index < 1 ||
    record.index > SESSION_CONTEXT_MAX_FRAMES
  )
    return null;
  if (!isSafeCount(record.timestampMs)) return null;
  const caption = cleanText(record.caption, MAX_CAPTION_CHARS);
  const transcript = cleanText(record.transcript, MAX_TRANSCRIPT_CHARS);
  if (caption === null || transcript === null) return null;
  return {
    index: record.index,
    timestampMs: record.timestampMs,
    caption,
    transcript,
  };
}

function parseViewport(value: unknown): SessionContextViewport | null {
  const record = asRecord(value);
  if (!record) return null;
  if (
    !isFiniteNumber(record.x) ||
    !isFiniteNumber(record.y) ||
    !isFiniteNumber(record.width) ||
    !isFiniteNumber(record.height) ||
    record.width < 0 ||
    record.height < 0
  )
    return null;
  return {
    x: record.x,
    y: record.y,
    width: record.width,
    height: record.height,
  };
}

function parseArray<T>(
  value: unknown,
  max: number,
  parse: (item: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const entries: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed === null) return null;
    entries.push(parsed);
  }
  return entries;
}

/**
 * Strict parser for one bounded session-context payload. Unknown fields never
 * pass through; a malformed payload rejects the whole response.
 */
export function parseSessionContext(value: unknown): SessionContext | null {
  const record = asRecord(value);
  if (!record || record.schemaVersion !== SESSION_CONTEXT_SCHEMA_VERSION) return null;
  if (!isSafeCount(record.durationMs)) return null;

  const pageRecord = asRecord(record.page);
  if (!pageRecord) return null;
  const initialUrl = cleanText(pageRecord.initialUrl, MAX_URL_CHARS);
  const title = cleanText(pageRecord.title, MAX_PAGE_TITLE_CHARS);
  if (initialUrl === null || title === null) return null;

  let viewport: SessionContextViewport | undefined;
  if (record.viewport !== undefined) {
    const parsed = parseViewport(record.viewport);
    if (parsed === null) return null;
    viewport = parsed;
  }

  const environment = parseArray(record.environment, SESSION_CONTEXT_MAX_ENTRIES, parseEntry);
  const context = parseArray(record.context, SESSION_CONTEXT_MAX_ENTRIES, parseEntry);
  const notes = parseArray(record.notes, SESSION_CONTEXT_MAX_NOTES, (item) =>
    cleanText(item, MAX_NOTE_CHARS),
  );
  const limitations = parseArray(record.limitations, SESSION_CONTEXT_MAX_NOTES, (item) =>
    cleanText(item, MAX_NOTE_CHARS),
  );
  const actions = parseArray(record.actions, SESSION_CONTEXT_MAX_ACTIONS, parseAction);
  const narration = parseArray(record.narration, SESSION_CONTEXT_MAX_NARRATION, parseNarration);
  const annotations = parseArray(
    record.annotations,
    SESSION_CONTEXT_MAX_ANNOTATIONS,
    parseAnnotation,
  );
  const frames = parseArray(record.frames, SESSION_CONTEXT_MAX_FRAMES, parseFrame);
  if (
    environment === null ||
    context === null ||
    notes === null ||
    limitations === null ||
    actions === null ||
    narration === null ||
    annotations === null ||
    frames === null
  )
    return null;

  const seenFrames = new Set<number>();
  for (const frame of frames) {
    if (seenFrames.has(frame.index)) return null;
    seenFrames.add(frame.index);
  }

  return {
    schemaVersion: SESSION_CONTEXT_SCHEMA_VERSION,
    durationMs: record.durationMs,
    page: { initialUrl, title },
    ...(viewport === undefined ? {} : { viewport }),
    environment,
    context,
    notes,
    limitations,
    actions,
    narration,
    annotations,
    frames,
  };
}
