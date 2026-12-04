import { afterEach, describe, expect, it, vi } from 'vitest';
import { performUpload } from '../src/upload-transport';

function stubWindow(): void {
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
}

function request(overrides: Partial<Parameters<typeof performUpload>[0]> = {}) {
  return {
    url: 'https://uploads.example.com/session',
    headers: { 'Content-Type': 'application/zip' },
    body: new Blob(['zip'], { type: 'application/zip' }),
    timeoutMs: 1_000,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SDK shared upload transport', () => {
  it('sends exactly one POST with the shared fetch policy and no extra headers', async () => {
    stubWindow();
    const fetchMock = vi.fn(async () => new Response('payload'));
    vi.stubGlobal('fetch', fetchMock);
    const consume = vi.fn(async (response: Response) => response.text());
    const upload = request();

    await expect(performUpload(upload, consume)).resolves.toBe('payload');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(consume).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe(upload.url);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual(upload.headers);
    expect(init.body).toBe(upload.body);
    expect(init.mode).toBe('cors');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    expect(init.cache).toBe('no-store');
    expect(init.referrerPolicy).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('adds no-referrer only when the destination policy asks for it', async () => {
    stubWindow();
    const fetchMock = vi.fn(async () => new Response('payload'));
    vi.stubGlobal('fetch', fetchMock);

    await performUpload(request({ referrerPolicy: 'no-referrer' }), async (response) =>
      response.text(),
    );

    const init = (fetchMock.mock.calls[0]! as unknown as [string, RequestInit])[1];
    expect(init.referrerPolicy).toBe('no-referrer');
  });

  it('keeps the caller abort live until the response is consumed', async () => {
    stubWindow();
    const external = new AbortController();
    let bridged: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bridged = init?.signal ?? undefined;
        return new Response('payload');
      }),
    );

    await performUpload(request({ signal: external.signal }), async () => {
      external.abort();
      expect(bridged?.aborted).toBe(true);
      return 'consumed';
    });
  });

  it('keeps the timeout live until the response is consumed', async () => {
    vi.useFakeTimers();
    stubWindow();
    let bridged: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bridged = init?.signal ?? undefined;
        return new Response('payload');
      }),
    );
    let enterConsume!: () => void;
    const consuming = new Promise<void>((resolve) => {
      enterConsume = resolve;
    });
    let timedOut = false;

    const pending = performUpload(request({ timeoutMs: 50 }), async () => {
      enterConsume();
      await new Promise<void>((resolve) => {
        bridged!.addEventListener(
          'abort',
          () => {
            timedOut = true;
            resolve();
          },
          { once: true },
        );
      });
      return 'consumed';
    });

    await consuming;
    expect(bridged?.aborted).toBe(false);
    vi.advanceTimersByTime(50);
    await expect(pending).resolves.toBe('consumed');
    expect(timedOut).toBe(true);
  });

  it('detaches the caller abort listener after the response is consumed', async () => {
    stubWindow();
    const external = new AbortController();
    let bridged: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bridged = init?.signal ?? undefined;
        return new Response('payload');
      }),
    );

    await performUpload(request({ signal: external.signal }), async () => 'consumed');

    expect(bridged?.aborted).toBe(false);
    external.abort();
    expect(bridged?.aborted).toBe(false);
  });

  it('does not retry a failed attempt', async () => {
    stubWindow();
    const fetchMock = vi.fn(async () => {
      throw new TypeError('network down');
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(performUpload(request(), async () => 'unused')).rejects.toThrow('network down');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
