/**
 * Embed configuration policy shared by the Convex backend, the portal, the
 * public config route, and the bundled embed runtime.
 *
 * This module is intentionally dependency-free: no Convex, DOM, framework, or
 * Node imports. It lives under `convex/` because the Convex bundler only
 * supports modules rooted there; the browser/Worker bundles import the same
 * file. Every function returns a typed result instead of throwing, so each
 * adapter can translate failures into its own error type:
 *
 * - `convex/lib/validation.ts` -> structured `appError` / ConvexError
 * - `src/lib/embed.ts` -> thrown `Error` for form input, `null` for untrusted
 *   JSON, or a `null` origin for the public request route.
 *
 * The rules here are security policy. Do not duplicate these bounds or URL
 * rules in components, the route, or the embed runtime.
 */

export const EMBED_ORIGIN_MAX_LENGTH = 2_048;
export const EMBED_NAME_MAX_LENGTH = 80;
export const EMBED_METADATA_MAX_ENTRIES = 20;
export const EMBED_METADATA_MAX_KEY_LENGTH = 64;
export const EMBED_METADATA_MAX_VALUE_LENGTH = 512;
export const EMBED_METADATA_MAX_BYTES = 4_096;
export const EMBED_METADATA_MAX_TEXT_LENGTH = 16_384;

export const EMBED_PUBLIC_KEY_PATTERN = /^pk_[A-Za-z0-9_-]{20,64}$/;
export const EMBED_METADATA_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export type EmbedPolicyErrorCode = 'invalid_origin' | 'invalid_metadata';

export type EmbedPolicyResult<T, Code extends EmbedPolicyErrorCode = EmbedPolicyErrorCode> =
  | { ok: true; value: T }
  | { ok: false; code: Code; message: string };

type OriginResult = EmbedPolicyResult<string, 'invalid_origin'>;
type MetadataResult = EmbedPolicyResult<Record<string, string>, 'invalid_metadata'>;

const RESERVED_METADATA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function originFailure(message: string): OriginResult {
  return { ok: false, code: 'invalid_origin', message };
}

function metadataFailure(message: string): MetadataResult {
  return { ok: false, code: 'invalid_metadata', message };
}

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

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

function parseBareOrigin(input: string, strict: boolean): OriginResult {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return originFailure('Enter a valid website origin.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return originFailure('Only http and https website origins are supported.');
  }
  if (url.username !== '' || url.password !== '') {
    return originFailure('The website origin must not include credentials.');
  }
  if (url.hostname.includes('*')) {
    return originFailure('Use a concrete website origin.');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return originFailure(
      'Use only the website origin (no path, query, or fragment), such as https://example.com.',
    );
  }
  if (strict && url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    return originFailure(
      'Plain HTTP is only allowed for localhost development origins. Use HTTPS elsewhere.',
    );
  }

  const origin = url.origin;
  if (origin === 'null') {
    return originFailure('Enter a valid website origin.');
  }

  // Store the parser's canonical form even if the caller typed a different
  // scheme case, an explicit default port, or a trailing slash.
  return { ok: true, value: origin };
}

/**
 * Normalize a concrete embed host or portal origin.
 *
 * Exact origins only: HTTPS anywhere, plain HTTP only for loopback
 * development, and no paths, queries, fragments, credentials, wildcards, or
 * surrounding whitespace. The returned value is the canonical `URL.origin`.
 */
export function normalizeEmbedOrigin(input: string): OriginResult {
  if (input.length === 0 || input.length > EMBED_ORIGIN_MAX_LENGTH) {
    return originFailure('Enter a website origin, such as https://example.com.');
  }
  if (input !== input.trim()) {
    return originFailure('The website origin must not contain surrounding whitespace.');
  }

  return parseBareOrigin(input, true);
}

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isWildcardDomain(hostname: string): boolean {
  return (
    hostname.length <= 253 &&
    hostname.includes('.') &&
    !isLoopbackHostname(hostname) &&
    !/\.\d+$/.test(hostname) &&
    hostname.split('.').every((label) => DNS_LABEL.test(label))
  );
}

/** Normalize a stored site rule: an exact origin or one leftmost HTTPS DNS label. */
export function normalizeSiteOriginPattern(input: string): OriginResult {
  if (!input.includes('*')) {
    return normalizeEmbedOrigin(input);
  }

  // Substitute only the leading wildcard before URL parsing. Require a bare
  // authority up front so parsing cannot normalize away paths or credentials.
  const authority = /^https:\/\/\*\.([^*\s/@\\?#]+)\/?$/i.exec(input)?.[1];
  if (input.length <= EMBED_ORIGIN_MAX_LENGTH && input === input.trim() && authority) {
    const concrete = normalizeEmbedOrigin(`https://x.${authority}`);
    if (concrete.ok) {
      const { hostname, host } = new URL(concrete.value);
      if (
        hostname.startsWith('x.') &&
        hostname.length <= 253 &&
        isWildcardDomain(hostname.slice(2))
      ) {
        return { ok: true, value: `https://*.${host.slice(2)}` };
      }
    }
  }
  return originFailure(
    'Use a wildcard only for direct HTTPS subdomains, such as https://*.example.com.',
  );
}

/** The at most two stored rules that can match a concrete allowed request origin. */
export function matchingSiteOrigins(input: string): string[] {
  const origin = normalizeEmbedOrigin(input);
  if (!origin.ok) {
    return [];
  }
  const { protocol, hostname, host } = new URL(origin.value);
  const dot = hostname.indexOf('.');
  if (
    protocol === 'https:' &&
    dot > 0 &&
    hostname.length <= 253 &&
    DNS_LABEL.test(hostname.slice(0, dot)) &&
    isWildcardDomain(hostname.slice(dot + 1))
  ) {
    return [origin.value, `https://*.${host.slice(dot + 1)}`];
  }
  return [origin.value];
}

/**
 * Normalize a browser-supplied public bootstrap origin (`Origin` header or
 * same-origin request URL).
 *
 * This is deliberately more permissive than {@link normalizeEmbedOrigin}: a
 * browser may send any absolute http(s) origin, including a non-loopback plain
 * HTTP one, and the backend still has to return the documented `null` for a
 * valid origin that matches no embed. The value is still constrained to a bare
 * origin so it can never be concatenated into an unsafe URL.
 */
export function normalizeRequestOrigin(input: string): OriginResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return originFailure('A valid request origin is required.');
  }

  return parseBareOrigin(trimmed, false);
}

/** Opaque publishable key. Not an auth token and not a database ID. */
export function isValidPublicKey(value: string): boolean {
  return EMBED_PUBLIC_KEY_PATTERN.test(value);
}

function defineMetadataValue(target: Record<string, string>, key: string, value: string): void {
  // Keys are validated, but defining the property explicitly also keeps a
  // future allowlist change from turning `__proto__` into a prototype write.
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function metadataByteLength(metadata: Record<string, string>): number {
  return new TextEncoder().encode(JSON.stringify(metadata)).byteLength;
}

function buildMetadata(entries: Array<[string, unknown]>): MetadataResult {
  if (entries.length > EMBED_METADATA_MAX_ENTRIES) {
    return metadataFailure(`Metadata can contain at most ${EMBED_METADATA_MAX_ENTRIES} entries.`);
  }

  const metadata: Record<string, string> = {};
  const seen = new Set<string>();

  for (const [key, rawValue] of entries) {
    if (
      key.length === 0 ||
      key.length > EMBED_METADATA_MAX_KEY_LENGTH ||
      !EMBED_METADATA_KEY_PATTERN.test(key)
    ) {
      return metadataFailure(
        'Metadata keys must start with a letter or number and contain only letters, numbers, dots, dashes, and underscores.',
      );
    }
    if (RESERVED_METADATA_KEYS.has(key)) {
      return metadataFailure(`Metadata key "${key}" is reserved.`);
    }
    if (typeof rawValue !== 'string') {
      return metadataFailure('Metadata values must be strings.');
    }
    if (rawValue.length > EMBED_METADATA_MAX_VALUE_LENGTH) {
      return metadataFailure(
        `Metadata value for "${key}" is too long (maximum ${EMBED_METADATA_MAX_VALUE_LENGTH} characters).`,
      );
    }
    if (hasDisallowedControlCharacters(rawValue)) {
      return metadataFailure('Metadata values must not contain control characters.');
    }
    if (seen.has(key)) {
      return metadataFailure(`Metadata key "${key}" is duplicated.`);
    }

    seen.add(key);
    defineMetadataValue(metadata, key, rawValue);
  }

  if (metadataByteLength(metadata) > EMBED_METADATA_MAX_BYTES) {
    return metadataFailure(
      `Metadata must be at most ${EMBED_METADATA_MAX_BYTES} bytes when serialized.`,
    );
  }

  return { ok: true, value: metadata };
}

/**
 * Validate and copy the public metadata map. Everything here is returned to
 * unauthenticated browsers for the matching origin, so it is deliberately
 * small, flat, and string-only.
 */
export function validateEmbedMetadata(input: unknown): MetadataResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return metadataFailure('Metadata must be an object of string values.');
  }

  return buildMetadata(Object.entries(input));
}

/**
 * Parse the portal's one-entry-per-line metadata format.
 *
 * `key=value` is split at the first `=`, so values may contain additional
 * equals signs. Blank lines are ignored; everything else must be valid.
 */
export function parseEmbedMetadataText(text: string): MetadataResult {
  if (text.length > EMBED_METADATA_MAX_TEXT_LENGTH) {
    return metadataFailure('Metadata text is too large.');
  }

  const entries: Array<[string, unknown]> = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const separator = line.indexOf('=');
    if (separator < 0) {
      return metadataFailure(`Metadata line "${line}" must use key=value.`);
    }

    entries.push([line.slice(0, separator).trim(), line.slice(separator + 1).trim()]);
  }

  return buildMetadata(entries);
}
