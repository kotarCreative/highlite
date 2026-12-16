import type { FrameProvider } from '@highlite/core';
import {
  VIDEO_CAPTURE_MAX_BYTES,
  VIDEO_CAPTURE_MAX_DURATION_MS,
  videoCaptureStatus,
  type VideoCaptureStatus,
  type VideoCaptureTruncation,
} from './capture-budget';

interface CurrentTabDisplayOptions extends DisplayMediaStreamOptions {
  /** Chromium-only: preselect the tab that is asking instead of the last shared surface. */
  preferCurrentTab?: boolean;
  /** Chromium-only: allow the current tab to appear in the picker (excluded by default). */
  selfBrowserSurface?: 'include' | 'exclude';
  /** Chromium-only: hide the "switch surface" control for the lifetime of the share. */
  surfaceSwitching?: 'include' | 'exclude';
  /** Chromium-only: keep entire monitors out of the picker. */
  monitorTypeSurfaces?: 'include' | 'exclude';
  /** Standard but missing from some TypeScript DOM libs. */
  systemAudio?: 'include' | 'exclude';
}

/**
 * Optional continuous recording layered on the same approved display surface as
 * the still-frame provider. The required raw-source upload needs real video, so
 * this stays an explicit capture option rather than an always-on recording.
 */
export interface ContinuousVideoProvider {
  /** Start recording the current display stream. Returns false when unsupported. */
  startVideo(): Promise<boolean>;
  /** Stop recording and return the retained bytes, or null when none were captured. */
  finishVideo(): Promise<Blob | null>;
  /**
   * Latest recorder snapshot, including whether the byte or time cap ended the
   * recording early. Optional for third-party providers.
   */
  getVideoCaptureStatus?(): VideoCaptureStatus | null;
}

/** Raised when the browser reports a window or screen selection instead of a tab. */
export class DisplaySurfaceSelectionError extends Error {
  constructor() {
    super("Choose this tab in the share picker. Window and screen sharing aren't supported.");
    this.name = 'DisplaySurfaceSelectionError';
  }
}

/** Modest encoder bounds keep a first-pilot upload near the 50 MiB request cap. */
const VIDEO_MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
] as const;
const VIDEO_BITS_PER_SECOND = 500_000;
const VIDEO_CHUNK_INTERVAL_MS = 1_000;
const FRAME_WAIT_MS = 1_000;

interface ViewportCaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FirefoxWindow extends Window {
  mozInnerScreenX?: number;
  mozInnerScreenY?: number;
}

interface FirefoxScreen extends Screen {
  availLeft?: number;
}

function aspectError(
  width: number,
  height: number,
  expectedWidth: number,
  expectedHeight: number,
): number {
  if (
    width <= 0 ||
    height <= 0 ||
    expectedWidth <= 0 ||
    expectedHeight <= 0 ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(expectedWidth) ||
    !Number.isFinite(expectedHeight)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  return (
    Math.abs(width / height - expectedWidth / expectedHeight) / (expectedWidth / expectedHeight)
  );
}

function clampCaptureRect(
  x: number,
  y: number,
  width: number,
  height: number,
  frameWidth: number,
  frameHeight: number,
): ViewportCaptureRect | null {
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const left = Math.round(x);
  const top = Math.round(y);
  const right = Math.round(x + width);
  const bottom = Math.round(y + height);
  if (left < -1 || top < -1 || right > frameWidth + 1 || bottom > frameHeight + 1) return null;
  const clampedLeft = Math.max(0, Math.min(frameWidth - 1, left));
  const clampedTop = Math.max(0, Math.min(frameHeight - 1, top));
  return {
    x: clampedLeft,
    y: clampedTop,
    width: Math.max(1, Math.min(frameWidth - clampedLeft, right - clampedLeft)),
    height: Math.max(1, Math.min(frameHeight - clampedTop, bottom - clampedTop)),
  };
}

/**
 * Locate the browser viewport inside the shared video frame. Chromium tab
 * captures are already viewport-only; Firefox/Zen window and display captures
 * include chrome and sidebars, so their offset and scale define the capture
 * target frame, matching Scrawl's TargetFrame normalization.
 */
function viewportInsideCapture(frameWidth: number, frameHeight: number): ViewportCaptureRect {
  const full = { x: 0, y: 0, width: frameWidth, height: frameHeight };
  if (
    typeof window === 'undefined' ||
    frameWidth <= 0 ||
    frameHeight <= 0 ||
    !Number.isFinite(window.innerWidth) ||
    !Number.isFinite(window.innerHeight) ||
    window.innerWidth <= 0 ||
    window.innerHeight <= 0
  ) {
    return full;
  }

  const innerWidth = window.innerWidth;
  const innerHeight = window.innerHeight;
  const viewportError = aspectError(frameWidth, frameHeight, innerWidth, innerHeight);
  if (viewportError <= 0.01) return full;

  let best: { rect: ViewportCaptureRect | null; error: number } = {
    rect: null,
    error: Number.POSITIVE_INFINITY,
  };
  const consider = (rect: ViewportCaptureRect | null, error: number): void => {
    if (rect && error < best.error) best = { rect, error };
  };

  const firefoxWindow = window as FirefoxWindow;
  const innerScreenX = firefoxWindow.mozInnerScreenX;
  const innerScreenY = firefoxWindow.mozInnerScreenY;
  if (
    Number.isFinite(innerScreenX) &&
    Number.isFinite(innerScreenY) &&
    Number.isFinite(window.outerWidth) &&
    Number.isFinite(window.outerHeight) &&
    window.outerWidth > 0 &&
    window.outerHeight > 0
  ) {
    const scaleX = frameWidth / window.outerWidth;
    const scaleY = frameHeight / window.outerHeight;
    const error = aspectError(frameWidth, frameHeight, window.outerWidth, window.outerHeight);
    consider(
      clampCaptureRect(
        (innerScreenX! - window.screenX) * scaleX,
        (innerScreenY! - window.screenY) * scaleY,
        innerWidth * scaleX,
        innerHeight * scaleY,
        frameWidth,
        frameHeight,
      ),
      error,
    );
  }

  const screen = window.screen as FirefoxScreen | undefined;
  if (
    Number.isFinite(innerScreenX) &&
    Number.isFinite(innerScreenY) &&
    screen &&
    Number.isFinite(screen.width) &&
    Number.isFinite(screen.height) &&
    screen.width > 0 &&
    screen.height > 0
  ) {
    const scaleX = frameWidth / screen.width;
    const scaleY = frameHeight / screen.height;
    const availLeft = screen.availLeft;
    const displayLeft = typeof availLeft === 'number' && Number.isFinite(availLeft) ? availLeft : 0;
    const error = aspectError(frameWidth, frameHeight, screen.width, screen.height);
    consider(
      clampCaptureRect(
        (innerScreenX! - displayLeft) * scaleX,
        innerScreenY! * scaleY,
        innerWidth * scaleX,
        innerHeight * scaleY,
        frameWidth,
        frameHeight,
      ),
      error,
    );
  }

  return best.error <= 0.02 && best.rect ? best.rect : full;
}

function waitForFreshFrame(video: HTMLVideoElement): Promise<boolean> {
  if (typeof video.requestVideoFrameCallback !== 'function') return Promise.resolve(false);
  return new Promise((resolve) => {
    let paint: number | undefined;
    let frame: number | undefined;
    const timeout = setTimeout(() => {
      if (paint !== undefined) cancelAnimationFrame(paint);
      if (frame !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(frame);
      }
      resolve(false);
    }, FRAME_WAIT_MS);
    // Let the page paint with the capture overlay hidden, then wait for the
    // display stream to present a new frame instead of sampling its old pixels.
    paint = requestAnimationFrame(() => {
      paint = requestAnimationFrame(() => {
        paint = undefined;
        frame = video.requestVideoFrameCallback(() => {
          clearTimeout(timeout);
          resolve(true);
        });
      });
    });
  });
}

export class DisplayMediaFrameProvider implements FrameProvider, ContinuousVideoProvider {
  readonly #waitForPagePaint: boolean;
  #stream: MediaStream | undefined;
  #video: HTMLVideoElement | undefined;
  #endedHandler: (() => void) | undefined;
  #videoRecorder: MediaRecorder | undefined;
  #videoChunks: Blob[] = [];
  #videoMimeType = '';
  #videoBytes = 0;
  #videoStartedAt: number | undefined;
  #videoTruncation: VideoCaptureTruncation = null;
  #videoLastStatus: VideoCaptureStatus | null = null;
  #videoTimer: ReturnType<typeof setTimeout> | undefined;
  #videoStopPromise: Promise<void> | undefined;

  constructor(waitForPagePaint = true) {
    this.#waitForPagePaint = waitForPagePaint;
  }

  async start(): Promise<void> {
    const getDisplayMedia = navigator.mediaDevices?.getDisplayMedia?.bind(navigator.mediaDevices);
    if (!getDisplayMedia) {
      throw new Error('Screen sharing is not supported by this browser.');
    }

    const options: CurrentTabDisplayOptions = {
      video: { frameRate: { ideal: 10, max: 15 }, displaySurface: 'browser' },
      audio: false,
      // The picker cannot be skipped, but these hints make the current tab the
      // preselected surface instead of asking the user to hunt for it.
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
      systemAudio: 'exclude',
    };
    this.#stream = await getDisplayMedia(options);
    const videoTrack = this.#stream.getVideoTracks()[0];
    const settings =
      videoTrack && typeof videoTrack.getSettings === 'function'
        ? (videoTrack.getSettings() as MediaTrackSettings & { displaySurface?: string })
        : undefined;
    // Firefox does not populate displaySurface. Accept an unreported surface so
    // its picker can supply the tab, while rejecting every reported non-tab choice.
    if (settings?.displaySurface !== undefined && settings.displaySurface !== 'browser') {
      for (const track of this.#stream.getTracks()) track.stop();
      this.#stream = undefined;
      throw new DisplaySurfaceSelectionError();
    }
    for (const track of this.#stream.getVideoTracks()) {
      track.addEventListener(
        'ended',
        () => {
          void this.#stopVideoRecorder();
          this.#endedHandler?.();
        },
        { once: true },
      );
    }

    this.#video = document.createElement('video');
    this.#video.muted = true;
    this.#video.playsInline = true;
    this.#video.srcObject = this.#stream;
    await this.#video.play();
  }

  async capture(_atMs: number): Promise<Blob | null> {
    const video = this.#video;
    if (!video) return null;
    if (this.#waitForPagePaint && !(await waitForFreshFrame(video))) return null;
    if (video !== this.#video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;

    if (video.videoWidth === 0 || video.videoHeight === 0) return null;
    const capture = viewportInsideCapture(video.videoWidth, video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = capture.width;
    canvas.height = capture.height;

    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(
      video,
      capture.x,
      capture.y,
      capture.width,
      capture.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  async startVideo(): Promise<boolean> {
    if (this.#videoRecorder) return true;
    if (!this.#stream || typeof MediaRecorder === 'undefined') return false;
    const hasVideo = this.#stream.getVideoTracks().length > 0;
    if (!hasVideo) return false;

    const mimeType = VIDEO_MIME_CANDIDATES.find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    if (!mimeType) return false;

    try {
      const recorder = new MediaRecorder(this.#stream, {
        mimeType,
        videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
      });
      this.#videoMimeType = recorder.mimeType || mimeType;
      this.#videoBytes = 0;
      this.#videoStartedAt = Date.now();
      this.#videoTruncation = null;
      this.#videoLastStatus = null;
      this.#videoChunks = [];
      this.#videoStopPromise = undefined;
      recorder.addEventListener('dataavailable', (event: BlobEvent) => {
        if (event.data.size === 0) return;
        this.#videoChunks.push(event.data);
        this.#videoBytes += event.data.size;
        if (this.#videoBytes >= VIDEO_CAPTURE_MAX_BYTES) {
          this.#videoTruncation ??= 'bytes';
          void this.#stopVideoRecorder();
        }
      });
      recorder.start(VIDEO_CHUNK_INTERVAL_MS);
      this.#videoRecorder = recorder;
      this.#videoTimer = setTimeout(() => {
        this.#videoTimer = undefined;
        this.#videoTruncation ??= 'duration';
        void this.#stopVideoRecorder();
      }, VIDEO_CAPTURE_MAX_DURATION_MS);
      return true;
    } catch {
      this.#videoRecorder = undefined;
      this.#videoChunks = [];
      this.#videoBytes = 0;
      this.#videoStartedAt = undefined;
      this.#videoTruncation = null;
      return false;
    }
  }

  getVideoCaptureStatus(): VideoCaptureStatus | null {
    if (this.#videoLastStatus) return this.#videoLastStatus;
    if (this.#videoStartedAt === undefined) return null;
    return videoCaptureStatus(
      this.#videoBytes,
      Date.now() - this.#videoStartedAt,
      this.#videoTruncation,
    );
  }

  async finishVideo(): Promise<Blob | null> {
    await this.#stopVideoRecorder();
    const elapsedMs =
      this.#videoStartedAt === undefined
        ? 0
        : Math.min(VIDEO_CAPTURE_MAX_DURATION_MS, Date.now() - this.#videoStartedAt);
    this.#videoLastStatus = videoCaptureStatus(this.#videoBytes, elapsedMs, this.#videoTruncation);
    this.#videoStartedAt = undefined;
    const chunks = this.#videoChunks;
    this.#videoChunks = [];
    this.#videoBytes = 0;
    if (chunks.length === 0) return null;
    return new Blob(chunks, { type: this.#videoMimeType || 'video/webm' });
  }

  onEnded(handler: () => void): () => void {
    this.#endedHandler = handler;
    return () => {
      if (this.#endedHandler === handler) this.#endedHandler = undefined;
    };
  }

  async stop(): Promise<void> {
    await this.finishVideo();
    this.#video?.pause();
    if (this.#video) this.#video.srcObject = null;
    this.#video = undefined;
    for (const track of this.#stream?.getTracks() ?? []) track.stop();
    this.#stream = undefined;
  }

  #stopVideoRecorder(): Promise<void> {
    if (this.#videoTimer !== undefined) {
      clearTimeout(this.#videoTimer);
      this.#videoTimer = undefined;
    }
    if (this.#videoStopPromise) return this.#videoStopPromise;
    const recorder = this.#videoRecorder;
    if (!recorder) return Promise.resolve();
    this.#videoRecorder = undefined;
    const stopping =
      recorder.state === 'inactive'
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            recorder.addEventListener('stop', () => resolve(), { once: true });
            recorder.stop();
          });
    this.#videoStopPromise = stopping.finally(() => {
      this.#videoStopPromise = undefined;
    });
    return this.#videoStopPromise;
  }
}
