import { afterEach, describe, expect, it, vi } from 'vitest';

const toolbarHarness = vi.hoisted(() => ({
  hide: vi.fn(),
  restore: vi.fn(),
  options: undefined as
    | {
        onAnnotation: (
          kind: string,
          points: ReadonlyArray<{ x: number; y: number }>,
          clientX: number,
          clientY: number,
          target: Element | null,
        ) => void;
      }
    | undefined,
}));

vi.mock('../src/toolbar', () => ({
  CaptureToolbar: class {
    constructor(_mount: unknown, options: typeof toolbarHarness.options) {
      toolbarHarness.options = options;
    }
    addAnnotation(): void {}
    clearAnnotations(): void {}
    hideForFrameCapture(): () => void {
      toolbarHarness.hide();
      return toolbarHarness.restore;
    }
    destroy(): void {}
    dismissPermission(): void {}
    setCancelled(): void {}
    setComplete(): void {}
    setPermissionWaiting(): void {}
    setProcessing(): void {}
    setRecording(): void {}
    setStarting(): void {}
    setStatus(): void {}
    async requestPermission(): Promise<'granted'> {
      return 'granted';
    }
  },
}));

import { createHighlite } from '../src/index';

function stubSdkBrowser(): void {
  vi.stubGlobal('location', {
    pathname: '/page',
    href: 'https://embed.example.com/page',
    origin: 'https://embed.example.com',
  });
  vi.stubGlobal('document', { title: 'Annotation capture test', body: {} });
  vi.stubGlobal('window', {
    innerWidth: 1_280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('navigator', { userAgent: 'HighliteTest/1.0' });
}

describe('SDK annotation keyframe timing', () => {
  afterEach(() => {
    toolbarHarness.options = undefined;
    toolbarHarness.hide.mockClear();
    toolbarHarness.restore.mockClear();
    vi.unstubAllGlobals();
  });

  it('hides annotations until the pixels arrive and keeps the annotation event time', async () => {
    stubSdkBrowser();
    let nowMs = 1_000;
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    let finishAnnotationFrame!: () => void;
    const annotationFrame = new Promise<Blob>((resolve) => {
      finishAnnotationFrame = () => resolve(image);
    });
    const controller = createHighlite({
      ui: 'floating',
      capture: { microphone: false, frames: 'prompt', interactions: false },
      frameProvider: {
        async start() {},
        async capture(atMs) {
          if (atMs !== 30) return image;
          expect(toolbarHarness.hide).toHaveBeenCalledTimes(1);
          expect(toolbarHarness.restore).not.toHaveBeenCalled();
          return annotationFrame;
        },
        async stop() {},
      },
      clock: { now: () => nowMs },
    });

    try {
      await controller.start();
      toolbarHarness.hide.mockClear();
      toolbarHarness.restore.mockClear();
      const toolbar = toolbarHarness.options;
      expect(toolbar).toBeDefined();

      nowMs = 1_030;
      toolbar!.onAnnotation(
        'freehand',
        [
          { x: 0.25, y: 0.5 },
          { x: 0.75, y: 0.5 },
        ],
        640,
        400,
        null,
      );

      // stop() snapshots the duration before the pending screenshot arrives.
      nowMs = 1_075;
      const stopping = controller.stop();
      nowMs = 1_100;
      finishAnnotationFrame();
      const bundle = await stopping;
      expect(toolbarHarness.restore).toHaveBeenCalledTimes(toolbarHarness.hide.mock.calls.length);
      const { manifest } = bundle;

      const annotation = manifest.annotations[0];
      const annotationEvent = manifest.timeline.find((event) => event.kind === 'annotation');
      const keyframe = manifest.keyframes.find((frame) => frame.reason === 'annotation');
      expect(manifest.durationMs).toBe(75);
      expect(annotation).toBeDefined();
      expect(annotationEvent).toBeDefined();
      expect(keyframe).toBeDefined();
      expect(keyframe!.atMs).toBe(annotationEvent!.atMs);
      expect(keyframe!.atMs).toBe(annotation!.atMs);
      expect(keyframe!.annotationIds).toEqual([annotation!.id]);
      expect(keyframe!.eventIds).toEqual([annotationEvent!.id]);
      expect(keyframe!.atMs).toBeLessThanOrEqual(manifest.durationMs);
      expect(manifest.keyframes.every((frame) => frame.atMs <= manifest.durationMs)).toBe(true);
      expect(manifest.keyframes.map((frame) => frame.atMs)).toEqual(
        manifest.keyframes.map((frame) => frame.atMs).sort((left, right) => left - right),
      );
      expect(manifest.keyframes.every((frame) => frame.imagePath.startsWith('frames/'))).toBe(true);
      expect(bundle.files[keyframe!.imagePath]).toBeInstanceOf(Blob);
    } finally {
      finishAnnotationFrame();
      await controller.destroy();
    }
  });

  it('restores the overlay if a provider throws during capture', async () => {
    stubSdkBrowser();
    const controller = createHighlite({
      ui: 'floating',
      capture: { microphone: false, frames: 'prompt', interactions: false },
      frameProvider: {
        async start() {},
        capture() {
          throw new Error('Capture failed');
        },
        async stop() {},
      },
    });
    try {
      await controller.start();
      await controller.mark();
      expect(toolbarHarness.hide).toHaveBeenCalled();
      expect(toolbarHarness.restore).toHaveBeenCalledTimes(toolbarHarness.hide.mock.calls.length);
    } finally {
      await controller.destroy();
    }
  });
});
