import {
  EMBED_NAME_MAX_LENGTH,
  normalizeEmbedOrigin,
  validateEmbedMetadata,
} from '../captures/embedPolicy';
import { appError } from './errors';

/**
 * Convex adapters for the shared embed policy in `./embedPolicy.ts`. The
 * exported names stay backend-specific for existing callers; the rules and
 * bounds live in the dependency-free policy module.
 */
export const MAX_EMBEDS_PER_WORKSPACE = 100;
export const MAX_EMBED_NAME_LENGTH = EMBED_NAME_MAX_LENGTH;

export {
  EMBED_METADATA_MAX_BYTES as MAX_METADATA_BYTES,
  EMBED_METADATA_MAX_ENTRIES as MAX_METADATA_ENTRIES,
  EMBED_METADATA_MAX_KEY_LENGTH as MAX_METADATA_KEY_LENGTH,
  EMBED_METADATA_MAX_VALUE_LENGTH as MAX_METADATA_VALUE_LENGTH,
  EMBED_ORIGIN_MAX_LENGTH as MAX_ORIGIN_LENGTH,
  EMBED_PUBLIC_KEY_PATTERN as PUBLIC_KEY_PATTERN,
  isValidPublicKey,
} from '../captures/embedPolicy';

function hasDisallowedControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Normalize a browser `Origin` value and enforce the embed origin policy:
 * HTTPS anywhere, plain HTTP only for loopback development origins.
 *
 * The returned value is the canonical `URL.origin` that gets stored and later
 * compared exactly by the public bootstrap query.
 */
export function normalizeWebsiteOrigin(input: string): string {
  const result = normalizeEmbedOrigin(input);
  if (!result.ok) {
    return appError(result.code, result.message);
  }
  return result.value;
}

/** Variant for the public query: malformed or unsupported input is "no config". */
export function tryNormalizeWebsiteOrigin(input: string): string | null {
  const result = normalizeEmbedOrigin(input);
  return result.ok ? result.value : null;
}

export function normalizeEmbedName(input: string): string {
  const name = input.trim();
  if (name.length === 0) {
    return appError('invalid_name', 'Enter a label for this embed.');
  }
  if (name.length > MAX_EMBED_NAME_LENGTH) {
    return appError(
      'invalid_name',
      `Embed labels must be at most ${MAX_EMBED_NAME_LENGTH} characters.`,
    );
  }
  if (hasDisallowedControlCharacters(name)) {
    return appError('invalid_name', 'Embed labels must not contain control characters.');
  }
  return name;
}

/**
 * Validate and copy the public metadata map. Everything here is returned to
 * unauthenticated browsers for the matching origin, so it is deliberately
 * small, flat, and string-only.
 */
export function normalizeMetadata(input: Record<string, string>): Record<string, string> {
  const result = validateEmbedMetadata(input);
  if (!result.ok) {
    return appError(result.code, result.message);
  }
  return result.value;
}

/** Opaque publishable key. Not an auth token and not a database ID. */
export function generatePublicKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `pk_${encoded}`;
}
