/**
 * Shared browser-embed helpers.
 *
 * This module is intentionally dependency-free and framework-free so the same
 * rules are used by the portal configuration UI, the public HTTP route, and the
 * bundled `embed/v2.js` runtime. Origin, metadata, and public-key policy lives
 * in `convex/lib/embedPolicy.ts`; this file adapts it to browser-friendly
 * return values and thrown/`null` errors.
 */

import { parseCaptureCapability } from '../../convex/lib/capturePolicy';
import {
  isValidPublicKey,
  normalizeEmbedOrigin,
  normalizeRequestOrigin,
  parseEmbedMetadataText,
  validateEmbedMetadata,
} from '../../convex/lib/embedPolicy';
import {
  EMBED_UPLOAD_ENDPOINT_ATTRIBUTE,
  EMBED_UPLOAD_PATH,
  EMBED_UPLOAD_TOKEN_ATTRIBUTE,
  parseEmbedUploadEndpoint,
} from './embed-upload';

export {
  EMBED_METADATA_KEY_PATTERN,
  EMBED_METADATA_MAX_BYTES,
  EMBED_METADATA_MAX_ENTRIES,
  EMBED_METADATA_MAX_KEY_LENGTH,
  EMBED_METADATA_MAX_TEXT_LENGTH,
  EMBED_METADATA_MAX_VALUE_LENGTH,
  EMBED_PUBLIC_KEY_PATTERN,
} from '../../convex/lib/embedPolicy';

/** The portal embed runtime. It records raw source and uploads only on Stop & upload. */
export const EMBED_SCRIPT_PATH = '/embed/v2.js';
export const EMBED_COMPILER_WASM_PATH = '/embed/compiler-v2.wasm';
export const EMBED_CONFIG_PATH = '/api/embed-config';
export const EMBED_MICROPHONE_ATTRIBUTE = 'data-highlite-microphone';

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

/**
 * Escape one value for a double-quoted HTML attribute in the generated tag.
 * Exported so the snippet's escaping policy is exercised directly, including
 * values that would otherwise close the attribute or the script element.
 */
export function escapeEmbedSnippetAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Derive the only supported upload endpoint from the public Convex `.site`
 * origin used by this deployment. The operator configures that origin once in
 * `VITE_CONVEX_SITE_URL`, so the snippet never has to guess or accept an
 * alternate route.
 */
export function createEmbedUploadEndpoint(convexSiteUrl: string): string {
  const origin = normalizePortalOrigin(convexSiteUrl);
  const endpoint = parseEmbedUploadEndpoint(`${origin}${EMBED_UPLOAD_PATH}`);
  if (!endpoint) {
    throw new Error('The upload endpoint must be the exact Convex site /api/capture-upload URL.');
  }
  return endpoint.endpoint;
}

/**
 * Build the conventional script-tag snippet used by the portal's install tab.
 * The runtime reads `data-highlite-key` and derives the portal origin from the
 * script `src`; raw-source upload is the only capture path, so the exact upload
 * endpoint and this site's capability are always part of the tag.
 *
 * `uploadEndpoint` must be the exact `<Convex site origin>/api/capture-upload`
 * URL, and `installToken` must be the `s1_...` capability minted for this public
 * key and origin. Both are validated here; a missing, alternate, foreign, or
 * malformed value throws instead of generating a tag that would fall back to
 * another mode or fail after the user records.
 */
export function createEmbedSnippet(
  portalOrigin: string,
  publicKey: string,
  uploadEndpoint: string,
  installToken: string,
  options: { microphone?: boolean } = {},
): string {
  const origin = normalizePortalOrigin(portalOrigin);
  const key = publicKey.trim();
  if (!isValidEmbedPublicKey(key)) {
    throw new Error('Public key must be a publishable Highlite key such as "pk_...".');
  }

  const upload = parseEmbedUploadEndpoint(uploadEndpoint);
  if (!upload) {
    throw new Error('Upload endpoint must be the exact Convex site /api/capture-upload URL.');
  }

  const token = installToken;
  const capability = parseCaptureCapability(token);
  if (capability === null || capability.publicKey !== key) {
    throw new Error('This site does not have a usable upload capability.');
  }

  const src = `${origin}${EMBED_SCRIPT_PATH}`;
  const microphone = options.microphone === true ? ` ${EMBED_MICROPHONE_ATTRIBUTE}="true"` : '';
  return `<script defer src="${escapeEmbedSnippetAttribute(src)}" data-highlite-key="${escapeEmbedSnippetAttribute(key)}" ${EMBED_UPLOAD_ENDPOINT_ATTRIBUTE}="${escapeEmbedSnippetAttribute(upload.endpoint)}" ${EMBED_UPLOAD_TOKEN_ATTRIBUTE}="${escapeEmbedSnippetAttribute(token)}"${microphone}></script>`;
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
