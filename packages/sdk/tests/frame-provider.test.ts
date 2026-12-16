import { afterEach, describe, expect, it, vi } from 'vitest';

import { DisplayMediaFrameProvider, DisplaySurfaceSelectionError } from '../src/frame-provider';

describe('DisplayMediaFrameProvider browser-tab capture', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['window', 'monitor'] as const)(
    'requests a browser surface and rejects displaySurface=%s',
    async (displaySurface) => {
      const stop = vi.fn();
      const getDisplayMedia = vi.fn(async (options: Record<string, unknown>) => {
        expect(options.video).toMatchObject({ displaySurface: 'browser' });
        expect(options).toMatchObject({
          audio: false,
          preferCurrentTab: true,
          selfBrowserSurface: 'include',
          surfaceSwitching: 'exclude',
          monitorTypeSurfaces: 'exclude',
          systemAudio: 'exclude',
        });
        return {
          getVideoTracks: () => [
            {
              addEventListener: vi.fn(),
              getSettings: () => ({ displaySurface }),
              stop,
            },
          ],
          getTracks: () => [{ stop }],
        } as unknown as MediaStream;
      });
      vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });

      const provider = new DisplayMediaFrameProvider();

      await expect(provider.start()).rejects.toBeInstanceOf(DisplaySurfaceSelectionError);
      expect(getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
    },
  );

  function stubTabStream(
    displaySurface: string | undefined = 'browser',
    frame: { width?: number; height?: number } = {},
  ) {
    const paints: FrameRequestCallback[] = [];
    const video = {
      play: vi.fn(),
      pause: vi.fn(),
      readyState: 2,
      videoWidth: frame.width ?? 1280,
      videoHeight: frame.height ?? 800,
      requestVideoFrameCallback: vi.fn<(callback: VideoFrameRequestCallback) => number>(() => 7),
      cancelVideoFrameCallback: vi.fn(),
    };
    const image = new Blob(['clean frame'], { type: 'image/png' });
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob: (resolve: BlobCallback) => resolve(image),
    };
    const track = {
      getSettings: () => (displaySurface === undefined ? {} : { displaySurface }),
      addEventListener: vi.fn(),
      stop: vi.fn(),
    };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: async () => stream } });
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'video' ? video : canvas),
    });
    vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      paints.push(callback),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    return { video, image, drawImage, canvas, flushPaint: () => paints.shift()!(0) };
  }

  it('starts when the browser omits displaySurface, as Firefox does', async () => {
    stubTabStream(undefined);
    const provider = new DisplayMediaFrameProvider();
    await expect(provider.start()).resolves.toBeUndefined();
    await provider.stop();
  });

  it('samples only after the overlay has had a paint and a new video frame arrives', async () => {
    const { video, image, drawImage, flushPaint } = stubTabStream();
    const provider = new DisplayMediaFrameProvider();
    await provider.start();
    const capture = provider.capture(0);
    flushPaint();
    expect(video.requestVideoFrameCallback).not.toHaveBeenCalled();
    flushPaint();
    expect(drawImage).not.toHaveBeenCalled();
    video.requestVideoFrameCallback.mock.calls[0]![0](0, {} as VideoFrameCallbackMetadata);
    await expect(capture).resolves.toBe(image);
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(video, 0, 0, 1280, 800, 0, 0, 1280, 800);
  });

  it('crops Firefox window captures to the page viewport before drawing', async () => {
    vi.stubGlobal('window', {
      innerWidth: 3015,
      innerHeight: 1354,
      outerWidth: 3440,
      outerHeight: 1410,
      screenX: 0,
      screenY: 0,
      mozInnerScreenX: 425,
      mozInnerScreenY: 56,
      screen: { width: 3440, height: 1440, availLeft: 0 },
    });
    const { video, image, drawImage, canvas, flushPaint } = stubTabStream(undefined, {
      width: 3440,
      height: 1410,
    });
    const provider = new DisplayMediaFrameProvider();
    await provider.start();
    const capture = provider.capture(0);
    flushPaint();
    flushPaint();
    video.requestVideoFrameCallback.mock.calls[0]![0](0, {} as VideoFrameCallbackMetadata);
    await expect(capture).resolves.toBe(image);
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(video, 425, 56, 3015, 1354, 0, 0, 3015, 1354);
    expect(canvas.width).toBe(3015);
    expect(canvas.height).toBe(1354);
  });

  it('scales a high-density window viewport crop into capture pixels', async () => {
    vi.stubGlobal('window', {
      innerWidth: 1000,
      innerHeight: 670,
      outerWidth: 1200,
      outerHeight: 760,
      screenX: 100,
      screenY: 50,
      mozInnerScreenX: 220,
      mozInnerScreenY: 130,
      screen: { width: 1200, height: 800, availLeft: 0 },
    });
    const { video, image, drawImage, canvas, flushPaint } = stubTabStream(undefined, {
      width: 2400,
      height: 1520,
    });
    const provider = new DisplayMediaFrameProvider();
    await provider.start();
    const capture = provider.capture(0);
    flushPaint();
    flushPaint();
    video.requestVideoFrameCallback.mock.calls[0]![0](0, {} as VideoFrameCallbackMetadata);
    await expect(capture).resolves.toBe(image);
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(
      video,
      240,
      160,
      2000,
      1340,
      0,
      0,
      2000,
      1340,
    );
    expect(canvas.width).toBe(2000);
    expect(canvas.height).toBe(1340);
  });

  it('returns no image rather than sampling stale pixels if the stream stalls', async () => {
    vi.useFakeTimers();
    const { video, drawImage, flushPaint } = stubTabStream();
    const provider = new DisplayMediaFrameProvider();
    await provider.start();
    const capture = provider.capture(0);
    flushPaint();
    flushPaint();
    await vi.runAllTimersAsync();
    await expect(capture).resolves.toBeNull();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(7);
    expect(drawImage).not.toHaveBeenCalled();
  });
});
