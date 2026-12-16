import { afterEach, describe, expect, it, vi } from 'vitest';

import { DisplayMediaFrameProvider, DisplaySurfaceSelectionError } from '../src/frame-provider';

describe('DisplayMediaFrameProvider tab-only capture', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['window', 'monitor'] as const)(
    'requests a browser surface and rejects a %s selection',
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
});
