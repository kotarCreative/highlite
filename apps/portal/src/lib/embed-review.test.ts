import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HighliteBundle, HighliteManifest } from '@highlite/sdk';
import { createEmbedCompileStatusStore } from './embed-compile-status';
import {
  createEmbedReviewSession,
  EMBED_REVIEW_COPY,
  EMBED_REVIEW_ZERO_FRAMES,
  selectReviewFrames,
  type EmbedReviewController,
} from './embed-review';

type Handler = (payload?: unknown) => void;

function createFakeController() {
  const listeners = new Map<string, Set<Handler>>();
  const exportMock = vi.fn(
    async (_options?: { download?: boolean }) => new Blob(['zip'], { type: 'application/zip' }),
  );
  const discardMock = vi.fn(async () => {});

  const controller = {
    export: exportMock,
    discard: discardMock,
    on(event: string, handler: Handler) {
      const handlers = listeners.get(event) ?? new Set<Handler>();
      handlers.add(handler);
      listeners.set(event, handlers);
      return controller;
    },
    off(event: string, handler: Handler) {
      listeners.get(event)?.delete(handler);
      return controller;
    },
  } as unknown as EmbedReviewController;

  return {
    controller,
    exportMock,
    discardMock,
    emit(event: string, payload?: unknown) {
      for (const handler of listeners.get(event) ?? []) handler(payload);
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

function createManifest(
  framePaths: string[],
  overrides: Partial<HighliteManifest> = {},
): HighliteManifest {
  return {
    schemaVersion: '0.1.0',
    sessionId: 'session-review',
    createdAt: '2026-11-27T00:00:00.000Z',
    page: { initialUrl: 'https://app.example.com/checkout', title: 'Checkout' },
    viewport: { x: 0, y: 0, width: 1280, height: 800 },
    durationMs: 4_000,
    timeline: [],
    targets: [],
    annotations: [],
    transcript: [],
    keyframes: framePaths.map((imagePath, index) => ({
      id: `k${index + 1}`,
      atMs: (index + 1) * 250,
      imagePath,
      targetIds: [],
      annotationIds: [],
      transcriptSegmentIds: [],
      reason: 'interaction',
    })),
    artifacts: {},
    captureWarnings: [],
    ...overrides,
  };
}

function createBundle(options: {
  files: Record<string, Blob>;
  framePaths: string[];
  manifest?: Partial<HighliteManifest>;
}): HighliteBundle {
  return {
    manifest: createManifest(options.framePaths, options.manifest),
    summary: '# Review\n',
    files: options.files,
  };
}

function createObjectUrls() {
  let next = 0;
  const created: Array<{ url: string; blob: Blob }> = [];
  const revoked: string[] = [];
  return {
    created,
    revoked,
    createObjectURL(blob: Blob): string {
      const url = `blob:review-${(next += 1)}`;
      created.push({ url, blob });
      return url;
    },
    revokeObjectURL(url: string): void {
      revoked.push(url);
    },
  };
}

function createReview(
  overrides: {
    initialPhase?: 'idle' | 'starting' | 'compiling' | 'rendering' | 'ready' | 'failed';
    createArchive?: () => Promise<Blob>;
  } = {},
) {
  const fake = createFakeController();
  const status = createEmbedCompileStatusStore({
    phase: overrides.initialPhase ?? 'ready',
    message: '',
  });
  const urls = createObjectUrls();
  const session = createEmbedReviewSession({
    controller: fake.controller,
    compileStatus: status,
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    ...(overrides.createArchive ? { createArchive: overrides.createArchive } : {}),
  });
  return { fake, status, urls, session };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('selectReviewFrames', () => {
  it('uses manifest order, then includes any remaining image files in ZIP insertion order', () => {
    const first = new Blob(['one'], { type: 'image/png' });
    const second = new Blob(['two'], { type: 'image/png' });
    const extra = new Blob(['extra'], { type: 'image/webp' });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: {
        'frames/frame-02.png': second,
        'frames/frame-01.png': first,
        'frames/unselected.webp': extra,
        'frames/notes.txt': new Blob(['notes'], { type: 'text/plain' }),
        'audio.webm': new Blob(['audio'], { type: 'audio/webm' }),
      },
    });

    const frames = selectReviewFrames(bundle);

    expect(frames.map((frame) => frame.path)).toEqual([
      'frames/frame-01.png',
      'frames/frame-02.png',
      'frames/unselected.webp',
    ]);
    expect(frames[0]!.blob).toBe(first);
    expect(frames[1]!.blob).toBe(second);
    expect(frames[2]!.blob).toBe(extra);
    expect(frames.map((frame) => frame.label)).toEqual([
      'Screenshot 1',
      'Screenshot 2',
      'Screenshot 3',
    ]);
  });
});

describe('createEmbedReviewSession', () => {
  it('opens a compiled review with the exact ordered frame Blobs and a prepared save link', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const frameOne = new Blob(['one'], { type: 'image/png' });
    const frameTwo = new Blob(['two'], { type: 'image/png' });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png', 'frames/frame-02.png'],
      files: {
        'frames/frame-02.png': frameTwo,
        'frames/frame-01.png': frameOne,
        'report.json': new Blob(['{}'], { type: 'application/json' }),
        'audio.webm': new Blob(['audio'], { type: 'audio/webm' }),
      },
    });
    const { fake, urls, session } = createReview();

    fake.emit('processing-complete', { bundle });

    expect(session.getState().visible).toBe(true);
    expect(session.getState().variant).toBe('compiled');
    expect(fake.exportMock).toHaveBeenCalledTimes(1);
    expect(fake.exportMock).toHaveBeenCalledWith({ download: false });

    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    const state = session.getState();
    expect(state.fileName).toBe('highlite-session-compiled.zip');
    expect(state.frames.map((frame) => frame.path)).toEqual([
      'frames/frame-01.png',
      'frames/frame-02.png',
    ]);
    expect(state.frames[0]!.blob).toBe(frameOne);
    expect(state.frames[1]!.blob).toBe(frameTwo);
    expect(state.frames.map((frame) => frame.label)).toEqual(['Screenshot 1', 'Screenshot 2']);

    expect(urls.created).toHaveLength(3);
    expect(urls.created[0]!.blob).toBe(frameOne);
    expect(urls.created[1]!.blob).toBe(frameTwo);
    expect(urls.created[2]!.url).toBe(state.downloadUrl);
    expect(state.downloadUrl).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fake.exportMock.mock.calls.every(([options]) => options?.download === false)).toBe(true);
  });

  it('waits for compilation to finish before opening the review', async () => {
    const { fake, status, session } = createReview({ initialPhase: 'compiling' });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    });

    fake.emit('processing-complete', { bundle });

    expect(session.getState().visible).toBe(false);
    expect(fake.exportMock).not.toHaveBeenCalled();

    status.set({ phase: 'ready', message: 'ready' });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    expect(session.getState().visible).toBe(true);
    expect(session.getState().variant).toBe('compiled');
    expect(fake.exportMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a raw fallback labelled raw and never as a compiled bundle', async () => {
    const rawFrame = new Blob(['raw'], { type: 'image/png' });
    const bundle = createBundle({
      framePaths: ['frames/.pending-000000-k1.png'],
      files: {
        'frames/.pending-000000-k1.png': rawFrame,
        'audio.webm': new Blob(['audio'], { type: 'audio/webm' }),
      },
    });
    const review = createReview({ initialPhase: 'failed' });
    review.fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(review.session.getState().prepare).toBe('ready'));

    const state = review.session.getState();
    expect(state.variant).toBe('raw');
    expect(state.fileName).toBe('highlite-session-raw.zip');
    expect(state.frames[0]!.blob).toBe(rawFrame);
    expect(EMBED_REVIEW_COPY.raw.badge).toContain('not compiled');
    expect(EMBED_REVIEW_COPY.raw.notice).toContain('not a compiled bundle');
    expect(EMBED_REVIEW_COPY.raw.save).toBe('Save raw ZIP');
    expect(EMBED_REVIEW_COPY.compiled.save).toBe('Save compiled ZIP');
  });

  it('shows a conservative zero-frame review without inventing images', async () => {
    const bundle = createBundle({
      framePaths: [],
      files: { 'audio.webm': new Blob(['audio'], { type: 'audio/webm' }) },
    });
    const review = createReview();
    review.fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(review.session.getState().prepare).toBe('ready'));

    const state = review.session.getState();
    expect(state.visible).toBe(true);
    expect(state.frames).toEqual([]);
    expect(review.urls.created).toHaveLength(1);
    expect(EMBED_REVIEW_ZERO_FRAMES).toContain('No screenshots');
  });

  it('discards the review, revokes every URL, and releases the SDK bundle', async () => {
    const { fake, urls, session } = createReview();
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    });

    fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    const created = urls.created.map((entry) => entry.url);
    expect(created).toHaveLength(2);

    await session.discard();

    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(session.getState().visible).toBe(false);
    expect(session.getState().frames).toEqual([]);
    expect(session.getState().downloadUrl).toBeNull();
    expect(urls.revoked.sort()).toEqual(created.sort());
  });

  it('surfaces a failed ZIP build and retries it without losing the review', async () => {
    let attempt = 0;
    const createArchive = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('local ZIP failed');
      return new Blob(['ok'], { type: 'application/zip' });
    });
    const { fake, session } = createReview({ createArchive });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    });

    fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('failed'));

    expect(session.getState().visible).toBe(true);
    expect(session.getState().downloadUrl).toBeNull();

    session.retry();
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    expect(createArchive).toHaveBeenCalledTimes(2);
    expect(session.getState().downloadUrl).not.toBeNull();
    expect(session.getState().frames).toHaveLength(1);
  });

  it('ignores an archive that finishes after the user discarded', async () => {
    let resolveArchive!: (blob: Blob) => void;
    const archive = new Promise<Blob>((resolve) => {
      resolveArchive = resolve;
    });
    const { fake, urls, session } = createReview({ createArchive: () => archive });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    });

    fake.emit('processing-complete', { bundle });
    expect(session.getState().prepare).toBe('preparing');
    expect(urls.created).toHaveLength(1);

    await session.discard();
    resolveArchive(new Blob(['late'], { type: 'application/zip' }));
    await Promise.resolve();
    await Promise.resolve();

    expect(session.getState().visible).toBe(false);
    expect(session.getState().downloadUrl).toBeNull();
    expect(urls.created).toHaveLength(1);
    expect(urls.revoked).toEqual([urls.created[0]!.url]);
  });

  it('closes and revokes a review when a new capture starts without cancelling it', async () => {
    const { fake, urls, session } = createReview();
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    });

    fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    fake.emit('recording-started', { sessionId: 'next', microphone: 'disabled' });

    expect(session.getState().visible).toBe(false);
    expect(session.getState().frames).toEqual([]);
    expect(urls.revoked).toHaveLength(2);
    expect(fake.discardMock).not.toHaveBeenCalled();
  });

  it('cleans up listeners and URLs on destroy', async () => {
    const { fake, urls, session } = createReview();
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    });

    fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    session.destroy();

    expect(session.getState().visible).toBe(false);
    expect(urls.revoked).toHaveLength(2);
    expect(fake.listenerCount('recording-started')).toBe(0);
    expect(fake.listenerCount('processing-started')).toBe(0);
    expect(fake.listenerCount('processing-complete')).toBe(0);
    expect(fake.listenerCount('cancelled')).toBe(0);
    expect(fake.discardMock).not.toHaveBeenCalled();
  });
});
