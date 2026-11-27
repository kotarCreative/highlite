/**
 * Shared browser-embed helpers.
 *
 * This module is intentionally dependency-free and framework-free so the same
 * rules are used by the portal configuration UI, the public HTTP route, and the
 * bundled `embed/v2.js` runtime. Origin, metadata, and public-key policy lives
 * in `convex/lib/embedPolicy.ts`; this file adapts it to browser-friendly
 * return values and thrown/`null` errors.
 */

import {
  isValidPublicKey,
  normalizeEmbedOrigin,
  normalizeRequestOrigin,
  parseEmbedMetadataText,
  validateEmbedMetadata,
} from '../../convex/lib/embedPolicy';

export {
  EMBED_METADATA_KEY_PATTERN,
  EMBED_METADATA_MAX_BYTES,
  EMBED_METADATA_MAX_ENTRIES,
  EMBED_METADATA_MAX_KEY_LENGTH,
  EMBED_METADATA_MAX_TEXT_LENGTH,
  EMBED_METADATA_MAX_VALUE_LENGTH,
  EMBED_PUBLIC_KEY_PATTERN,
} from '../../convex/lib/embedPolicy';

/** New snippets use v2, the on-device compiled runtime. */
export const EMBED_SCRIPT_PATH = '/embed/v2.js';
/** Installed sites keep loading the raw-export v1 runtime from this path. */
export const EMBED_V1_SCRIPT_PATH = '/embed/v1.js';
export const EMBED_COMPILER_WASM_PATH = '/embed/compiler-v2.wasm';
export const EMBED_CONFIG_PATH = '/api/embed-config';

/**
 * Embed metadata is public: it is returned to unauthenticated browsers for the
 * exact configured origin and is placed in the exported capture. Never put API
 * keys, relay tokens, passwords, webhook secrets, or user data here.
 */
export interface EmbedConfig {
  metadata: Record<string, string>;
}

export function isValidEmbedPublicKey(value: string): boolean {
  return isValidPublicKey(value);
}

/**
 * Normalize a browser-supplied public request origin. This is the permissive
 * side of the shared policy: any absolute http(s) origin is accepted so the
 * route can still return the documented `null` for a valid but unmatched
 * origin. Registered and portal origins use the stricter
 * {@link isSupportedPortalOrigin} / `createEmbedSnippet` path.
 */
export function normalizeHttpOrigin(value: string): string | null {
  const result = normalizeRequestOrigin(value);
  return result.ok ? result.value : null;
}

/** Whether this origin can serve an embed script to an HTTPS host page. */
export function isSupportedPortalOrigin(value: string): boolean {
  return normalizeEmbedOrigin(value.trim()).ok;
}

export function normalizePortalOrigin(value: string): string {
  const result = normalizeEmbedOrigin(value.trim());
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.value;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Build the conventional script-tag snippet used by the portal's install tab.
 * The runtime reads `data-highlite-key` and derives the portal origin from the
 * script `src`, so generated sites never need to know about the portal API.
 */
export function createEmbedSnippet(portalOrigin: string, publicKey: string): string {
  const origin = normalizePortalOrigin(portalOrigin);
  const key = publicKey.trim();
  if (!isValidEmbedPublicKey(key)) {
    throw new Error('Public key must be a publishable Highlite key such as "pk_...".');
  }

  const src = `${origin}${EMBED_SCRIPT_PATH}`;
  return `<script defer src="${escapeAttribute(src)}" data-highlite-key="${escapeAttribute(key)}"></script>`;
}

export function buildEmbedConfigUrl(portalOrigin: string, publicKey: string): string {
  const origin = normalizePortalOrigin(portalOrigin);
  if (!isValidEmbedPublicKey(publicKey)) {
    throw new Error('A valid embed public key is required.');
  }
  return `${origin}${EMBED_CONFIG_PATH}?key=${encodeURIComponent(publicKey)}`;
}

/**
 * Parse the portal's one-entry-per-line metadata format.
 *
 * `key=value` is split at the first `=`, so values may contain additional
 * equals signs. Blank lines are ignored; everything else must be valid.
 */
export function parseEmbedMetadata(text: string): Record<string, string> {
  if (typeof text !== 'string') throw new TypeError('Metadata text must be a string.');
  const result = parseEmbedMetadataText(text);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.value;
}

/**
 * Validate metadata that came from the backend or a JSON response. Returns
 * `null` instead of throwing so a malformed response cannot break the embed.
 */
export function sanitizeEmbedMetadata(value: unknown): Record<string, string> | null {
  const result = validateEmbedMetadata(value);
  return result.ok ? result.value : null;
}

/** Accept either `null` or `{ metadata }` from the public config route. */
export function parseEmbedConfigResponse(value: unknown): EmbedConfig | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  if (!('metadata' in value)) return null;

  const metadata = sanitizeEmbedMetadata((value as { metadata?: unknown }).metadata);
  return metadata ? { metadata } : null;
}

/**
 * Stable one-entry-per-line `key=value` form for the portal's metadata editor.
 * This is a presentation helper only: the embed runtime passes the validated map
 * to the SDK's `metadata(scope, values)` API instead of encoding it here.
 */
export function serializeEmbedMetadata(metadata: Record<string, string>): string {
  return Object.keys(metadata)
    .sort()
    .map((key) => `${key}=${metadata[key]}`)
    .join('\n');
}
