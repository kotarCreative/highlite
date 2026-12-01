import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHighlite } from '@highlite/sdk';
import {
  EMBED_METADATA_MAX_BYTES,
  EMBED_METADATA_MAX_ENTRIES,
  EMBED_METADATA_MAX_KEY_LENGTH,
  EMBED_METADATA_MAX_VALUE_LENGTH,
  EMBED_SCRIPT_PATH,
  buildEmbedConfigUrl,
  createEmbedSnippet,
  createEmbedUploadEndpoint,
  escapeEmbedSnippetAttribute,
  isSupportedPortalOrigin,
  parseEmbedConfigResponse,
  parseEmbedMetadata,
  sanitizeEmbedMetadata,
  serializeEmbedMetadata,
} from '../src/lib/embed';

const KEY = `pk_${'a'.repeat(24)}`;
const TOKEN = `s1_${KEY}_${'A'.repeat(43)}`;
const CONVEX_SITE = 'https://project.convex.site';
const UPLOAD_ENDPOINT = 'https://project.convex.site/api/capture-upload';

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
  it('points new snippets at the v2 runtime', () => {
    expect(EMBED_SCRIPT_PATH).toBe('/embed/v2.js');
  });

  it('carries the required raw-source upload attributes and no alternate mode', () => {
    const snippet = createEmbedSnippet('https://portal.example.com', KEY, UPLOAD_ENDPOINT, TOKEN);

    expect(snippet).toBe(
      `<script defer src="https://portal.example.com/embed/v2.js" data-highlite-key="${KEY}" data-highlite-upload-endpoint="${UPLOAD_ENDPOINT}" data-highlite-upload-token="${TOKEN}"></script>`,
    );
    expect(snippet).toContain('data-highlite-upload-endpoint=');
    expect(snippet).toContain('data-highlite-upload-token=');
    expect(snippet).not.toContain('data-highlite-relay-endpoint');
    expect(snippet).not.toContain('data-highlite-relay-token');
  });

  it('normalizes a trailing slash and preserves a loopback port', () => {
    expect(
      createEmbedSnippet(
        'http://localhost:3000/',
        KEY,
        'http://127.0.0.1:3211/api/capture-upload',
        TOKEN,
      ),
    ).toBe(
      `<script defer src="http://localhost:3000/embed/v2.js" data-highlite-key="${KEY}" data-highlite-upload-endpoint="http://127.0.0.1:3211/api/capture-upload" data-highlite-upload-token="${TOKEN}"></script>`,
    );
  });

  it('opts into microphone permissions only when requested for the snippet', () => {
    const args = ['https://portal.example.com', KEY, UPLOAD_ENDPOINT, TOKEN] as const;
    expect(createEmbedSnippet(...args, { microphone: false })).not.toContain(
      'data-highlite-microphone',
    );
    expect(createEmbedSnippet(...args, { microphone: true })).toBe(
      createEmbedSnippet(...args).replace(
        '></script>',
        ' data-highlite-microphone="true"></script>',
      ),
    );
  });

  it('requires an exact upload endpoint instead of falling back to another mode', () => {
    for (const endpoint of [
      '',
      'https://project.convex.site/',
      'https://project.convex.site/api/other',
      'https://project.convex.site/api/capture-upload/',
      'https://project.convex.site/api/capture-upload?token=secret',
      'http://project.convex.site/api/capture-upload',
      'not a url',
    ]) {
      expect(() => createEmbedSnippet('https://portal.example.com', KEY, endpoint, TOKEN)).toThrow(
        /upload endpoint/i,
      );
    }
  });

  it('rejects plain HTTP portal origins that are not loopback', () => {
    for (const origin of [
      'http://192.168.1.10:3000',
      'http://portal.example.com',
      'http://10.0.0.5',
    ]) {
      expect(() => createEmbedSnippet(origin, KEY, UPLOAD_ENDPOINT, TOKEN)).toThrow(/HTTPS/);
      expect(() => buildEmbedConfigUrl(origin, KEY)).toThrow(/HTTPS/);
    }
  });

  it('rejects origins that are not bare http(s) origins', () => {
    for (const origin of [
      'javascript:alert(1)',
      'https://user:pass@example.com',
      'https://example.com/path',
      'https://example.com?x=1',
      'https://portal.example.com"><script>',
      '',
    ]) {
      expect(() => createEmbedSnippet(origin, KEY, UPLOAD_ENDPOINT, TOKEN)).toThrow();
    }
  });

  it('rejects a foreign, stale, or placeholder upload capability', () => {
    const otherKey = `pk_${'b'.repeat(24)}`;
    const longerKey = `${KEY}_suffix`;
    for (const token of [
      'REPLACE_WITH_YOUR_INGEST_TOKEN',
      'A'.repeat(64),
      `${TOKEN}!`,
      `s1_${otherKey}_${'A'.repeat(43)}`,
      `s1_${longerKey}_${'A'.repeat(43)}`,
      `s1_${KEY}_${'A'.repeat(42)}`,
      `s1_${KEY}_${'A'.repeat(43)} `,
    ]) {
      expect(() =>
        createEmbedSnippet('https://portal.example.com', KEY, UPLOAD_ENDPOINT, token),
      ).toThrow(/capability/i);
    }
  });

  it('rejects publishable keys that do not match the backend contract', () => {
    expect(() =>
      createEmbedSnippet('https://portal.example.com', 'not-a-key', UPLOAD_ENDPOINT, TOKEN),
    ).toThrow();
    expect(() =>
      createEmbedSnippet('https://portal.example.com', 'pk_short', UPLOAD_ENDPOINT, TOKEN),
    ).toThrow();
    expect(() =>
      createEmbedSnippet('https://portal.example.com', `${KEY}!`, UPLOAD_ENDPOINT, TOKEN),
    ).toThrow();
    expect(() =>
      createEmbedSnippet('https://portal.example.com', `${KEY}"><script>`, UPLOAD_ENDPOINT, TOKEN),
    ).toThrow();
  });
});

describe('createEmbedUploadEndpoint', () => {
  it('derives the exact endpoint from the public Convex site origin', () => {
    expect(createEmbedUploadEndpoint(CONVEX_SITE)).toBe(UPLOAD_ENDPOINT);
    expect(createEmbedUploadEndpoint('https://project.convex.site:443/')).toBe(UPLOAD_ENDPOINT);
    expect(createEmbedUploadEndpoint('http://127.0.0.1:3211')).toBe(
      'http://127.0.0.1:3211/api/capture-upload',
    );
  });

  it('rejects values that are not a bare supported origin', () => {
    for (const siteUrl of [
      'http://project.convex.site',
      'https://project.convex.site/path',
      'https://project.convex.site?x=1',
      'https://user:pass@project.convex.site',
      'https://*.convex.site',
      '',
    ]) {
      expect(() => createEmbedUploadEndpoint(siteUrl)).toThrow();
    }
  });
});

describe('escapeEmbedSnippetAttribute', () => {
  it('escapes characters that could close an attribute or script element', () => {
    expect(escapeEmbedSnippetAttribute('"><script>&</script>')).toBe(
      '&quot;&gt;&lt;script&gt;&amp;&lt;/script&gt;',
    );
  });

  it('leaves ordinary origins, keys, and endpoints unchanged', () => {
    for (const value of ['https://portal.example.com', KEY, UPLOAD_ENDPOINT, TOKEN]) {
      expect(escapeEmbedSnippetAttribute(value)).toBe(value);
    }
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
