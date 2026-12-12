/**
 * Pure policy for host-defined session labels.
 *
 * The host page may attach a small, flat map of strings to the current browser
 * session through `window.highlite.addVar(...)`. The embed snapshots that map
 * once at a deliberate Stop & upload and sends it as a bounded base64url UTF-8
 * JSON object in `X-Highlite-Session-Metadata`. This module owns the browser
 * and Convex bounds so the two sides cannot drift.
 *
 * The header is identity metadata, not capture content. It is never parsed out
 * of the ZIP, never returned by the public embed-config route, and never used
 * for authorization.
 */

export const SESSION_METADATA_HEADER_NAME = 'X-Highlite-Session-Metadata';
export const SESSION_METADATA_HEADER_NAME_LOWER = 'x-highlite-session-metadata';

export const SESSION_METADATA_LIMITS = Object.freeze({
  maxEntries: 20,
  maxKeyLength: 40,
  maxValueLength: 128,
  maxSerializedBytes: 1_024,
  maxHeaderLength: 2_048,
});

/** Same shape as embed metadata, but shorter so the encoded header stays narrow. */
export const SESSION_METADATA_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_LOOKUP = new Map(
  [...BASE64URL].map((character, index) => [character, index] as const),
);

export type SessionMetadata = Readonly<Record<string, string>>;

export type SessionMetadataResult =
  | { ok: true; value: Record<string, string> }
  | { ok: false; code: 'invalid_metadata' | 'invalid_key' | 'invalid_value' };

export type SessionMetadataHeaderResult =
  | { status: 'absent' }
  | { status: 'invalid' }
  | { status: 'ok'; value: Record<string, string> };

function failure(
  code: 'invalid_metadata' | 'invalid_key' | 'invalid_value',
): SessionMetadataResult {
  return { ok: false, code };
}

function hasDisallowedControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    // Labels are single-line identity values. Reject every C0 control and DEL
    // so a value cannot forge a log line or break a display surface.
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.prototype.toString.call(value) === '[object Object]'
  );
}

function defineValue(target: Record<string, string>, key: string, value: string): void {
  // Explicit definition keeps a future key-rule change from becoming a
  // prototype write.
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export function isValidSessionMetadataKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length <= SESSION_METADATA_LIMITS.maxKeyLength &&
    SESSION_METADATA_KEY_PATTERN.test(key) &&
    !RESERVED_KEYS.has(key)
  );
}

/**
 * Validate and copy a flat string map. Rejects the whole map instead of
 * truncating or repairing any entry.
 */
export function normalizeSessionMetadata(input: unknown): SessionMetadataResult {
  if (!isPlainRecord(input)) return failure('invalid_metadata');

  const entries = Object.entries(input);
  if (entries.length > SESSION_METADATA_LIMITS.maxEntries) {
    return failure('invalid_metadata');
  }

  const value: Record<string, string> = {};
  for (const [key, rawValue] of entries) {
    if (!isValidSessionMetadataKey(key)) return failure('invalid_key');
    if (typeof rawValue !== 'string') return failure('invalid_value');
    if (rawValue.length > SESSION_METADATA_LIMITS.maxValueLength) {
      return failure('invalid_value');
    }
    if (hasDisallowedControlCharacters(rawValue)) return failure('invalid_value');
    defineValue(value, key, rawValue);
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return failure('invalid_metadata');
  }
  if (
    new TextEncoder().encode(serialized).byteLength > SESSION_METADATA_LIMITS.maxSerializedBytes
  ) {
    return failure('invalid_metadata');
  }

  return { ok: true, value };
}

/** Add or replace one label, returning the previous map unchanged on failure. */
export function setSessionMetadataValue(
  current: SessionMetadata,
  key: unknown,
  value: unknown,
): SessionMetadataResult {
  const normalized = normalizeSessionMetadata(current);
  if (!normalized.ok) return normalized;
  if (!isValidSessionMetadataKey(key)) return failure('invalid_key');
  if (typeof value !== 'string') return failure('invalid_value');

  const next: Record<string, string> = {};
  for (const [existingKey, existingValue] of Object.entries(normalized.value)) {
    defineValue(next, existingKey, existingValue);
  }
  defineValue(next, key, value);
  return normalizeSessionMetadata(next);
}

/** Remove one label. Removing an absent key is a successful no-op. */
export function removeSessionMetadataValue(
  current: SessionMetadata,
  key: unknown,
): SessionMetadataResult {
  const normalized = normalizeSessionMetadata(current);
  if (!normalized.ok) return normalized;
  if (!isValidSessionMetadataKey(key)) return failure('invalid_key');

  const next: Record<string, string> = {};
  for (const [existingKey, existingValue] of Object.entries(normalized.value)) {
    if (existingKey !== key) defineValue(next, existingKey, existingValue);
  }
  return normalizeSessionMetadata(next);
}

export function copySessionMetadata(input: SessionMetadata): Record<string, string> {
  const normalized = normalizeSessionMetadata(input);
  if (!normalized.ok) return {};
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(normalized.value)) defineValue(copy, key, value);
  return copy;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let encoded = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = index + 1 < bytes.length ? bytes[index + 1]! : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2]! : 0;

    encoded += BASE64URL[first >> 2]!;
    encoded += BASE64URL[((first & 0x03) << 4) | (second >> 4)]!;
    if (index + 1 < bytes.length) {
      encoded += BASE64URL[((second & 0x0f) << 2) | (third >> 6)]!;
    }
    if (index + 2 < bytes.length) {
      encoded += BASE64URL[third & 0x3f]!;
    }
  }
  return encoded;
}

export function decodeBase64Url(value: string): Uint8Array | null {
  if (value.length === 0 || value.length % 4 === 1) return null;

  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of value) {
    const digit = BASE64URL_LOOKUP.get(character);
    if (digit === undefined) return null;
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }

  // Reject non-canonical trailing bits so one label set has exactly one
  // accepted header spelling.
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) return null;
  return new Uint8Array(bytes);
}

/**
 * Encode a validated map as the request header value. Returns `null` for an
 * empty or invalid map so the caller can omit the header entirely.
 */
export function encodeSessionMetadataHeader(input: unknown): string | null {
  const normalized = normalizeSessionMetadata(input);
  if (!normalized.ok || Object.keys(normalized.value).length === 0) return null;

  const bytes = new TextEncoder().encode(JSON.stringify(normalized.value));
  const encoded = encodeBase64Url(bytes);
  return encoded.length <= SESSION_METADATA_LIMITS.maxHeaderLength ? encoded : null;
}

/**
 * Decode the request header. A missing header is accepted for older clients;
 * a present but malformed header is rejected without reflection.
 */
export function decodeSessionMetadataHeader(value: string | null): SessionMetadataHeaderResult {
  if (value === null) return { status: 'absent' };
  if (
    value.length === 0 ||
    value.length > SESSION_METADATA_LIMITS.maxHeaderLength ||
    value !== value.trim()
  ) {
    return { status: 'invalid' };
  }

  const bytes = decodeBase64Url(value);
  if (bytes === null) return { status: 'invalid' };

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { status: 'invalid' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: 'invalid' };
  }

  const normalized = normalizeSessionMetadata(parsed);
  if (!normalized.ok || Object.keys(normalized.value).length === 0) {
    return { status: 'invalid' };
  }

  // Require the exact canonical encoding the embed produces, so an alternate
  // JSON spelling cannot create a second representation of the same labels.
  if (encodeSessionMetadataHeader(normalized.value) !== value) return { status: 'invalid' };

  return { status: 'ok', value: normalized.value };
}
