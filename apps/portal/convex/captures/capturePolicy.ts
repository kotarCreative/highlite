/**
 * Pure policy for the opt-in first-pilot raw-source upload.
 *
 * This module reads no environment variables, database rows, or request state,
 * so the HTTP edge adapter, Convex functions, and tests share one owner for
 * the byte cap, queue bound, expiry, token, and identifier rules.
 *
 * The intake stores one raw SDK ZIP temporarily. It does not parse or inflate
 * the archive, compile evidence, transcribe audio, or expose a storage URL.
 */

import { isValidPublicKey, normalizeEmbedOrigin } from './embedPolicy';

/** Hard byte ceiling for one raw source ZIP, enforced while streaming. */
export const CAPTURE_MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

/** Maximum live slots (reserved + queued) for one workspace. */
export const CAPTURE_QUEUE_LIMIT = 20;

/**
 * Bounded scan for processor discovery. The live cap is 20, but skipping a few
 * malformed legacy/corrupt rows must not hide the valid rows behind them.
 */
export const CAPTURE_CLAIM_SCAN_LIMIT = CAPTURE_QUEUE_LIMIT * 5;

/** Temporary retention for a queued raw source and its stored file. */
export const CAPTURE_SOURCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long a reserved slot survives while its Blob is stored and finalized.
 * The reservation is created only after the request body is read, so this
 * covers the storage/finalize round-trip, not the browser upload itself.
 */
export const CAPTURE_RESERVATION_TTL_MS = 2 * 60 * 1000;

/** Browser-visible ingest and server-only processor tokens are base64url. */
export const CAPTURE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,}$/;

/**
 * Per-job processor lease. A claim is atomic and short-lived: while it is live
 * another claim skips the row. A source read or outcome must present the
 * current token while that lease is still live; an expired token is stale even
 * if no later claim has replaced it yet.
 */
export const CAPTURE_CLAIM_LEASE_MS = 60 * 60 * 1000;
export const CAPTURE_CLAIM_TOKEN_PATTERN = /^clm_[A-Za-z0-9_-]{20,64}$/;
export const CAPTURE_CLAIM_HEADER = 'X-Highlite-Processor-Lease';
export const CAPTURE_CLAIM_HEADER_LOWER = CAPTURE_CLAIM_HEADER.toLowerCase();

/**
 * Persisted transient retry policy. Only an explicit retry report increments
 * `processorRetryCount`; a lost acknowledgement or an expired lease does not.
 * The first explicit failure waits one base interval and each later one
 * doubles it up to the cap. At the finite retry ceiling the row becomes a
 * terminal `failed` instead of retrying forever.
 */
export const CAPTURE_RETRY_BASE_MS = 15 * 1000;
export const CAPTURE_RETRY_MAX_MS = 60 * 60 * 1000;
export const CAPTURE_MAX_TRANSIENT_RETRIES = 5;

export type CaptureRetryClass = 'source' | 'asr' | 'artifact' | 'internal';

export function captureRetryDelayMs(attempts: number): number {
  const bounded = Math.min(Math.max(Math.trunc(attempts), 1), 12);
  return Math.min(CAPTURE_RETRY_MAX_MS, CAPTURE_RETRY_BASE_MS * 2 ** (bounded - 1));
}

export function isCaptureRetryClass(value: string): value is CaptureRetryClass {
  return value === 'source' || value === 'asr' || value === 'artifact' || value === 'internal';
}

/**
 * Versioned site-capability token format: `s1_<publicKey>_<mac>`.
 *
 * The public key may itself contain `_`, so the parser does not split on the
 * first underscore. The MAC is a fixed 43-character unpadded base64url
 * HMAC-SHA256 value; the 43 characters before it are the key, and the
 * character before those is the separator.
 */
export const CAPTURE_CAPABILITY_VERSION = 's1';
export const CAPTURE_CAPABILITY_MAC_LENGTH = 43;
const CAPTURE_CAPABILITY_MAC_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type CaptureCapabilityToken = {
  publicKey: string;
  mac: string;
};

/**
 * Strict, canonical parser for a site-scoped upload capability. The opaque
 * public key and fixed-length MAC make this unambiguous even when the key
 * contains underscores. A value that is not exactly one capability is
 * rejected; it is not trimmed or repaired.
 */
export function parseCaptureCapability(value: string): CaptureCapabilityToken | null {
  const prefix = `${CAPTURE_CAPABILITY_VERSION}_`;
  if (!value.startsWith(prefix)) {
    return null;
  }

  const macStart = value.length - CAPTURE_CAPABILITY_MAC_LENGTH;
  if (macStart <= prefix.length + 1) {
    return null;
  }
  if (value[macStart - 1] !== '_') {
    return null;
  }

  const publicKey = value.slice(prefix.length, macStart - 1);
  const mac = value.slice(macStart);
  if (!isValidPublicKey(publicKey) || !CAPTURE_CAPABILITY_MAC_PATTERN.test(mac)) {
    return null;
  }

  return { publicKey, mac };
}

export function isCaptureCapabilityToken(value: string): boolean {
  return parseCaptureCapability(value) !== null;
}

/** Idempotency key sent as `X-Highlite-Upload-Id`; normalized to lowercase. */
export const CAPTURE_UPLOAD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Opaque session ID returned to the browser and used by the processor route. */
export const CAPTURE_SESSION_ID_PATTERN = /^cap_[A-Za-z0-9_-]{20,64}$/;

/**
 * Matches the tenant helper's safe Better Auth organization ID shape. The pin
 * is a Better Auth organization ID, never a workspace document ID or label.
 */
export const CAPTURE_ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;

/** Maximum expired rows removed by one cron cleanup invocation. */
export const CAPTURE_CLEANUP_BATCH = 100;

export function isCaptureToken(value: string): boolean {
  return CAPTURE_TOKEN_PATTERN.test(value);
}

export function isCaptureOrgId(value: string): boolean {
  return CAPTURE_ORG_ID_PATTERN.test(value);
}

export function isCaptureUploadId(value: string): boolean {
  return CAPTURE_UPLOAD_ID_PATTERN.test(value);
}

export function isCaptureSessionId(value: string): boolean {
  return CAPTURE_SESSION_ID_PATTERN.test(value);
}

export function isCaptureClaimToken(value: string): boolean {
  return CAPTURE_CLAIM_TOKEN_PATTERN.test(value);
}

/**
 * Normalize the configured exact browser Origin. The existing embed origin
 * policy owns HTTPS/loopback rules, bare-origin shape, and canonicalization.
 */
export function normalizeCaptureOrigin(input: string): string | null {
  const result = normalizeEmbedOrigin(input);
  return result.ok ? result.value : null;
}

/** Parse an exact `Bearer` credential without accepting extra whitespace. */
export function readBearerToken(header: string | null): string | null {
  if (header === null) {
    return null;
  }
  const match = /^Bearer[ ]+([^\s]+)$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * Compare two secrets without exiting early on the first differing character.
 * The length check still exists; this is a defensive comparison, not a claim
 * of cryptographic constant time across every runtime.
 */
export function safeEqual(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    difference |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return difference === 0;
}

/** Generate an opaque session ID. It is not a Better Auth or workspace ID. */
export function newCaptureSessionId(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `cap_${encoded}`;
}

/** Mint the opaque bearer for one processor claim. It is never browser-visible. */
export function newCaptureClaimToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `clm_${encoded}`;
}
