import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlite,
  type FrameProvider,
  type HighliteBundle,
  type HighliteManifest,
  type Processor,
  type RelayOptions,
} from '../src/index';

type Archive = Map<string, Uint8Array>;

function stubSdkBrowser(): void {
  vi.stubGlobal('location', {
    pathname: '/page',
    href: 'https://embed.example.com/page',
    origin: 'https://embed.example.com',
  });
  vi.stubGlobal('document', { title: 'Upload test' });
  vi.stubGlobal('window', {
    innerWidth: 1_280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('navigator', { userAgent: 'HighliteTest/1.0' });
}

/** A frame provider whose capture is deterministic, so preview bytes are provable. */
function fixedFrameProvider(bytes: number[]): FrameProvider {
  return {
    async start() {},
    async capture() {
      return new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    },
    async stop() {},
  };
}

/** A frame provider that distinguishes successive recordings by their frame bytes. */
function countingFrameProvider(): FrameProvider {
  let count = 0;
  return {
    async start() {},
    async capture() {
      count += 1;
      return new Blob([new Uint8Array([count, 0, 0])], { type: 'image/png' });
    },
    async stop() {},
  };
}

/** Simulates the final preview bundle compiled by a first-party processor. */
function previewProcessor(): Processor {
  return {
    async process(input) {
      input.manifest.sessionId = 'processed-session';
      input.manifest.durationMs = 999_999;
      input.manifest.captureWarnings.push('processed mutation');
      input.files['frames/0001.png'] = new Blob([new Uint8Array([9, 9, 9])], {
        type: 'image/png',
      });
      input.files['review/preview.html'] = new Blob(['<p>approved preview</p>'], {
        type: 'text/html',
      });
      return {
        manifest: input.manifest,
        summary: 'Processed capture summary.',
        files: { ...input.files },
        processing: {
          kind: 'compiled',
          compiler: { name: 'fixture-compiler', version: '1.0.0' },
        },
      };
    },
  };
}

async function capture(
  options: {
    processor?: Processor;
    relay?: RelayOptions;
    frameProvider?: FrameProvider;
  } = {},
): Promise<{
  controller: ReturnType<typeof createHighlite>;
  bundle: HighliteBundle;
  sessionId: string;
}> {
  const controller = createHighlite({
    ui: 'headless',
    capture: { microphone: false, frames: 'none', interactions: false },
    ...(options.processor ? { processor: options.processor } : {}),
    ...(options.relay ? { relay: options.relay } : {}),
    ...(options.frameProvider ? { frameProvider: options.frameProvider } : {}),
  });
  const sessionId = new Promise<string>((resolve) => {
    controller.on('ready', ({ sessionId: readyId }) => resolve(readyId));
  });
  await controller.start();
  const bundle = await controller.stop();
  return { controller, bundle, sessionId: await sessionId };
}

async function readArchive(blob: Blob): Promise<Archive> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const entries: Archive = new Map();
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    entries.set(path, await file.async('uint8array'));
  }
  return entries;
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function json(archive: Archive, path: string): Record<string, unknown> {
  const bytes = archive.get(path);
  expect(bytes, path).toBeDefined();
  return JSON.parse(text(bytes!)) as Record<string, unknown>;
}

function successResponse(): Response {
  return new Response(JSON.stringify({ sessionId: 'relay-session', status: 'ready' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function uploadFetchMock(): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => successResponse());
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** A Blob whose read runs `onRead` before returning bytes during ZIP generation. */
function gatedBlob(onRead: () => Promise<void> | void): Blob {
  const blob = new Blob(['gate']);
  Object.defineProperty(blob, 'arrayBuffer', {
    configurable: true,
    value: async () => {
      await onRead();
      return new ArrayBuffer(0);
    },
  });
  return blob;
}

const relay: RelayOptions = {
  endpoint: 'https://relay.example.com/v1/sessions',
  token: 'ingest-token',
  autoUpload: false,
};

describe('SDK relay upload', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the final bundle with extra files and exact comment bytes', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({
      processor: previewProcessor(),
      frameProvider: fixedFrameProvider([1, 2, 3]),
      relay,
    });

    try {
      const comments = new Blob(['General comments\nSecond line'], {
        type: 'text/plain;charset=utf-8',
      });
      const result = await controller.upload({
        extraFiles: { 'comments.txt': comments },
      });

      expect(result).toEqual({ sessionId: 'relay-session', status: 'ready' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const init = fetchMock.mock.calls[0]![1] as RequestInit;
      expect(init.headers).toEqual({
        'Content-Type': 'application/zip',
        Authorization: 'Bearer ingest-token',
      });
      expect(init.mode).toBe('cors');
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('error');
      expect(init.cache).toBe('no-store');
      expect(init.referrerPolicy).toBeUndefined();

      const archive = await readArchive(init.body as Blob);
      expect([...archive.keys()].sort()).toEqual([
        'comments.txt',
        'frames/0001.png',
        'manifest.json',
        'review/preview.html',
        'summary.md',
        'web/annotations.json',
        'web/interactions.json',
        'web/targets.json',
      ]);

      const manifest = json(archive, 'manifest.json');
      expect(manifest.sessionId).toBe('processed-session');
      expect(manifest.durationMs).toBe(999_999);
      expect(manifest.captureWarnings).toContain('processed mutation');
      expect(manifest.page).toEqual({
        initialUrl: 'https://embed.example.com/page',
        title: 'Upload test',
      });
      expect(json(archive, 'web/interactions.json')).toEqual(manifest.timeline);
      expect(json(archive, 'web/targets.json')).toEqual(manifest.targets);
      expect(json(archive, 'web/annotations.json')).toEqual(manifest.annotations);

      expect(text(archive.get('comments.txt')!)).toBe('General comments\nSecond line');
      expect([...archive.get('frames/0001.png')!]).toEqual([9, 9, 9]);
      expect(text(archive.get('review/preview.html')!)).toBe('<p>approved preview</p>');
      expect(text(archive.get('summary.md')!)).toBe('Processed capture summary.');
    } finally {
      await controller.destroy();
    }
  });

  it('keeps no-arg upload on the final bundle without adding extra files', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ processor: previewProcessor(), relay });

    try {
      await controller.upload();
      const defaultArchive = await readArchive(
        (fetchMock.mock.calls[0]![1] as RequestInit).body as Blob,
      );

      await controller.upload({});
      const explicitArchive = await readArchive(
        (fetchMock.mock.calls[1]![1] as RequestInit).body as Blob,
      );

      expect(json(defaultArchive, 'manifest.json').sessionId).toBe('processed-session');
      expect(text(defaultArchive.get('summary.md')!)).toBe('Processed capture summary.');
      expect([...defaultArchive.get('frames/0001.png')!]).toEqual([9, 9, 9]);
      expect(text(defaultArchive.get('review/preview.html')!)).toBe('<p>approved preview</p>');
      expect(defaultArchive.has('comments.txt')).toBe(false);
      expect(defaultArchive).toEqual(explicitArchive);
    } finally {
      await controller.destroy();
    }
  });

  it('preserves the default autoUpload path for a final bundle with no processor', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller, sessionId } = await capture({
      frameProvider: fixedFrameProvider([1, 2, 3]),
      relay: { endpoint: relay.endpoint, token: relay.token },
    });

    try {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const archive = await readArchive((fetchMock.mock.calls[0]![1] as RequestInit).body as Blob);
      expect(json(archive, 'manifest.json').sessionId).toBe(sessionId);
      expect([...archive.get('frames/0001.png')!]).toEqual([1, 2, 3]);
      expect(text(archive.get('summary.md')!)).toMatch(/^# Captured web interaction/);
      expect(archive.has('comments.txt')).toBe(false);
    } finally {
      await controller.destroy();
    }
  });

  it('retries the same final archive after a relay failure', async () => {
    stubSdkBrowser();
    const bodies: Blob[] = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(init!.body as Blob);
        return new Response(JSON.stringify({ error: 'try again' }), { status: 503 });
      })
      .mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(init!.body as Blob);
        return successResponse();
      });
    vi.stubGlobal('fetch', fetchMock);

    const { controller, sessionId } = await capture({
      processor: previewProcessor(),
      frameProvider: fixedFrameProvider([1, 2, 3]),
      relay,
    });

    try {
      await expect(controller.upload()).rejects.toThrow('Relay upload failed: try again');
      await expect(controller.upload()).resolves.toMatchObject({ status: 'ready' });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const first = await readArchive(bodies[0]!);
      const second = await readArchive(bodies[1]!);
      expect(second).toEqual(first);
      expect(json(second, 'manifest.json').sessionId).toBe('processed-session');
      expect(json(second, 'manifest.json').sessionId).not.toBe(sessionId);
      expect([...second.get('frames/0001.png')!]).toEqual([9, 9, 9]);
      expect(text(second.get('review/preview.html')!)).toBe('<p>approved preview</p>');
    } finally {
      await controller.destroy();
    }
  });

  it('rejects a pre-aborted signal before building or sending the archive', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ relay });
    const abort = new AbortController();
    abort.abort();

    try {
      await expect(
        controller.upload({
          extraFiles: { 'comments.txt': new Blob(['notes']) },
          signal: abort.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('rejects an abort that lands after the ZIP is built but before the request', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ relay });
    const abort = new AbortController();

    try {
      await expect(
        controller.upload({
          extraFiles: { 'gate.bin': gatedBlob(() => abort.abort()) },
          signal: abort.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('aborts a request in flight through the external signal', async () => {
    stubSdkBrowser();
    const abort = new AbortController();
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await capture({ relay });

    try {
      const pending = controller.upload({ signal: abort.signal });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      abort.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await controller.destroy();
    }
  });

  it('keeps the configured relay timeout on the request', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('timed out'), { name: 'AbortError' }));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await capture({ relay: { ...relay, timeoutMs: 20 } });

    try {
      await expect(controller.upload()).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await controller.destroy();
    }
  });

  it('does not send a capture discarded during ZIP generation', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ relay });

    try {
      await expect(
        controller.upload({
          extraFiles: {
            'gate.bin': gatedBlob(() => controller.discard()),
          },
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('does not send a capture that was replaced by a new recording', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ relay });

    try {
      await expect(
        controller.upload({
          extraFiles: {
            'gate.bin': gatedBlob(() => controller.start()),
          },
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).not.toHaveBeenCalled();
      await controller.cancel();
    } finally {
      await controller.destroy();
    }
  });

  it('gives the next capture a new relay session ID after send and discard', async () => {
    stubSdkBrowser();
    const sentManifests: HighliteManifest[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const zip = await JSZip.loadAsync(await (init!.body as Blob).arrayBuffer());
      const manifest = JSON.parse(
        await zip.file('manifest.json')!.async('string'),
      ) as HighliteManifest;
      sentManifests.push(manifest);
      // A relay that dedupes by manifest session ID echoes that same ID.
      return new Response(JSON.stringify({ sessionId: manifest.sessionId, status: 'ready' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, sessionId: firstId } = await capture({
      frameProvider: countingFrameProvider(),
      relay,
    });

    try {
      const first = await controller.upload();
      expect(first.sessionId).toBe(firstId);
      expect(sentManifests.map((manifest) => manifest.sessionId)).toEqual([firstId]);

      await controller.discard();
      await controller.start();
      await expect(controller.start()).rejects.toThrow(/already running a session/);
      await controller.stop();
      const second = await controller.upload();

      expect(sentManifests).toHaveLength(2);
      expect(sentManifests[1]!.sessionId).not.toBe(firstId);
      expect(second.sessionId).toBe(sentManifests[1]!.sessionId);
      expect(second.sessionId).not.toBe(first.sessionId);
    } finally {
      await controller.destroy();
    }
  });

  it('validates extra file names and collisions before sending', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ relay });

    try {
      await expect(
        controller.upload({
          extraFiles: { 'manifest.json': new Blob(['nope']) },
        }),
      ).rejects.toThrow(/conflicts with an existing archive entry/);
      await expect(
        controller.upload({
          extraFiles: { 'notes/a.txt': new Blob(['nope']) },
        }),
      ).rejects.toThrow(/plain file name/);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('rejects a non-signal value', async () => {
    stubSdkBrowser();
    const fetchMock = uploadFetchMock();
    const { controller } = await capture({ relay });

    try {
      await expect(controller.upload({ signal: {} as AbortSignal })).rejects.toThrow(
        /must be an AbortSignal/,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });
});
