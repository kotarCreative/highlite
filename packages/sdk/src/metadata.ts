/**
 * Bounded, lossless session metadata.
 *
 * The public `context(scope, value)` API intentionally normalizes scalar context for
 * readability. Metadata cannot use that path: values must round-trip exactly, including
 * whitespace, `=` and characters outside printable ASCII. The encoding matches the
 * portal's legacy `%XXXX` context chunk format, so existing readers can still recover
 * values from `scope` context events grouped by the key before the first `=`.
 *
 * That legacy reader concatenates every chunk it sees for a key, so a scope/key pair can
 * only be written once per session. `MetadataWriter` enforces that invariant atomically;
 * disjoint keys and scopes remain available.
 */

/**
 * SDK wire limits. They bound one `metadata()` write so the legacy context chunk
 * reader stays safe; they are not a policy. The portal's embed policy must fit
 * inside these values (it currently mirrors them).
 */
export const METADATA_LIMITS = Object.freeze({
  maxEntries: 20,
  maxKeyLength: 64,
  maxValueLength: 512,
  maxSerializedBytes: 4_096,
  maxScopeLength: 160,
  /** Keep each context event below the SDK's 160-character scalar excerpt limit. */
  contextChunkLength: 140,
});

/** Same key grammar as the portal: start alphanumeric, then letters/numbers/._- */
export const METADATA_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface MetadataEntry {
  key: string;
  value: string;
}

export class MetadataValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MetadataValidationError';
  }
}

function hasDisallowedControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isMetadataRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.prototype.toString.call(value) === '[object Object]'
  );
}

/**
 * Validate a scope label before recording anything. The label is trimmed like other
 * bounded context scopes but never collapsed or truncated.
 */
export function normalizeMetadataScope(scope: string): string {
  if (typeof scope !== 'string') {
    throw new MetadataValidationError('Metadata scope must be a string.');
  }
  const normalized = scope.trim();
  if (!normalized) {
    throw new MetadataValidationError('Metadata scope must not be empty.');
  }
  if (normalized.length > METADATA_LIMITS.maxScopeLength) {
    throw new MetadataValidationError(
      `Metadata scope is too long (maximum ${METADATA_LIMITS.maxScopeLength} characters).`,
    );
  }
  if (hasDisallowedControlCharacters(normalized)) {
    throw new MetadataValidationError('Metadata scope must not contain control characters.');
  }
  return normalized;
}

/**
 * Validate and copy a metadata map. The whole map is checked before the caller records
 * anything, so invalid input can never leave a partial set of context events behind.
 */
export function validateMetadata(values: Readonly<Record<string, string>>): MetadataEntry[] {
  if (!isMetadataRecord(values)) {
    throw new MetadataValidationError('Metadata must be an object of string values.');
  }

  const entries = Object.entries(values);
  if (entries.length > METADATA_LIMITS.maxEntries) {
    throw new MetadataValidationError(
      `Metadata can contain at most ${METADATA_LIMITS.maxEntries} entries.`,
    );
  }

  const serialized: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of entries) {
    if (
      key.length === 0 ||
      key.length > METADATA_LIMITS.maxKeyLength ||
      !METADATA_KEY_PATTERN.test(key)
    ) {
      throw new MetadataValidationError(
        'Metadata keys must start with a letter or number and contain only letters, numbers, dots, dashes, and underscores.',
      );
    }
    if (RESERVED_KEYS.has(key)) {
      throw new MetadataValidationError(`Metadata key "${key}" is reserved.`);
    }
    if (typeof value !== 'string') {
      throw new MetadataValidationError('Metadata values must be strings.');
    }
    if (value.length > METADATA_LIMITS.maxValueLength) {
      throw new MetadataValidationError(
        `Metadata value for "${key}" is too long (maximum ${METADATA_LIMITS.maxValueLength} characters).`,
      );
    }
    if (hasDisallowedControlCharacters(value)) {
      throw new MetadataValidationError('Metadata values must not contain control characters.');
    }
    if (seen.has(key)) {
      throw new MetadataValidationError(`Metadata key "${key}" is duplicated.`);
    }
    seen.add(key);
    // Define explicitly so a future grammar change cannot turn a key into a prototype write.
    Object.defineProperty(serialized, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  const bytes = new TextEncoder().encode(JSON.stringify(serialized)).byteLength;
  if (bytes > METADATA_LIMITS.maxSerializedBytes) {
    throw new MetadataValidationError(
      `Metadata must be at most ${METADATA_LIMITS.maxSerializedBytes} bytes when serialized.`,
    );
  }

  return entries.map(([key, value]) => ({ key, value }));
}

/**
 * Reversible scalar encoding for metadata values. Printable ASCII except `%` is kept;
 * whitespace, `%`, non-ASCII and lone surrogate code units become `%XXXX`.
 */
export function encodeMetadataValue(value: string): string {
  let encoded = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0x21 && code <= 0x7e && code !== 0x25) {
      encoded += value[index];
    } else {
      encoded += `%${code.toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return encoded;
}

/** Decode one concatenated chunk sequence written by `MetadataWriter`. */
export function decodeMetadataValue(value: string): string {
  let decoded = '';
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '%' && index + 4 < value.length) {
      const hex = value.slice(index + 1, index + 5);
      if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
        decoded += String.fromCharCode(Number.parseInt(hex, 16));
        index += 4;
        continue;
      }
    }
    decoded += value[index];
  }
  return decoded;
}

function claimKey(scope: string, key: string): string {
  // Length-prefixed so scopes and keys cannot run together into the same claim.
  return `${scope.length}:${scope}${key}`;
}

/**
 * Session-scoped metadata writer.
 *
 * Writes validated metadata as legacy-compatible context events:
 *
 *   key=<encoded-part>
 *
 * Chunks for one key are emitted in order and concatenate back to the encoded value, so
 * `=` and multiple entries remain unambiguous. The whole batch is validated and checked
 * against already-written scope/key pairs before anything is written: invalid or
 * duplicate input throws `MetadataValidationError` and leaves no partial set or claim.
 */
export class MetadataWriter {
  readonly #written = new Set<string>();

  record(
    scope: string,
    values: Readonly<Record<string, string>>,
    write: (scope: string, value: string) => void,
    beforeWrite?: () => void,
  ): void {
    const normalizedScope = normalizeMetadataScope(scope);
    const entries = validateMetadata(values);

    // Reject the entire batch when any key was already written for this scope, so a
    // retry with disjoint keys still succeeds and the wire never sees two values that
    // the legacy reader would concatenate.
    for (const { key } of entries) {
      if (this.#written.has(claimKey(normalizedScope, key))) {
        throw new MetadataValidationError(
          `Metadata key "${key}" is already set for scope "${normalizedScope}"; each scope/key can be written once per session.`,
        );
      }
    }

    // Runs only after the batch is known to be valid and unused, so held interactions
    // are flushed just before the metadata events without reordering on failure.
    beforeWrite?.();

    for (const { key, value } of entries) {
      // Claim before writing: if the writer fails midway, the key must stay claimed so
      // a later call cannot append to the partially written chunk sequence.
      this.#written.add(claimKey(normalizedScope, key));
      const encoded = encodeMetadataValue(value);
      const chunkSize = Math.max(1, METADATA_LIMITS.contextChunkLength - key.length - 1);
      for (let offset = 0; offset < encoded.length || offset === 0; offset += chunkSize) {
        write(normalizedScope, `${key}=${encoded.slice(offset, offset + chunkSize)}`);
      }
    }
  }

  /** Start a new capture session; previously written scope/key pairs become available. */
  reset(): void {
    this.#written.clear();
  }
}
