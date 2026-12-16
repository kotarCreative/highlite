import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import {
  EMBED_METADATA_MAX_ENTRIES,
  EMBED_METADATA_MAX_TEXT_LENGTH,
  EMBED_METADATA_MAX_VALUE_LENGTH,
  isValidPublicKey,
  matchingSiteOrigins,
  normalizeEmbedOrigin,
  normalizeRequestOrigin,
  normalizeSiteOriginPattern,
  parseEmbedMetadataText,
  validateEmbedMetadata,
  type EmbedPolicyResult,
} from '../convex/captures/embedPolicy';
import { normalizeMetadata, normalizeWebsiteOrigin } from '../convex/lib/validation';
import {
  isSupportedPortalOrigin,
  normalizeHttpOrigin,
  parseEmbedMetadata,
  sanitizeEmbedMetadata,
} from '../src/lib/embed';

const KEY = `pk_${'p'.repeat(24)}`;

function failureCode(result: EmbedPolicyResult<unknown>): string {
  expect(result.ok).toBe(false);
  return result.ok ? 'ok' : result.code;
}

function convexErrorCode(callback: () => unknown): string | undefined {
  try {
    callback();
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return (error as { data?: { code?: string } }).data?.code;
  }
  throw new Error('Expected the adapter to throw');
}

describe('shared embed origin policy', () => {
  it('canonicalizes registered HTTPS and loopback development origins', () => {
    expect(normalizeEmbedOrigin('HTTPS://Site.Example:443/')).toEqual({
      ok: true,
      value: 'https://site.example',
    });

    for (const origin of [
      'https://example.com',
      'http://localhost:5173',
      'http://app.localhost:5173',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
    ]) {
      expect(normalizeEmbedOrigin(origin)).toEqual({ ok: true, value: origin });
    }
  });

  it('rejects non-registerable origin shapes', () => {
    for (const origin of [
      'http://example.com',
      'https://example.com/path',
      'https://example.com?query=1',
      'https://example.com#fragment',
      'https://user:password@example.com',
      'https://*.example.com',
      'https://app.*.example.com',
      'ftp://example.com',
      ' https://example.com',
      '',
      'not a url',
    ]) {
      expect(normalizeEmbedOrigin(origin).ok).toBe(false);
    }
  });

  it('accepts HTTPS direct subdomain wildcards only for site configuration', () => {
    expect(normalizeSiteOriginPattern('HTTPS://*.Example.COM:443/')).toEqual({
      ok: true,
      value: 'https://*.example.com',
    });
    expect(normalizeSiteOriginPattern('https://*.example.com:8443')).toEqual({
      ok: true,
      value: 'https://*.example.com:8443',
    });
    expect(normalizeSiteOriginPattern('https://app.example.com')).toEqual({
      ok: true,
      value: 'https://app.example.com',
    });

    for (const origin of [
      'http://*.example.com',
      'https://*.*.example.com',
      'https://app.*.example.com',
      'https://*.com',
      'https://*',
      'https://*.localhost',
      'https://*.127.0.0.1',
      'https://*.example.com/path',
      'https://user@*.example.com',
    ]) {
      expect(failureCode(normalizeSiteOriginPattern(origin))).toBe('invalid_origin');
    }

    expect(matchingSiteOrigins('https://app.example.com')).toEqual([
      'https://app.example.com',
      'https://*.example.com',
    ]);
    expect(matchingSiteOrigins('https://a.b.example.com')).toEqual([
      'https://a.b.example.com',
      'https://*.b.example.com',
    ]);
    expect(matchingSiteOrigins('https://example.com')).toEqual(['https://example.com']);
    expect(matchingSiteOrigins('https://*.example.com')).toEqual([]);
  });

  it('keeps the public request origin permissive enough for the documented null result', () => {
    expect(normalizeRequestOrigin(' https://SITE.example:443/ ')).toEqual({
      ok: true,
      value: 'https://site.example',
    });

    // A browser may legitimately send a plain-HTTP origin that cannot be a
    // registered embed; the backend still returns `null` for it.
    expect(normalizeRequestOrigin('http://example.com')).toEqual({
      ok: true,
      value: 'http://example.com',
    });

    for (const origin of [
      'https://example.com/path',
      'https://example.com?query=1',
      'https://example.com#fragment',
      'https://user:password@example.com',
      'https://*.example.com',
      'javascript:alert(1)',
      'null',
      '',
    ]) {
      expect(failureCode(normalizeRequestOrigin(origin))).toBe('invalid_origin');
    }
  });

  it('validates the publishable key shape', () => {
    expect(isValidPublicKey(KEY)).toBe(true);
    expect(isValidPublicKey(`pk_${'a'.repeat(20)}`)).toBe(true);
    expect(isValidPublicKey(`pk_${'a'.repeat(64)}`)).toBe(true);
    expect(isValidPublicKey('pk_short')).toBe(false);
    expect(isValidPublicKey(`${KEY}!`)).toBe(false);
    expect(isValidPublicKey('not-a-key')).toBe(false);
  });
});

describe('shared embed metadata policy', () => {
  it('parses the portal one-per-line format and splits at the first equals sign', () => {
    expect(
      parseEmbedMetadataText(`
        plan=pro

          source = demo = extra
        empty=
      `),
    ).toEqual({
      ok: true,
      value: { plan: 'pro', source: 'demo = extra', empty: '' },
    });
  });

  it('rejects line syntax, duplicate keys, and reserved keys', () => {
    expect(failureCode(parseEmbedMetadataText('missing-separator'))).toBe('invalid_metadata');
    expect(failureCode(parseEmbedMetadataText('plan=pro\nplan=team'))).toBe('invalid_metadata');
    expect(failureCode(parseEmbedMetadataText('__proto__=x'))).toBe('invalid_metadata');
    expect(failureCode(parseEmbedMetadataText('constructor=x'))).toBe('invalid_metadata');
    expect(failureCode(parseEmbedMetadataText('prototype=x'))).toBe('invalid_metadata');
  });

  it('enforces every shared bound for text and object input', () => {
    const tooMany = Array.from(
      { length: EMBED_METADATA_MAX_ENTRIES + 1 },
      (_, index) => `key${index}=value`,
    ).join('\n');
    expect(failureCode(parseEmbedMetadataText(tooMany))).toBe('invalid_metadata');

    expect(
      failureCode(
        parseEmbedMetadataText(`plan=${'x'.repeat(EMBED_METADATA_MAX_VALUE_LENGTH + 1)}`),
      ),
    ).toBe('invalid_metadata');

    const oversized = Array.from(
      { length: EMBED_METADATA_MAX_ENTRIES },
      (_, index) => `key${index}=${'x'.repeat(EMBED_METADATA_MAX_VALUE_LENGTH)}`,
    ).join('\n');
    expect(failureCode(parseEmbedMetadataText(oversized))).toBe('invalid_metadata');

    expect(
      failureCode(parseEmbedMetadataText(`note=${'x'.repeat(EMBED_METADATA_MAX_TEXT_LENGTH)}`)),
    ).toBe('invalid_metadata');

    const tooManyObject = Object.fromEntries(
      Array.from({ length: EMBED_METADATA_MAX_ENTRIES + 1 }, (_, index) => [`k${index}`, 'v']),
    );
    expect(failureCode(validateEmbedMetadata(tooManyObject))).toBe('invalid_metadata');

    const oversizedObject = Object.fromEntries(
      Array.from({ length: EMBED_METADATA_MAX_ENTRIES }, (_, index) => [
        `key${index}`,
        'x'.repeat(EMBED_METADATA_MAX_VALUE_LENGTH),
      ]),
    );
    expect(failureCode(validateEmbedMetadata(oversizedObject))).toBe('invalid_metadata');
    expect(failureCode(validateEmbedMetadata({ key: 'value', other: 42 }))).toBe(
      'invalid_metadata',
    );
    expect(failureCode(validateEmbedMetadata(['key=value']))).toBe('invalid_metadata');
    expect(failureCode(validateEmbedMetadata(null))).toBe('invalid_metadata');
  });

  it('copies metadata without prototype writes', () => {
    const parsed = parseEmbedMetadataText('hasOwnProperty=still-a-string');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.value).toEqual({ hasOwnProperty: 'still-a-string' });
    expect(Object.getPrototypeOf(parsed.value)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    expect(validateEmbedMetadata(JSON.parse('{"__proto__":"value"}')).ok).toBe(false);
  });
});

describe('embed policy adapters', () => {
  it('backs the backend normalizers with the shared policy', () => {
    expect(normalizeWebsiteOrigin('HTTPS://Example.com/')).toBe('https://example.com');
    expect(normalizeWebsiteOrigin('HTTPS://*.Example.com/')).toBe('https://*.example.com');
    expect(convexErrorCode(() => normalizeWebsiteOrigin('http://example.com'))).toBe(
      'invalid_origin',
    );
    expect(normalizeMetadata({ 'tenant.id': '42' })).toEqual({ 'tenant.id': '42' });
    expect(convexErrorCode(() => normalizeMetadata({ constructor: 'value' }))).toBe(
      'invalid_metadata',
    );
  });

  it('keeps the public request adapter and the configured-origin adapter distinct', () => {
    expect(normalizeHttpOrigin(' http://example.com ')).toBe('http://example.com');
    expect(normalizeEmbedOrigin('http://example.com').ok).toBe(false);

    expect(isSupportedPortalOrigin('https://portal.example.com')).toBe(true);
    expect(isSupportedPortalOrigin(' https://portal.example.com ')).toBe(true);
    expect(isSupportedPortalOrigin('http://localhost:3000')).toBe(true);
    expect(isSupportedPortalOrigin('http://portal.example.com')).toBe(false);
    expect(isSupportedPortalOrigin('https://*.example.com')).toBe(false);
  });

  it('keeps the browser metadata adapters on the same rules', () => {
    expect(parseEmbedMetadata('plan=pro')).toEqual({ plan: 'pro' });
    expect(() => parseEmbedMetadata('plan=pro\nplan=team')).toThrow(/duplicated/);
    expect(() => parseEmbedMetadata('constructor=x')).toThrow(/reserved/);
    expect(sanitizeEmbedMetadata({ constructor: 'x' })).toBeNull();
    expect(sanitizeEmbedMetadata({ plan: 'pro' })).toEqual({ plan: 'pro' });
  });
});
