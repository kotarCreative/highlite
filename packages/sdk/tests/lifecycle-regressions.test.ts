import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlite,
  type FrameProvider,
  type HighliteBundle,
  type Processor,
} from '../src/index';

function stubSdkBrowser(): void {
  vi.stubGlobal('location', {
    pathname: '/page',
    href: 'https://embed.example.com/page',
    origin: 'https://embed.example.com',
  });
  vi.stubGlobal('document', { title: 'Lifecycle test' });
  vi.stubGlobal('window', {
    innerWidth: 1_280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('navigator', { userAgent: 'HighliteTest/1.0' });
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function imageFrame(bytes: number[]): Blob {
  return new Blob([new Uint8Array(bytes)], { type: 'image/png' });
}

async function readFrame(bundle: HighliteBundle): Promise<number[]> {
  const path = bundle.manifest.keyframes[0]?.imagePath;
  expect(path).toBeDefined();
  return [...new Uint8Array(await bundle.files[path!]!.arrayBuffer())];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SDK recording lifecycle cancellation', () => {
  it('cancels a pending start without reporting a recording and can start again', async () => {
    stubSdkBrowser();
    const startCalled = deferred<void>();
    const releaseStart = deferred<void>();
    let starts = 0;
    const provider: FrameProvider = {
      async start() {
        starts += 1;
        if (starts === 1) {
          startCalled.resolve();
          await releaseStart.promise;
        }
      },
      async capture() {
        return imageFrame([1]);
      },
      async stop() {},
    };
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'prompt', interactions: false },
      frameProvider: provider,
    });
    const events: string[] = [];
    for (const event of [
      'ready',
      'recording-started',
      'recording-stopped',
      'processing-started',
      'processing-complete',
      'cancelled',
    ] as const) {
      controller.on(event, () => events.push(event));
    }
    const ready = new Promise<void>((resolve) => controller.on('ready', () => resolve()));
    await ready;

    try {
      const starting = controller.start();
      await startCalled.promise;
      await controller.cancel();
      expect(events).toEqual(['ready', 'cancelled']);

      releaseStart.resolve();
      await starting;
      expect(events).toEqual(['ready', 'cancelled']);

      await controller.start();
      const bundle = await controller.stop();
      expect(bundle.manifest.durationMs).toBeGreaterThanOrEqual(0);
      expect(events).toEqual([
        'ready',
        'cancelled',
        'recording-started',
        'recording-stopped',
        'processing-started',
        'processing-complete',
      ]);
    } finally {
      await controller.destroy();
    }
  });

  it('drops a keyframe that settles after its capture was cancelled and replaced', async () => {
    stubSdkBrowser();
    const firstCapture = deferred<Blob>();
    const firstCaptureStarted = deferred<void>();
    let captures = 0;
    const provider: FrameProvider = {
      async start() {},
      async capture() {
        captures += 1;
        if (captures === 1) {
          firstCaptureStarted.resolve();
          return firstCapture.promise;
        }
        return imageFrame([2, 2, 2]);
      },
      async stop() {},
    };
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'prompt', interactions: false },
      frameProvider: provider,
    });

    try {
      await controller.start();
      await firstCaptureStarted.promise;
      await controller.cancel();
      await controller.start();

      firstCapture.resolve(imageFrame([9, 9, 9]));
      await Promise.resolve();
      await Promise.resolve();

      const bundle = await controller.stop();
      expect(bundle.manifest.keyframes).toHaveLength(1);
      expect(await readFrame(bundle)).toEqual([2, 2, 2]);
      expect(bundle.manifest.captureWarnings).not.toContain(
        'The frame provider did not return image data for a requested keyframe.',
      );
    } finally {
      await controller.destroy();
    }
  });

  it('applies a discard during processing before completion is observable and returns to idle', async () => {
    stubSdkBrowser();
    const processStarted = deferred<void>();
    const releaseProcess = deferred<void>();
    const processor: Processor = {
      async process(input) {
        processStarted.resolve();
        await releaseProcess.promise;
        return {
          manifest: input.manifest,
          summary: 'Gated processing summary.',
          files: { ...input.files },
          processing: { kind: 'raw' },
        };
      },
    };
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'none', interactions: false },
      processor,
    });
    const events: string[] = [];
    controller.on('recording-stopped', () => events.push('recording-stopped'));
    controller.on('processing-started', () => events.push('processing-started'));
    controller.on('processing-complete', () => events.push('processing-complete'));

    try {
      await controller.start();
      const stopping = controller.stop();
      await processStarted.promise;
      await controller.discard();
      releaseProcess.resolve();
      const bundle = await stopping;

      expect(bundle.summary).toBe('Gated processing summary.');
      expect(events).toEqual(['recording-stopped', 'processing-started']);
      await expect(controller.export({ download: false })).rejects.toThrow(
        'Stop Highlite before exporting its bundle.',
      );

      await controller.start();
      await controller.stop();
      expect(events).toEqual([
        'recording-stopped',
        'processing-started',
        'recording-stopped',
        'processing-started',
        'processing-complete',
      ]);
    } finally {
      await controller.destroy();
    }
  });
});

describe('SDK recording lifecycle event order', () => {
  it('orders stop, completion, and automatic relay delivery without gaps', async () => {
    stubSdkBrowser();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ sessionId: 'relay-session', status: 'ready' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'none', interactions: false },
      relay: { endpoint: 'https://relay.example.com/v1/sessions', token: 'ingest' },
      onComplete: () => {
        events.push('on-complete');
      },
    });
    const events: string[] = [];
    for (const event of [
      'recording-started',
      'recording-stopped',
      'processing-started',
      'processing-complete',
      'relay-uploaded',
    ] as const) {
      controller.on(event, () => events.push(event));
    }
    const ready = new Promise<void>((resolve) => controller.on('ready', () => resolve()));
    await ready;

    try {
      await controller.start();
      const bundle = await controller.stop();
      expect(bundle.processing?.kind).toBe('raw');
      expect(events).toEqual([
        'recording-started',
        'recording-stopped',
        'processing-started',
        'processing-complete',
        'on-complete',
        'relay-uploaded',
      ]);
    } finally {
      await controller.destroy();
    }
  });

  it('reports a failed automatic relay delivery after the local session completes', async () => {
    stubSdkBrowser();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'offline' }), { status: 503 })),
    );
    const controller = createHighlite({
      ui: 'headless',
      capture: { microphone: false, frames: 'none', interactions: false },
      relay: { endpoint: 'https://relay.example.com/v1/sessions' },
    });
    const events: string[] = [];
    controller.on('processing-complete', () => events.push('processing-complete'));
    controller.on('relay-uploaded', () => events.push('relay-uploaded'));
    controller.on('relay-failed', ({ message }) => events.push(`relay-failed:${message}`));

    try {
      await controller.start();
      const bundle = await controller.stop();
      expect(bundle.summary).toBeTruthy();
      expect(events).toEqual(['processing-complete', 'relay-failed:Relay upload failed: offline']);
    } finally {
      await controller.destroy();
    }
  });
});
