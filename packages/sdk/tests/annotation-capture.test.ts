import { afterEach, describe, expect, it, vi } from 'vitest';

const toolbarHarness = vi.hoisted(() => ({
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

/** Hold animation-frame callbacks so a test can run them after stop() snapshots time. */
function stubAnimationFrames(): () => void {
  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.push(callback);
    return callbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  return () => {
    for (const callback of callbacks.splice(0)) callback(performance.now());
  };
}

describe('SDK annotation keyframe timing', () => {
  afterEach(() => {
    toolbarHarness.options = undefined;
    vi.unstubAllGlobals();
  });

  it('keeps an annotation keyframe at its event time when stop precedes the animation frame', async () => {
    stubSdkBrowser();
    const flushAnimationFrames = stubAnimationFrames();
    let nowMs = 1_000;
    const controller = createHighlite({
      ui: 'floating',
      capture: { microphone: false, frames: 'prompt', interactions: false },
      frameProvider: {
        async start() {},
        async capture() {
          return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
        },
        async stop() {},
      },
      clock: { now: () => nowMs },
    });

    try {
      await controller.start();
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

      // stop() snapshots the duration before the pending animation frame runs.
      nowMs = 1_075;
      const stopping = controller.stop();
      nowMs = 1_100;
      flushAnimationFrames();
      const bundle = await stopping;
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
      await controller.destroy();
    }
  });
});
