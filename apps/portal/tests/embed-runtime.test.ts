import { describe, expect, it, vi } from 'vitest';
import type { HighliteController, HighliteOptions } from '@highlite/sdk';
import { EMBED_METADATA_MAX_VALUE_LENGTH } from '../src/lib/embed';
import {
  bindEmbedSession,
  bootstrapEmbed,
  createEmbedCaptureOptions,
  decodeEmbedContextValue,
  encodeEmbedContextValue,
  fetchEmbedConfig,
  readEmbedMicrophoneOptIn,
  readEmbedPortalOrigin,
  readEmbedScriptKey,
  recordEmbedMetadata,
} from '../src/lib/embed-runtime';

const KEY = `pk_${'c'.repeat(24)}`;

type Handler = (...args: unknown[]) => void;

function createFakeController(options: { rejectObjects?: boolean } = {}) {
  const listeners = new Map<string, Set<Handler>>();
  const contexts: Array<{ scope: string; value: unknown }> = [];
  const exportMock = vi.fn(async () => new Blob(['zip']));

  const controller = {
    context(scope: string, value: unknown) {
      contexts.push({ scope, value });
      if (options.rejectObjects && typeof value !== 'string') {
        throw new TypeError('The SDK context value must be a string.');
      }
    },
    on(event: string, handler: Handler) {
      const set = listeners.get(event) ?? new Set<Handler>();
      set.add(handler);
      listeners.set(event, set);
      return controller;
    },
    off(event: string, handler: Handler) {
      listeners.get(event)?.delete(handler);
      return controller;
    },
    export: exportMock,
  };

  return {
    controller: controller as unknown as HighliteController,
    contexts,
    exportMock,
    emit(event: string, payload?: unknown) {
      for (const handler of listeners.get(event) ?? []) handler(payload);
      return listeners.get(event)?.size ?? 0;
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

describe('recordEmbedMetadata', () => {
  it('prefers the object context contract', () => {
    const fake = createFakeController();
    recordEmbedMetadata(fake.controller, { plan: 'pro' });

    expect(fake.contexts).toEqual([{ scope: 'embed', value: { plan: 'pro' } }]);
  });

  it('round-trips long, multi-entry, equals-containing metadata through the SDK scalar context', () => {
    const events: Array<{ scope: string; value: string }> = [];
    const sdkLikeController = {
      context(scope: string, value: unknown) {
        if (typeof value !== 'string') {
          throw new TypeError('The SDK context value must be a string.');
        }
        const text = value.replace(/\s+/g, ' ').trim();
        const stored = text.length > 160 ? `${text.slice(0, 157)}…` : text;
        events.push({ scope, value: stored });
      },
    } as unknown as Pick<HighliteController, 'context'>;

    const longValue = `a=b  ${'x'.repeat(497)}\t café ✅ \uD800`;
    const metadata = { plan: 'pro', note: longValue };
    expect(longValue).toHaveLength(EMBED_METADATA_MAX_VALUE_LENGTH);

    recordEmbedMetadata(sdkLikeController, metadata);

    expect(events.length).toBeGreaterThan(2);
    expect(events.every((event) => event.scope === 'embed')).toBe(true);
    expect(events.every((event) => event.value.length <= 160)).toBe(true);
    expect(events.some((event) => event.value.includes('…'))).toBe(false);

    const parts = new Map<string, string>();
    for (const event of events) {
      const separator = event.value.indexOf('=');
      expect(separator).toBeGreaterThan(0);
      const key = event.value.slice(0, separator);
      parts.set(key, `${parts.get(key) ?? ''}${event.value.slice(separator + 1)}`);
    }

    const recovered = Object.fromEntries(
      [...parts].map(([key, value]) => [key, decodeEmbedContextValue(value)]),
    );
    expect(recovered).toEqual(metadata);
  });

  it('preserves whitespace, percent signs, and surrogate code units in the scalar encoding', () => {
    const value = '  a=b\tc%d\n\uD800✅ é ';
    expect(decodeEmbedContextValue(encodeEmbedContextValue(value))).toBe(value);
  });
});

describe('bindEmbedSession', () => {
  it('adds metadata only when recording starts and notifies on completion', () => {
    const fake = createFakeController();
    const onComplete = vi.fn();
    const unbind = bindEmbedSession(fake.controller, { plan: 'pro' }, { onComplete });

    expect(fake.contexts).toEqual([]);
    fake.emit('recording-started');
    expect(fake.contexts).toEqual([{ scope: 'embed', value: { plan: 'pro' } }]);
    expect(onComplete).not.toHaveBeenCalled();

    fake.emit('processing-complete');
    expect(onComplete).toHaveBeenCalledTimes(1);

    unbind();
    expect(fake.listenerCount('recording-started')).toBe(0);
    expect(fake.listenerCount('processing-complete')).toBe(0);
  });
});

describe('createEmbedCaptureOptions', () => {
  it('uses transparent, local-only defaults', () => {
    const options = createEmbedCaptureOptions();

    expect(options.ui).toBe('floating');
    expect(options.relay).toBeUndefined();
    expect(options.capture).toEqual({
      microphone: false,
      frames: 'prompt',
      interactions: true,
      formValues: false,
    });
    expect(options.privacy?.includeQueryString).toBe(false);
    expect(options.privacy?.redactSelectors).toContain('input[type="password"]');
  });

  it('allows explicit microphone opt-in', () => {
    expect(createEmbedCaptureOptions({ microphone: true }).capture?.microphone).toBe(true);
  });
});

describe('fetchEmbedConfig', () => {
  it('fetches with credentials omitted and validates the response', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ metadata: { plan: 'pro' } }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const config = await fetchEmbedConfig('https://portal.example.com', KEY, fetchImpl);

    expect(config).toEqual({ metadata: { plan: 'pro' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      `https://portal.example.com/api/embed-config?key=${encodeURIComponent(KEY)}`,
    );
    expect(calls[0]!.init).toMatchObject({
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    expect(calls[0]!.init?.headers).toBeUndefined();
  });

  it('treats non-2xx, empty, malformed, and null responses as no config', async () => {
    const cases = [
      new Response('nope', { status: 404 }),
      new Response(''),
      new Response('{not-json'),
      new Response('null'),
      new Response(JSON.stringify({ metadata: { 'bad key': 'x' } })),
    ];

    for (const response of cases) {
      const fetchImpl = (async () => response) as typeof fetch;
      await expect(
        fetchEmbedConfig('https://portal.example.com', KEY, fetchImpl),
      ).resolves.toBeNull();
    }
  });
});

describe('bootstrapEmbed', () => {
  const script = {
    src: 'https://portal.example.com/embed/v1.js',
    dataset: { highliteKey: KEY },
  };

  it('creates one user-initiated capture and binds public metadata', async () => {
    const fake = createFakeController();
    const createCapture = vi.fn((options: HighliteOptions) => {
      void options;
      return fake.controller;
    });
    const fetchConfig = vi.fn(async () => ({ metadata: { plan: 'pro' } }));

    const controller = await bootstrapEmbed(script, {
      fetchConfig,
      createCapture,
    });

    expect(controller).toBe(fake.controller);
    expect(fetchConfig).toHaveBeenCalledWith('https://portal.example.com', KEY);
    expect(createCapture).toHaveBeenCalledTimes(1);
    expect(createCapture.mock.calls[0]![0].capture?.formValues).toBe(false);

    fake.emit('recording-started');
    expect(fake.contexts).toEqual([{ scope: 'embed', value: { plan: 'pro' } }]);
  });

  it('rejects a plain HTTP portal origin that is not loopback', async () => {
    const createCapture = vi.fn();
    const fetchConfig = vi.fn();
    const warn = vi.fn();

    await expect(
      bootstrapEmbed(
        { src: 'http://192.168.1.10:3000/embed/v1.js', dataset: { highliteKey: KEY } },
        { fetchConfig, createCapture, warn },
      ),
    ).resolves.toBeNull();

    expect(fetchConfig).not.toHaveBeenCalled();
    expect(createCapture).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/HTTPS/));
  });

  it('does not create a capture for bad keys, unknown config, failures, or bad metadata', async () => {
    const fake = createFakeController();
    const createCapture = vi.fn(() => fake.controller);
    const warn = vi.fn();

    await expect(
      bootstrapEmbed(
        { src: 'https://portal.example.com/embed/v1.js', dataset: { highliteKey: 'bad' } },
        { fetchConfig: vi.fn(), createCapture, warn },
      ),
    ).resolves.toBeNull();

    await expect(
      bootstrapEmbed(script, {
        fetchConfig: vi.fn(async () => null),
        createCapture,
        warn,
      }),
    ).resolves.toBeNull();

    await expect(
      bootstrapEmbed(script, {
        fetchConfig: vi.fn(async () => {
          throw new Error('Internal network detail');
        }),
        createCapture,
        warn,
      }),
    ).resolves.toBeNull();

    await expect(
      bootstrapEmbed(script, {
        fetchConfig: vi.fn(async () => ({ metadata: { 'bad key': 'x' } })),
        createCapture,
        warn,
      }),
    ).resolves.toBeNull();

    expect(createCapture).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    for (const [message] of warn.mock.calls) {
      expect(String(message)).not.toContain('Internal network detail');
    }
  });

  it('honors an explicit microphone opt-in attribute', async () => {
    const fake = createFakeController();
    const createCapture = vi.fn((options: HighliteOptions) => {
      void options;
      return fake.controller;
    });
    const optedInScript = {
      src: 'https://portal.example.com/embed/v1.js',
      dataset: { highliteKey: KEY },
      getAttribute: (name: string) => (name === 'data-highlite-microphone' ? 'true' : null),
    };

    await bootstrapEmbed(optedInScript, {
      fetchConfig: vi.fn(async () => ({ metadata: {} })),
      createCapture,
    });

    expect(createCapture.mock.calls[0]![0].capture?.microphone).toBe(true);
  });
});

describe('script parsing', () => {
  it('reads the key from dataset or attribute and validates it', () => {
    expect(readEmbedScriptKey({ dataset: { highliteKey: KEY } })).toBe(KEY);
    expect(
      readEmbedScriptKey({
        getAttribute: (name: string) => (name === 'data-highlite-key' ? KEY : null),
      }),
    ).toBe(KEY);
    expect(readEmbedScriptKey({ dataset: { highliteKey: 'pk_short' } })).toBeNull();
    expect(readEmbedScriptKey({})).toBeNull();
  });

  it('derives the portal origin from the script source', () => {
    expect(readEmbedPortalOrigin({ src: 'https://portal.example.com/embed/v1.js' })).toBe(
      'https://portal.example.com',
    );
    expect(readEmbedPortalOrigin({ src: 'http://localhost:3000/embed/v1.js' })).toBe(
      'http://localhost:3000',
    );
    expect(readEmbedPortalOrigin({})).toBeNull();
    expect(readEmbedPortalOrigin({ src: 'not a url' })).toBeNull();
  });

  it('requires the exact true value for microphone opt-in', () => {
    const script = (value: string) => ({
      getAttribute: (name: string) => (name === 'data-highlite-microphone' ? value : null),
    });
    expect(readEmbedMicrophoneOptIn(script('true'))).toBe(true);
    expect(readEmbedMicrophoneOptIn(script('TRUE'))).toBe(true);
    expect(readEmbedMicrophoneOptIn(script('false'))).toBe(false);
    expect(readEmbedMicrophoneOptIn(script('1'))).toBe(false);
  });
});
