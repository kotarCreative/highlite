import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlite,
  RAW_CAPTURE_SESSION_METADATA_HEADER,
  RAW_CAPTURE_UPLOAD_MAX_BYTES,
  RAW_CAPTURE_WORKFLOW_DISCLOSURE_HEADER,
  RawCaptureUploadError,
  videoCaptureStatus,
  type ContinuousVideoProvider,
  type FrameProvider,
  type HighliteManifest,
} from '../src/index';

type Archive = Map<string, Uint8Array>;

function stubSdkBrowser(): void {
  vi.stubGlobal('location', {
    pathname: '/page',
    href: 'https://embed.example.com/page',
    origin: 'https://embed.example.com',
  });
  vi.stubGlobal('document', { title: 'Raw upload test' });
  vi.stubGlobal('window', {
    innerWidth: 1_280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('navigator', { userAgent: 'HighliteTest/1.0' });
}

function videoFrameProvider(video: Blob): FrameProvider & ContinuousVideoProvider {
  return {
    async start() {},
    async capture() {
      return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    },
    async stop() {},
    async startVideo() {
      return true;
    },
    async finishVideo() {
      return video;
    },
  };
}

const uploadEndpoint = 'https://project.convex.site/api/capture-upload';
const uploadToken = 'A'.repeat(43);

interface RawUploadExample {
  name: string;
  httpStatus: number;
  headers?: Record<string, string>;
  body?: unknown;
  raw?: string;
  expect?: { sessionId: string; status: 'queued' };
  retryable?: boolean;
}

interface RawUploadSuite {
  contract: string;
  version: number;
  valid: RawUploadExample[];
  invalid: RawUploadExample[];
  errors: RawUploadExample[];
}

const RAW_UPLOAD_SUITE = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../fixtures/contracts/v1/raw-upload.json', import.meta.url)),
    'utf8',
  ),
) as RawUploadSuite;

function fixtureResponse(example: RawUploadExample): Response {
  const body = example.raw ?? JSON.stringify(example.body);
  return new Response(body, {
    status: example.httpStatus,
    headers: { 'Content-Type': 'application/json', ...example.headers },
  });
}

async function captureWithVideo(
  video: Blob = new Blob([new Uint8Array([9, 8, 7])], { type: 'video/webm' }),
): Promise<{
  controller: ReturnType<typeof createHighlite>;
  bundle: Awaited<ReturnType<ReturnType<typeof createHighlite>['stop']>>;
}> {
  let now = 1_000;
  const controller = createHighlite({
    ui: 'headless',
    capture: { microphone: false, frames: 'prompt', video: true, interactions: false },
    clock: { now: () => now },
    frameProvider: videoFrameProvider(video),
  });
  await controller.start();
  now += 750;
  await controller.mark('Recorded moment');
  const bundle = await controller.stop();
  return { controller, bundle };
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

function queuedResponse(sessionId = 'queued-session'): Response {
  return new Response(JSON.stringify({ sessionId, status: 'queued' }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SDK continuous source video', () => {
  it('retains the video artifact and its timeline offset beside interactions', async () => {
    stubSdkBrowser();
    const { controller, bundle } = await captureWithVideo();

    try {
      expect(bundle.processing?.kind).toBe('raw');
      expect(bundle.manifest.artifacts.video).toBe('video.webm');
      expect(bundle.files['video.webm']).toBeInstanceOf(Blob);
      expect(bundle.manifest.videoOffsetMs).toBe(0);
      expect(bundle.manifest.timeline.some((event) => event.kind === 'mark')).toBe(true);
      expect(bundle.manifest.captureWarnings).not.toContain(
        'Continuous source video is unavailable in this browser.',
      );
    } finally {
      await controller.destroy();
    }
  });
});

describe('SDK continuous video truncation', () => {
  it('records the cap warning and emits one truncation event after finalize', async () => {
    stubSdkBrowser();
    const provider = videoFrameProvider(new Blob(['video'], { type: 'video/webm' }));
    provider.getVideoCaptureStatus = () => videoCaptureStatus(8 * 1024 * 1024, 120_000, 'duration');
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'prompt', video: true, interactions: false },
      clock: { now: () => 1_000 },
      frameProvider: provider,
    });
    const truncated: string[] = [];
    controller.on('capture-truncated', ({ limit, message }) => {
      truncated.push(`${limit}:${message}`);
    });

    try {
      await controller.start();
      const bundle = await controller.stop();

      expect(truncated).toHaveLength(1);
      expect(truncated[0]).toMatch(/^duration:.*2 minute/);
      expect(bundle.manifest.captureWarnings).toContain(
        'Source video reached the 2 minute recording cap and was truncated. The captured portion is kept.',
      );
      expect(bundle.manifest.artifacts.video).toBe('video.webm');
    } finally {
      await controller.destroy();
    }
  });
});

describe('SDK deliberate finish signal', () => {
  it('marks only the explicit finish as deliberate, never a programmatic stop', async () => {
    stubSdkBrowser();
    const stops: boolean[] = [];
    const started: boolean[] = [];
    const completed: boolean[] = [];
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'prompt', video: true, interactions: false },
      clock: { now: () => 1_000 },
      frameProvider: videoFrameProvider(new Blob(['video'], { type: 'video/webm' })),
    });
    controller.on('recording-stopped', ({ deliberate }) => stops.push(deliberate));
    controller.on('processing-started', ({ deliberate }) => started.push(deliberate));
    controller.on('processing-complete', ({ deliberate }) => completed.push(deliberate));

    try {
      await controller.start();
      await controller.stop();
      await controller.start();
      await controller.stop({ deliberate: true });

      expect(stops).toEqual([false, true]);
      expect(started).toEqual([false, true]);
      expect(completed).toEqual([false, true]);
    } finally {
      await controller.destroy();
    }
  });
});

describe('SDK raw capture upload', () => {
  it('posts the store-only raw ZIP with the required identity and headers', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();

    try {
      const sessionMetadataHeader = 'eyJlbnYiOiJwcm9kIiwidXNlciI6Ilpvw6sg4pyFIn0';
      const result = await controller.uploadRaw({
        endpoint: uploadEndpoint,
        token: uploadToken,
        sessionMetadataHeader,
        workflowDisclosureHeader: '1',
      });

      expect(result).toEqual({ sessionId: 'queued-session', status: 'queued' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
      expect(url).toBe(uploadEndpoint);
      expect(init.headers).toMatchObject({
        'Content-Type': 'application/zip',
        Authorization: `Bearer ${uploadToken}`,
        [RAW_CAPTURE_SESSION_METADATA_HEADER]: sessionMetadataHeader,
        [RAW_CAPTURE_WORKFLOW_DISCLOSURE_HEADER]: '1',
      });
      const uploadId = (init.headers as Record<string, string>)['X-Highlite-Upload-Id'];
      expect(uploadId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(init.mode).toBe('cors');
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('error');
      expect(init.cache).toBe('no-store');
      expect(init.referrerPolicy).toBe('no-referrer');

      const archive = await readArchive(init.body as Blob);
      const names = [...archive.keys()].sort();
      expect(names.filter((name) => name.startsWith('frames/')).length).toBeGreaterThan(0);
      for (const required of [
        'manifest.json',
        'summary.md',
        'video.webm',
        'web/annotations.json',
        'web/interactions.json',
        'web/targets.json',
      ]) {
        expect(names).toContain(required);
      }
      expect(archive.has('report.json')).toBe(false);
      const manifest = JSON.parse(text(archive.get('manifest.json')!)) as HighliteManifest;
      expect(manifest.artifacts.video).toBe('video.webm');
      expect(manifest.videoOffsetMs).toBe(0);
      expect(manifest.timeline.some((event) => event.kind === 'mark')).toBe(true);
      expect([...archive.get('video.webm')!]).toEqual([9, 8, 7]);
    } finally {
      await controller.destroy();
    }
  });

  it('reuses one upload id for a visible retry and a new id for the next capture', async () => {
    stubSdkBrowser();
    const headers: Array<Record<string, string>> = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
        headers.push(init!.headers as Record<string, string>);
        return new Response(JSON.stringify({ error: 'try again' }), { status: 503 });
      })
      .mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
        headers.push(init!.headers as Record<string, string>);
        return queuedResponse('first');
      })
      .mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
        headers.push(init!.headers as Record<string, string>);
        return queuedResponse('second');
      });
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();

    try {
      await expect(
        controller.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken }),
      ).rejects.toThrow('Capture upload failed: HTTP 503');
      await expect(
        controller.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken }),
      ).resolves.toEqual({
        sessionId: 'first',
        status: 'queued',
      });
      const firstId = headers[0]!['X-Highlite-Upload-Id'];
      expect(headers[1]!['X-Highlite-Upload-Id']).toBe(firstId);

      await controller.discard();
      const next = createHighlite({
        ui: 'headless',
        capture: { microphone: false, frames: 'prompt', video: true, interactions: false },
        frameProvider: videoFrameProvider(new Blob(['next'], { type: 'video/webm' })),
      });
      await next.start();
      await next.stop();
      await next.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken });
      expect(headers[2]!['X-Highlite-Upload-Id']).not.toBe(firstId);
      await next.destroy();
    } finally {
      await controller.destroy();
    }
  });

  it('rejects an invalid session metadata header before making a request', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();

    try {
      for (const sessionMetadataHeader of ['not base64url', `A${'A'.repeat(2_048)}`, '']) {
        await expect(
          controller.uploadRaw({
            endpoint: uploadEndpoint,
            token: uploadToken,
            sessionMetadataHeader,
          }),
        ).rejects.toThrow(/session metadata header/i);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('rejects an invalid workflow disclosure header before making a request', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();

    try {
      for (const workflowDisclosureHeader of ['', '0', 'v1', '1\n', '1'.repeat(9), ' 1']) {
        await expect(
          controller.uploadRaw({
            endpoint: uploadEndpoint,
            token: uploadToken,
            workflowDisclosureHeader,
          }),
        ).rejects.toThrow(/workflow disclosure header/i);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('rejects a provably oversized capture before building the ZIP or making a request', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const generate = vi.spyOn(JSZip.prototype, 'generateAsync');
    const { controller } = await captureWithVideo(
      new Blob([new Uint8Array(RAW_CAPTURE_UPLOAD_MAX_BYTES)], { type: 'video/webm' }),
    );

    try {
      await expect(
        controller.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken }),
      ).rejects.toMatchObject({
        name: 'RawCaptureUploadError',
        code: 'oversized',
        retryable: false,
        message: 'The raw capture exceeds the 12 MiB upload limit.',
      });
      expect(generate).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      generate.mockRestore();
      await controller.destroy();
    }
  });

  it('marks transient HTTP failures retryable and permanent rejections terminal', async () => {
    stubSdkBrowser();
    const { controller } = await captureWithVideo();

    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status: 503 })),
      );
      await expect(
        controller.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken }),
      ).rejects.toMatchObject({ code: 'http', retryable: true });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status: 403 })),
      );
      await expect(
        controller.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken }),
      ).rejects.toMatchObject({ code: 'http', retryable: false });
    } finally {
      await controller.destroy();
    }
  });

  it('uses a typed configuration failure without touching the capture', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();

    try {
      const error = await controller
        .uploadRaw({ endpoint: '', token: uploadToken })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(RawCaptureUploadError);
      expect(error).toMatchObject({ code: 'not_configured', retryable: false });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('validates the queued response and rejects a non-queued status', async () => {
    stubSdkBrowser();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ sessionId: 'x', status: 'ready' }))),
    );
    const { controller } = await captureWithVideo();

    try {
      await expect(
        controller.uploadRaw({ endpoint: uploadEndpoint, token: uploadToken }),
      ).rejects.toThrow(/unexpected response/);
    } finally {
      await controller.destroy();
    }
  });

  it('aborts a raw request in flight through the external signal', async () => {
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
    const { controller } = await captureWithVideo();

    try {
      const pending = controller.uploadRaw({
        endpoint: uploadEndpoint,
        token: uploadToken,
        signal: abort.signal,
      });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      abort.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await controller.destroy();
    }
  });

  it('rejects a pre-aborted upload without building or sending it', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();
    const abort = new AbortController();
    abort.abort();

    try {
      await expect(
        controller.uploadRaw({
          endpoint: uploadEndpoint,
          token: uploadToken,
          signal: abort.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });

  it('does not send a raw capture released while its ZIP is being built', async () => {
    stubSdkBrowser();
    const fetchMock = vi.fn(async () => queuedResponse());
    vi.stubGlobal('fetch', fetchMock);
    const { controller } = await captureWithVideo();

    try {
      await expect(
        controller.uploadRaw({
          endpoint: uploadEndpoint,
          token: uploadToken,
          extraFiles: { 'gate.bin': gatedBlob(() => controller.discard()) },
        }),
      ).rejects.toMatchObject({ code: 'released', retryable: false });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await controller.destroy();
    }
  });
});

describe('SDK raw upload shared response contract', () => {
  it('accepts every valid queued response and rejects every invalid one', async () => {
    stubSdkBrowser();
    const { controller } = await captureWithVideo();

    try {
      expect(RAW_UPLOAD_SUITE.contract).toBe('raw-upload');
      expect(RAW_UPLOAD_SUITE.version).toBe(1);

      for (const example of RAW_UPLOAD_SUITE.valid) {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => fixtureResponse(example)),
        );
        const result = await controller.uploadRaw({
          endpoint: uploadEndpoint,
          token: uploadToken,
        });
        expect(result, example.name).toEqual(example.expect);
      }

      for (const example of RAW_UPLOAD_SUITE.invalid) {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => fixtureResponse(example)),
        );
        const error = await controller
          .uploadRaw({ endpoint: uploadEndpoint, token: uploadToken })
          .catch((caught: unknown) => caught);
        expect(error, example.name).toMatchObject({
          name: 'RawCaptureUploadError',
          code: 'invalid_response',
          retryable: true,
        });
      }

      for (const example of RAW_UPLOAD_SUITE.errors) {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => fixtureResponse(example)),
        );
        const error = await controller
          .uploadRaw({ endpoint: uploadEndpoint, token: uploadToken })
          .catch((caught: unknown) => caught);
        expect(error, example.name).toMatchObject({
          name: 'RawCaptureUploadError',
          code: 'http',
          retryable: example.retryable,
        });
      }
    } finally {
      await controller.destroy();
    }
  });
});
