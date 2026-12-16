import {
  CAPTURE_CAPABILITY_VERSION,
  isCaptureOrgId,
  parseCaptureCapability,
  safeEqual,
} from './capturePolicy';
import { isValidPublicKey, normalizeSiteOriginPattern } from './embedPolicy';

/**
 * Derive and verify the browser-visible upload capability for one registered
 * site.
 *
 * The capability is never a deployment-wide ingest token. It is an HMAC-SHA256
 * over the site's opaque public key, its canonical registered origin rule, and its
 * Better Auth organization, using a separate server-only deployment key. That
 * makes it distinct per site/origin rule, lets the portal issue the snippet
 * without any per-site setup, and makes a removed site's old snippet
 * fail immediately: the server resolves the site before it verifies anything,
 * and a removed row is no longer a site.
 *
 * `HIGHLITE_CAPTURE_SIGNING_SECRET` is the only signing input. It must never be
 * the browser capability, the processor token, a relay token, or a Better Auth
 * credential. This module is pure apart from Web Crypto so the HTTP action, the
 * admin query, and tests share one implementation.
 */

export const CAPTURE_SIGNING_SECRET_MIN_LENGTH = 43;
export const CAPTURE_SIGNING_SECRET_MAX_LENGTH = 256;
export const CAPTURE_SIGNING_SECRET_PATTERN = /^[A-Za-z0-9_-]{43,256}$/;

/**
 * Domain separator for this capability family. Changing it invalidates every
 * existing site token; a version bump belongs in the token prefix instead.
 */
const CAPTURE_CAPABILITY_DOMAIN = 'highlite.capture-upload.v1';

type CaptureCapabilityInput = {
  publicKey: string;
  origin: string;
  orgId: string;
};

export function isValidCaptureSigningSecret(value: string): boolean {
  return (
    value.length >= CAPTURE_SIGNING_SECRET_MIN_LENGTH &&
    value.length <= CAPTURE_SIGNING_SECRET_MAX_LENGTH &&
    CAPTURE_SIGNING_SECRET_PATTERN.test(value)
  );
}

function canonicalOrigin(value: string): string | null {
  const result = normalizeSiteOriginPattern(value);
  return result.ok ? result.value : null;
}

function isValidInput(input: CaptureCapabilityInput): boolean {
  return (
    isValidPublicKey(input.publicKey) &&
    isCaptureOrgId(input.orgId) &&
    canonicalOrigin(input.origin) === input.origin
  );
}

function capabilityMaterial(input: CaptureCapabilityInput): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    [CAPTURE_CAPABILITY_DOMAIN, input.publicKey, input.origin, input.orgId].join('\n'),
  );
}

function base64url(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function computeMac(signingSecret: string, input: CaptureCapabilityInput): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(signingSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, capabilityMaterial(input));
  return base64url(new Uint8Array(signature));
}

/**
 * Mint the complete `s1_<publicKey>_<mac>` capability for one registered site.
 *
 * Returns `null` when the site fields or signing key are not usable, so an
 * admin list can leave the snippet unavailable instead of emitting a broken
 * or deployment-wide token.
 */
export async function createCaptureCapability(
  signingSecret: string,
  input: CaptureCapabilityInput,
): Promise<string | null> {
  if (!isValidCaptureSigningSecret(signingSecret) || !isValidInput(input)) {
    return null;
  }

  const mac = await computeMac(signingSecret, input);
  return `${CAPTURE_CAPABILITY_VERSION}_${input.publicKey}_${mac}`;
}

/**
 * Verify a capability against the server-resolved site. The caller must have
 * matched the concrete origin to the site row first; this function never
 * chooses a site, origin, or organization from the token.
 */
export async function verifyCaptureCapability(
  signingSecret: string,
  token: string,
  input: CaptureCapabilityInput,
): Promise<boolean> {
  if (!isValidCaptureSigningSecret(signingSecret) || !isValidInput(input)) {
    return false;
  }

  const parsed = parseCaptureCapability(token);
  if (parsed === null || parsed.publicKey !== input.publicKey) {
    return false;
  }

  const expectedMac = await computeMac(signingSecret, input);
  return safeEqual(parsed.mac, expectedMac);
}
