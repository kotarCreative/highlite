import { describe, expect, it, vi } from 'vitest';
import type { HighliteController, HighliteOptions, Processor } from '@highlite/sdk';
import { EMBED_METADATA_MAX_VALUE_LENGTH } from '../src/lib/embed';
import {
  bindEmbedSession,
  bootstrapEmbed,
  createEmbedCaptureOptions,
  decodeEmbedContextValue,
  EMBED_CONFIG_MAX_ATTEMPTS,
  encodeEmbedContextValue,
  fetchEmbedConfig,
  readEmbedMicrophoneOptIn,
  readEmbedPortalOrigin,
  readEmbedScriptKey,
  recordEmbedMetadata,
  startEmbedRuntime,
} from '../src/lib/embed-runtime';
import type { EmbedBootstrapDependencies, EmbedRuntimeScope } from '../src/lib/embed-runtime';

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

  it('forwards an optional v2 processor into the SDK capture options', async () => {
    const fake = createFakeController();
    const createCapture = vi.fn((options: HighliteOptions) => {
      void options;
      return fake.controller;
    });
    const processor: Processor = { process: vi.fn() };

    await bootstrapEmbed(script, {
      fetchConfig: vi.fn(async () => ({ metadata: {} })),
      createCapture,
      processor,
    });

    expect(createCapture).toHaveBeenCalledTimes(1);
    expect(createCapture.mock.calls[0]![0].processor).toBe(processor);
    expect(createCapture.mock.calls[0]![0].capture?.formValues).toBe(false);
  });

  it('does not attach a processor for the v1 raw runtime', async () => {
    const fake = createFakeController();
    const createCapture = vi.fn((options: HighliteOptions) => {
      void options;
      return fake.controller;
    });

    await bootstrapEmbed(script, {
      fetchConfig: vi.fn(async () => ({ metadata: {} })),
      createCapture,
    });

    expect(createCapture.mock.calls[0]![0].processor).toBeUndefined();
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

function jsonConfigResponse(metadata: Record<string, string> = { plan: 'pro' }): Response {
  return new Response(JSON.stringify({ metadata }), {
    headers: { 'Content-Type': 'application/json' },
  });
}

const startupScript = {
  src: 'https://portal.example.com/embed/v2.js',
  dataset: { highliteKey: KEY },
};

describe('bootstrapEmbed transient retry', () => {
  it('retries a network rejection and then creates exactly one capture', async () => {
    const fake = createFakeController();
    const wait = vi.fn(async () => {});
    const createCapture = vi.fn((options: HighliteOptions) => {
      void options;
      return fake.controller;
    });
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return jsonConfigResponse();
    }) as typeof fetch;

    const controller = await bootstrapEmbed(startupScript, {
      fetchConfig: (origin, key) => fetchEmbedConfig(origin, key, fetchImpl),
      createCapture,
      wait,
    });

    expect(controller).toBe(fake.controller);
    expect(calls).toBe(2);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(createCapture).toHaveBeenCalledTimes(1);
  });

  it('retries HTTP 503 before succeeding', async () => {
    const fake = createFakeController();
    const wait = vi.fn(async () => {});
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return calls === 1 ? new Response('busy', { status: 503 }) : jsonConfigResponse();
    }) as typeof fetch;

    const controller = await bootstrapEmbed(startupScript, {
      fetchConfig: (origin, key) => fetchEmbedConfig(origin, key, fetchImpl),
      createCapture: () => fake.controller,
      wait,
    });

    expect(controller).toBe(fake.controller);
    expect(calls).toBe(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('retries a timed-out request', async () => {
    const fake = createFakeController();
    const wait = vi.fn(async () => {});
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        const timeout = new Error('The operation timed out.');
        timeout.name = 'TimeoutError';
        throw timeout;
      }
      return jsonConfigResponse();
    }) as typeof fetch;

    const controller = await bootstrapEmbed(startupScript, {
      fetchConfig: (origin, key) => fetchEmbedConfig(origin, key, fetchImpl),
      createCapture: () => fake.controller,
      wait,
    });

    expect(controller).toBe(fake.controller);
    expect(calls).toBe(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('stops after the bounded attempts without creating a capture', async () => {
    const wait = vi.fn(async () => {});
    const warn = vi.fn();
    const createCapture = vi.fn();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    const controller = await bootstrapEmbed(startupScript, {
      fetchConfig: (origin, key) => fetchEmbedConfig(origin, key, fetchImpl),
      createCapture,
      warn,
      wait,
    });

    expect(controller).toBeNull();
    expect(calls).toBe(EMBED_CONFIG_MAX_ATTEMPTS);
    expect(wait).toHaveBeenCalledTimes(EMBED_CONFIG_MAX_ATTEMPTS - 1);
    expect(createCapture).not.toHaveBeenCalled();
    for (const [message] of warn.mock.calls) {
      expect(String(message)).not.toContain('Failed to fetch');
    }
  });

  it('does not retry a permanent 4xx or malformed body', async () => {
    const wait = vi.fn(async () => {});
    const createCapture = vi.fn();
    const responses = [new Response('nope', { status: 404 }), new Response('{not-json')];

    for (const response of responses) {
      const fetchImpl = vi.fn(async () => response) as unknown as typeof fetch;
      const controller = await bootstrapEmbed(startupScript, {
        fetchConfig: (origin, key) => fetchEmbedConfig(origin, key, fetchImpl),
        createCapture,
        wait,
      });

      expect(controller).toBeNull();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }

    expect(wait).not.toHaveBeenCalled();
    expect(createCapture).not.toHaveBeenCalled();
  });

  it('does not retry an unknown configuration adapter failure', async () => {
    const wait = vi.fn(async () => {});
    const fetchConfig = vi.fn(async () => {
      throw new Error('Internal network detail');
    });
    const warn = vi.fn();

    const controller = await bootstrapEmbed(startupScript, {
      fetchConfig,
      createCapture: vi.fn(),
      warn,
      wait,
    });

    expect(controller).toBeNull();
    expect(fetchConfig).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    for (const [message] of warn.mock.calls) {
      expect(String(message)).not.toContain('Internal network detail');
    }
  });
});

describe('startEmbedRuntime', () => {
  function createDeps(overrides: Partial<EmbedBootstrapDependencies> = {}) {
    const fake = createFakeController();
    const createCapture = vi.fn((options: HighliteOptions) => {
      void options;
      return fake.controller;
    });
    const fetchConfig = vi.fn(async () => ({ metadata: { plan: 'pro' } }));
    return {
      fake,
      createCapture,
      fetchConfig,
      deps: { fetchConfig, createCapture, ...overrides } satisfies EmbedBootstrapDependencies,
    };
  }

  it('lets only one concurrent v1/v2 start claim the document', async () => {
    const scope: EmbedRuntimeScope = {};
    const v1 = createDeps();
    const v2 = createDeps();

    const results = await Promise.all([
      startEmbedRuntime({ scope, script: startupScript, deps: v1.deps }),
      startEmbedRuntime({ scope, script: startupScript, deps: v2.deps }),
    ]);

    expect(results.filter((controller) => controller !== null)).toHaveLength(1);
    expect(v1.fetchConfig.mock.calls.length + v2.fetchConfig.mock.calls.length).toBe(1);
    expect(v1.createCapture.mock.calls.length + v2.createCapture.mock.calls.length).toBe(1);

    const winner = v1.createCapture.mock.calls.length === 1 ? v1 : v2;
    expect(winner.fake.listenerCount('recording-started')).toBe(1);
    expect(winner.fake.listenerCount('processing-complete')).toBe(0);
  });

  it('holds the claim and ignores later starts once a controller exists', async () => {
    const scope: EmbedRuntimeScope = {};
    const first = createDeps();
    const second = createDeps();

    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: first.deps }),
    ).resolves.toBe(first.fake.controller);
    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: second.deps }),
    ).resolves.toBeNull();

    expect(second.fetchConfig).not.toHaveBeenCalled();
    expect(second.createCapture).not.toHaveBeenCalled();
  });

  it('releases the claim when boot yields no controller so a valid script can recover', async () => {
    const scope: EmbedRuntimeScope = {};
    const failed = createDeps({ fetchConfig: vi.fn(async () => null) });
    const recovered = createDeps();

    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: failed.deps }),
    ).resolves.toBeNull();
    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: recovered.deps }),
    ).resolves.toBe(recovered.fake.controller);

    expect(recovered.fetchConfig).toHaveBeenCalledTimes(1);
    expect(recovered.createCapture).toHaveBeenCalledTimes(1);
  });

  it('releases the claim after a permanently invalid script', async () => {
    const scope: EmbedRuntimeScope = {};
    const invalid = createDeps();

    await expect(
      startEmbedRuntime({
        scope,
        script: { src: startupScript.src, dataset: { highliteKey: 'pk_short' } },
        deps: invalid.deps,
      }),
    ).resolves.toBeNull();
    expect(invalid.fetchConfig).not.toHaveBeenCalled();

    const recovered = createDeps();
    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: recovered.deps }),
    ).resolves.toBe(recovered.fake.controller);
  });

  it('contains controller creation errors, releases the claim, and never rejects', async () => {
    const scope: EmbedRuntimeScope = {};
    const warn = vi.fn();
    const createCapture = vi.fn(() => {
      throw new Error('boom');
    });

    await expect(
      startEmbedRuntime({
        scope,
        script: startupScript,
        deps: {
          fetchConfig: vi.fn(async () => ({ metadata: {} })),
          createCapture,
          warn,
        },
      }),
    ).resolves.toBeNull();
    for (const [message] of warn.mock.calls) {
      expect(String(message)).not.toContain('boom');
    }

    const recovered = createDeps();
    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: recovered.deps }),
    ).resolves.toBe(recovered.fake.controller);
  });

  it('keeps the claim when only the mounted interface fails', async () => {
    const scope: EmbedRuntimeScope = {};
    const first = createDeps();
    const warn = vi.fn();

    const controller = await startEmbedRuntime({
      scope,
      script: startupScript,
      deps: { ...first.deps, warn },
      onController: () => {
        throw new Error('mount failure');
      },
    });

    expect(controller).toBe(first.fake.controller);
    expect(warn).toHaveBeenCalledWith('Embed interface could not be initialized.');

    const second = createDeps();
    await expect(
      startEmbedRuntime({ scope, script: startupScript, deps: second.deps }),
    ).resolves.toBeNull();
    expect(second.createCapture).not.toHaveBeenCalled();
  });

  it('invokes the controller callback exactly once for the winning start', async () => {
    const scope: EmbedRuntimeScope = {};
    const first = createDeps();
    const onController = vi.fn();

    await startEmbedRuntime({
      scope,
      script: startupScript,
      deps: first.deps,
      onController,
    });
    await startEmbedRuntime({
      scope,
      script: startupScript,
      deps: createDeps().deps,
      onController,
    });

    expect(onController).toHaveBeenCalledTimes(1);
    expect(onController).toHaveBeenCalledWith(first.fake.controller);
  });
});
