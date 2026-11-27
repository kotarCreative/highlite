import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHighlite } from '@highlite/sdk';
import {
  EMBED_METADATA_MAX_BYTES,
  EMBED_METADATA_MAX_ENTRIES,
  EMBED_METADATA_MAX_KEY_LENGTH,
  EMBED_METADATA_MAX_VALUE_LENGTH,
  EMBED_SCRIPT_PATH,
  EMBED_V1_SCRIPT_PATH,
  buildEmbedConfigUrl,
  createEmbedSnippet,
  isSupportedPortalOrigin,
  parseEmbedConfigResponse,
  parseEmbedMetadata,
  sanitizeEmbedMetadata,
  serializeEmbedMetadata,
} from '../src/lib/embed';

const KEY = `pk_${'a'.repeat(24)}`;

function stubSdkBrowser(): void {
  vi.stubGlobal('location', {
    pathname: '/page',
    href: 'https://embed.example.com/page',
    origin: 'https://embed.example.com',
  });
  vi.stubGlobal('document', {
    title: 'Embed test',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    innerWidth: 1_280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('navigator', { userAgent: 'HighliteTest/1.0' });
}

describe('createEmbedSnippet', () => {
  it('defaults new snippets to v2 while keeping the installed v1 path served', () => {
    expect(EMBED_SCRIPT_PATH).toBe('/embed/v2.js');
    expect(EMBED_V1_SCRIPT_PATH).toBe('/embed/v1.js');
  });

  it('builds the conventional deferred script tag', () => {
    expect(createEmbedSnippet('https://portal.example.com', KEY)).toBe(
      `<script defer src="https://portal.example.com/embed/v2.js" data-highlite-key="${KEY}"></script>`,
    );
  });

  it('normalizes a trailing slash and preserves a loopback port', () => {
    expect(createEmbedSnippet('http://localhost:3000/', KEY)).toBe(
      `<script defer src="http://localhost:3000/embed/v2.js" data-highlite-key="${KEY}"></script>`,
    );
  });

  it('rejects plain HTTP portal origins that are not loopback', () => {
    for (const origin of [
      'http://192.168.1.10:3000',
      'http://portal.example.com',
      'http://10.0.0.5',
    ]) {
      expect(() => createEmbedSnippet(origin, KEY)).toThrow(/HTTPS/);
      expect(() => buildEmbedConfigUrl(origin, KEY)).toThrow(/HTTPS/);
    }
  });

  it('rejects origins that are not bare http(s) origins', () => {
    expect(() => createEmbedSnippet('javascript:alert(1)', KEY)).toThrow();
    expect(() => createEmbedSnippet('https://user:pass@example.com', KEY)).toThrow();
    expect(() => createEmbedSnippet('https://example.com/path', KEY)).toThrow();
    expect(() => createEmbedSnippet('https://example.com?x=1', KEY)).toThrow();
    expect(() => createEmbedSnippet('', KEY)).toThrow();
  });

  it('rejects publishable keys that do not match the backend contract', () => {
    expect(() => createEmbedSnippet('https://portal.example.com', 'not-a-key')).toThrow();
    expect(() => createEmbedSnippet('https://portal.example.com', 'pk_short')).toThrow();
    expect(() => createEmbedSnippet('https://portal.example.com', `${KEY}!`)).toThrow();
  });
});

describe('isSupportedPortalOrigin', () => {
  it('accepts HTTPS and loopback HTTP origins', () => {
    for (const origin of [
      'https://portal.example.com',
      'http://localhost:3000',
      'http://app.localhost:3000',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
    ]) {
      expect(isSupportedPortalOrigin(origin)).toBe(true);
    }
  });

  it('rejects plain HTTP network origins and malformed values', () => {
    for (const origin of [
      'http://192.168.1.10:3000',
      'http://portal.example.com',
      'not a url',
      'https://portal.example.com/path',
      '',
    ]) {
      expect(isSupportedPortalOrigin(origin)).toBe(false);
    }
  });
});

describe('parseEmbedMetadata', () => {
  it('parses one key=value entry per line with trimming', () => {
    expect(
      parseEmbedMetadata(`
        plan=pro

          source = demo = extra
        empty=
      `),
    ).toEqual({ plan: 'pro', source: 'demo = extra', empty: '' });
  });

  it('accepts dotted and dashed metadata keys used by the backend', () => {
    expect(parseEmbedMetadata('tenant.id=42\nfeature-flag=on\nrelease_2=beta')).toEqual({
      'tenant.id': '42',
      'feature-flag': 'on',
      release_2: 'beta',
    });
  });

  it('rejects malformed lines, duplicate keys, and reserved keys', () => {
    expect(() => parseEmbedMetadata('missing-separator')).toThrow();
    expect(() => parseEmbedMetadata('plan=pro\nplan=team')).toThrow(/duplicated/);
    expect(() => parseEmbedMetadata('__proto__=x')).toThrow();
    expect(() => parseEmbedMetadata('constructor=x')).toThrow(/reserved/);
    expect(() => parseEmbedMetadata('prototype=x')).toThrow(/reserved/);
  });

  it('accepts a maximum-length value containing equals signs', () => {
    const value = `a=b ${'x'.repeat(508)}`;
    expect(value).toHaveLength(EMBED_METADATA_MAX_VALUE_LENGTH);
    expect(parseEmbedMetadata(`note=${value}`)).toEqual({ note: value });
  });

  it('rejects unsafe key characters and control characters in values', () => {
    expect(() => parseEmbedMetadata('bad key=value')).toThrow();
    expect(() => parseEmbedMetadata('plan=pro\u0007')).toThrow(/control/);
  });

  it('enforces count, value length, and serialized size bounds', () => {
    const tooMany = Array.from(
      { length: EMBED_METADATA_MAX_ENTRIES + 1 },
      (_, index) => `key${index}=value`,
    ).join('\n');
    expect(() => parseEmbedMetadata(tooMany)).toThrow(/at most/);

    expect(() =>
      parseEmbedMetadata(`plan=${'x'.repeat(EMBED_METADATA_MAX_VALUE_LENGTH + 1)}`),
    ).toThrow(/too long/);

    const oversized = Array.from(
      { length: EMBED_METADATA_MAX_ENTRIES },
      (_, index) => `key${index}=${'x'.repeat(EMBED_METADATA_MAX_VALUE_LENGTH)}`,
    ).join('\n');
    expect(() => parseEmbedMetadata(oversized)).toThrow(/bytes/);
  });

  it('does not mutate object prototypes', () => {
    const parsed = parseEmbedMetadata('hasOwnProperty=still-a-string');
    expect(parsed).toEqual({ hasOwnProperty: 'still-a-string' });
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('sanitizeEmbedMetadata', () => {
  it('accepts backend-shaped metadata and rejects unsafe shapes', () => {
    expect(sanitizeEmbedMetadata({ 'tenant.id': '42', plan: 'pro' })).toEqual({
      'tenant.id': '42',
      plan: 'pro',
    });
    expect(sanitizeEmbedMetadata({ plan: 42 })).toBeNull();
    expect(sanitizeEmbedMetadata({ 'bad key': 'x' })).toBeNull();
    expect(sanitizeEmbedMetadata({ constructor: 'x' })).toBeNull();
    expect(sanitizeEmbedMetadata(['plan=pro'])).toBeNull();
    expect(sanitizeEmbedMetadata(null)).toBeNull();
  });
});

describe('parseEmbedConfigResponse', () => {
  it('accepts null or a metadata object', () => {
    expect(parseEmbedConfigResponse(null)).toBeNull();
    expect(parseEmbedConfigResponse({ metadata: { plan: 'pro' } })).toEqual({
      metadata: { plan: 'pro' },
    });
    expect(parseEmbedConfigResponse({ metadata: { 'bad key': 'x' } })).toBeNull();
    expect(parseEmbedConfigResponse({ name: 'No metadata' })).toBeNull();
  });
});

describe('serializeEmbedMetadata', () => {
  it('writes stable key=value lines for scalar SDK context', () => {
    expect(serializeEmbedMetadata({ z: 'last', a: 'first=yes' })).toBe('a=first=yes\nz=last');
  });
});

describe('SDK metadata contract bridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('accepts portal-max metadata through the SDK public metadata interface', async () => {
    stubSdkBrowser();

    // One portal-valid map at the key/value length bounds.
    const maxKey = 'k'.repeat(EMBED_METADATA_MAX_KEY_LENGTH);
    const maxValue = 'x'.repeat(EMBED_METADATA_MAX_VALUE_LENGTH);
    const perEntryMax = { [maxKey]: maxValue };
    expect(sanitizeEmbedMetadata(perEntryMax)).toEqual(perEntryMax);
    await recordSdkMetadata(perEntryMax);

    // Another portal-valid map at the entry-count bound and close to the byte bound.
    const maxEntries = Object.fromEntries(
      Array.from({ length: EMBED_METADATA_MAX_ENTRIES }, (_, index) => [
        `k${index}`,
        'x'.repeat(196),
      ]),
    );
    expect(Object.keys(maxEntries)).toHaveLength(EMBED_METADATA_MAX_ENTRIES);
    expect(sanitizeEmbedMetadata(maxEntries)).toEqual(maxEntries);
    expect(serializedBytes(maxEntries)).toBeLessThanOrEqual(EMBED_METADATA_MAX_BYTES);
    await recordSdkMetadata(maxEntries);
  });
});

async function recordSdkMetadata(values: Record<string, string>): Promise<void> {
  const controller = createHighlite({
    ui: 'headless',
    capture: { microphone: false, frames: 'none', interactions: false },
  });

  try {
    await controller.start();
    expect(() => controller.metadata('embed', values)).not.toThrow();
  } finally {
    await controller.destroy();
  }
}

function serializedBytes(value: Record<string, string>): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
