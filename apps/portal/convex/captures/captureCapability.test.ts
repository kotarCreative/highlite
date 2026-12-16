import { describe, expect, test } from 'vitest';

import {
  CAPTURE_SIGNING_SECRET_MAX_LENGTH,
  CAPTURE_SIGNING_SECRET_MIN_LENGTH,
  createCaptureCapability,
  isValidCaptureSigningSecret,
  verifyCaptureCapability,
} from './captureCapability';
import {
  CAPTURE_CAPABILITY_MAC_LENGTH,
  isCaptureCapabilityToken,
  parseCaptureCapability,
} from './capturePolicy';

const SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyz';
const OTHER_SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyZ';
const KEY = `pk_${'a'.repeat(24)}`;
const KEY_WITH_UNDERSCORES = `pk_site_a_b_c_${'d'.repeat(20)}`;
const ORIGIN = 'https://embed.example.test';
const ORG = 'org_capture';

async function mint(
  options: Partial<{ secret: string; publicKey: string; origin: string; orgId: string }> = {},
): Promise<string> {
  const token = await createCaptureCapability(options.secret ?? SECRET, {
    publicKey: options.publicKey ?? KEY,
    origin: options.origin ?? ORIGIN,
    orgId: options.orgId ?? ORG,
  });
  if (token === null) {
    throw new Error('expected a capability');
  }
  return token;
}

describe('capture capability format', () => {
  test('is stable for the same site and secret', async () => {
    expect(await mint()).toBe(await mint());
  });

  test('is distinct per public key, exact origin, and organization', async () => {
    const base = await mint();
    const otherKey = await mint({ publicKey: `pk_${'b'.repeat(24)}` });
    const otherOrigin = await mint({ origin: 'https://other.example.test' });
    const otherOrg = await mint({ orgId: 'org_other' });
    const otherSecret = await mint({ secret: OTHER_SECRET });

    expect(new Set([base, otherKey, otherOrigin, otherOrg, otherSecret]).size).toBe(5);
  });

  test('canonicalizes and binds an HTTPS wildcard site pattern', async () => {
    const token = await mint({ origin: 'https://*.example.com' });
    expect(
      await verifyCaptureCapability(SECRET, token, {
        publicKey: KEY,
        origin: 'https://*.example.com',
        orgId: ORG,
      }),
    ).toBe(true);
    expect(
      await verifyCaptureCapability(SECRET, token, {
        publicKey: KEY,
        origin: 'https://app.example.com',
        orgId: ORG,
      }),
    ).toBe(false);
    expect(
      await createCaptureCapability(SECRET, {
        publicKey: KEY,
        origin: 'http://*.example.com',
        orgId: ORG,
      }),
    ).toBeNull();
  });

  test('has the strict versioned shape and a fixed 43-character MAC', async () => {
    const token = await mint();
    expect(token).toMatch(/^s1_pk_[A-Za-z0-9_-]{20,64}_[A-Za-z0-9_-]{43}$/);
    expect(token.startsWith(`s1_${KEY}_`)).toBe(true);

    const parsed = parseCaptureCapability(token);
    expect(parsed?.publicKey).toBe(KEY);
    expect(parsed?.mac).toHaveLength(CAPTURE_CAPABILITY_MAC_LENGTH);
    expect(isCaptureCapabilityToken(token)).toBe(true);
    expect(token).not.toContain(SECRET);
  });

  test('parses a key that itself contains underscores', async () => {
    const token = await mint({ publicKey: KEY_WITH_UNDERSCORES });
    const parsed = parseCaptureCapability(token);
    expect(parsed?.publicKey).toBe(KEY_WITH_UNDERSCORES);
    expect(
      await verifyCaptureCapability(SECRET, token, {
        publicKey: KEY_WITH_UNDERSCORES,
        origin: ORIGIN,
        orgId: ORG,
      }),
    ).toBe(true);
  });

  test('rejects placeholders, old tokens, extra characters, and malformed MACs', async () => {
    const token = await mint();
    for (const value of [
      '',
      'REPLACE_WITH_YOUR_INGEST_TOKEN',
      'A'.repeat(64),
      token.slice(0, -1),
      `${token}A`,
      `${token} `,
      ` ${token}`,
      `${token}=`,
      `s1_${KEY}_${'A'.repeat(42)}`,
      `s1_${KEY}_${'A'.repeat(44)}`,
      `s2_${KEY}_${'A'.repeat(43)}`,
      `s1_pk_short_${'A'.repeat(43)}`,
      token.replace('s1_', 'S1_'),
    ]) {
      expect(parseCaptureCapability(value)).toBeNull();
      expect(isCaptureCapabilityToken(value)).toBe(false);
    }
  });
});

describe('capture capability verification', () => {
  test('accepts only the exact key, origin, organization, and secret', async () => {
    const token = await mint();

    expect(
      await verifyCaptureCapability(SECRET, token, {
        publicKey: KEY,
        origin: ORIGIN,
        orgId: ORG,
      }),
    ).toBe(true);

    for (const input of [
      { publicKey: `pk_${'b'.repeat(24)}`, origin: ORIGIN, orgId: ORG },
      { publicKey: KEY, origin: 'https://other.example.test', orgId: ORG },
      { publicKey: KEY, origin: ORIGIN, orgId: 'org_other' },
    ]) {
      expect(await verifyCaptureCapability(SECRET, token, input)).toBe(false);
    }
    expect(
      await verifyCaptureCapability(OTHER_SECRET, token, {
        publicKey: KEY,
        origin: ORIGIN,
        orgId: ORG,
      }),
    ).toBe(false);
  });

  test('rejects a token whose key is changed but whose MAC is kept', async () => {
    const token = await mint();
    const parsed = parseCaptureCapability(token)!;
    const otherKey = `pk_${'b'.repeat(24)}`;
    const tampered = token.replace(parsed.publicKey, otherKey);

    expect(
      await verifyCaptureCapability(SECRET, tampered, {
        publicKey: otherKey,
        origin: ORIGIN,
        orgId: ORG,
      }),
    ).toBe(false);
  });
});

describe('capture signing secret policy', () => {
  test('requires at least 43 URL-safe characters and a bounded maximum', () => {
    expect(isValidCaptureSigningSecret(SECRET)).toBe(true);
    expect(isValidCaptureSigningSecret('A'.repeat(CAPTURE_SIGNING_SECRET_MIN_LENGTH))).toBe(true);
    expect(isValidCaptureSigningSecret('A'.repeat(CAPTURE_SIGNING_SECRET_MAX_LENGTH))).toBe(true);

    for (const value of [
      '',
      'short',
      'A'.repeat(CAPTURE_SIGNING_SECRET_MIN_LENGTH - 1),
      `${'A'.repeat(43)}=`,
      `${'A'.repeat(43)}+`,
      `${'A'.repeat(43)}/`,
      ` ${'A'.repeat(43)}`,
      `${'A'.repeat(43)} `,
      'A'.repeat(CAPTURE_SIGNING_SECRET_MAX_LENGTH + 1),
      'é'.repeat(43),
    ]) {
      expect(isValidCaptureSigningSecret(value)).toBe(false);
    }
  });

  test('never mints with a missing or malformed site or secret', async () => {
    for (const input of [
      { secret: 'short', publicKey: KEY, origin: ORIGIN, orgId: ORG },
      { secret: SECRET, publicKey: 'not-a-key', origin: ORIGIN, orgId: ORG },
      { secret: SECRET, publicKey: KEY, origin: 'http://example.com', orgId: ORG },
      { secret: SECRET, publicKey: KEY, origin: ORIGIN, orgId: '' },
    ]) {
      expect(
        await createCaptureCapability(input.secret, {
          publicKey: input.publicKey,
          origin: input.origin,
          orgId: input.orgId,
        }),
      ).toBeNull();
    }
  });
});
