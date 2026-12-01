import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HighliteBundle, HighliteManifest } from '@highlite/sdk';
import { createEmbedCompileStatusStore } from './embed-compile-status';
import {
  createEmbedReviewSession,
  createReviewCommentFiles,
  EMBED_REVIEW_COMMENTS_COPY,
  EMBED_REVIEW_COMMENTS_FILE_NAME,
  EMBED_REVIEW_COMMENTS_MAX_LENGTH,
  EMBED_REVIEW_COPY,
  EMBED_REVIEW_FRAMES_COPY,
  EMBED_REVIEW_SEND_COPY,
  EMBED_REVIEW_ZERO_FRAMES,
  mountEmbedReviewUi,
  normalizeReviewComments,
  selectReviewFrames,
  type EmbedReviewController,
  type EmbedReviewDelivery,
  type EmbedReviewSendCapture,
} from './embed-review';

type Handler = (payload?: unknown) => void;

interface ExportOptions {
  download?: boolean;
  extraFiles?: Readonly<Record<string, Blob>>;
}

function createFakeController() {
  const listeners = new Map<string, Set<Handler>>();
  const exportMock = vi.fn(
    async (_options?: ExportOptions) => new Blob(['zip'], { type: 'application/zip' }),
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
  processing?: NonNullable<HighliteBundle['processing']>;
}): HighliteBundle {
  return {
    manifest: createManifest(options.framePaths, options.manifest),
    summary: '# Review\n',
    files: options.files,
    ...(options.processing ? { processing: options.processing } : {}),
  };
}

const COMPILED_PROCESSING = {
  kind: 'compiled',
  compiler: { name: 'highlite-compiler', version: '0.1.0' },
} as const satisfies NonNullable<HighliteBundle['processing']>;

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
    createArchive?: (comments: string | null) => Promise<Blob>;
    commentsDebounceMs?: number;
    delivery?: EmbedReviewDelivery;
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
    commentsDebounceMs: overrides.commentsDebounceMs ?? 0,
    ...(overrides.createArchive ? { createArchive: overrides.createArchive } : {}),
    ...(overrides.delivery ? { delivery: overrides.delivery } : {}),
  });
  return { fake, status, urls, session };
}

/** Explicit relay delivery is only offered for the compiled reviewed bundle. */
function compiledDelivery(send: EmbedReviewSendCapture): EmbedReviewDelivery {
  return { send };
}

function lastExportOptions(
  fake: ReturnType<typeof createFakeController>,
): ExportOptions | undefined {
  return fake.exportMock.mock.calls.at(-1)?.[0];
}

function reviewBundle(processing?: NonNullable<HighliteBundle['processing']>): HighliteBundle {
  return createBundle({
    framePaths: ['frames/frame-01.png'],
    files: { 'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }) },
    ...(processing ? { processing } : {}),
  });
}

function reviewBundleWithFrames(count: number): HighliteBundle {
  const framePaths = Array.from(
    { length: count },
    (_, index) => `frames/frame-${String(index + 1).padStart(2, '0')}.png`,
  );
  const files = Object.fromEntries(
    framePaths.map((path, index) => [
      path,
      new Blob([`frame-${index + 1}`], { type: 'image/png' }),
    ]),
  );
  return createBundle({ framePaths, files, processing: COMPILED_PROCESSING });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('review comments normalization', () => {
  it('keeps nonblank text verbatim, caps length, and omits whitespace-only drafts', () => {
    expect(normalizeReviewComments('')).toBe('');
    expect(normalizeReviewComments('  \n\t ')).toBe('');
    expect(normalizeReviewComments('First line\nSecond line\n')).toBe('First line\nSecond line\n');
    expect(normalizeReviewComments('a\r\nb')).toBe('a\r\nb');
    expect(normalizeReviewComments('x'.repeat(EMBED_REVIEW_COMMENTS_MAX_LENGTH + 20))).toHaveLength(
      EMBED_REVIEW_COMMENTS_MAX_LENGTH,
    );
  });

  it('builds a UTF-8 plain-text ZIP entry only for nonblank comments', () => {
    expect(createReviewCommentFiles(null)).toBeUndefined();
    expect(createReviewCommentFiles('')).toBeUndefined();

    const files = createReviewCommentFiles('Context\nkept as typed.');
    const blob = files?.[EMBED_REVIEW_COMMENTS_FILE_NAME];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe('text/plain;charset=utf-8');
  });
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
      processing: COMPILED_PROCESSING,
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
      processing: COMPILED_PROCESSING,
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
    expect(EMBED_REVIEW_COPY.raw.badge).toBe('Raw capture — not compiled');
    expect(EMBED_REVIEW_COPY.raw.save).toBe('Save raw ZIP');
    expect(EMBED_REVIEW_COPY.compiled.badge).toBe('');
    expect(EMBED_REVIEW_COPY.compiled.save).toBe('Save compiled ZIP');
  });

  it('treats a ready compiler status with an unmarked bundle as raw', async () => {
    const review = createReview({ initialPhase: 'ready' });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['raw'], { type: 'image/png' }) },
    });

    review.fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(review.session.getState().prepare).toBe('ready'));

    const state = review.session.getState();
    expect(state.visible).toBe(true);
    expect(state.variant).toBe('raw');
    expect(state.fileName).toBe('highlite-session-raw.zip');
  });

  it('trusts the compiled bundle marker even when the status reports failure', async () => {
    const review = createReview({ initialPhase: 'failed' });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': new Blob(['compiled'], { type: 'image/png' }) },
      processing: COMPILED_PROCESSING,
    });

    review.fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(review.session.getState().prepare).toBe('ready'));

    const state = review.session.getState();
    expect(state.visible).toBe(true);
    expect(state.variant).toBe('compiled');
    expect(state.fileName).toBe('highlite-session-compiled.zip');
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

describe('createEmbedReviewSession comments', () => {
  it('adds comments.txt to the rebuilt ZIP and preserves multiline text', async () => {
    const { fake, urls, session } = createReview();
    const bundle = reviewBundle(COMPILED_PROCESSING);
    fake.emit('processing-complete', { bundle });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    const initialUrl = session.getState().downloadUrl;
    expect(initialUrl).not.toBeNull();
    const initialCalls = fake.exportMock.mock.calls.length;

    session.setComments('  First line\nSecond line\n');

    // The old ZIP is invalid immediately, before the debounce rebuild starts.
    expect(session.getState().comments).toBe('  First line\nSecond line\n');
    expect(session.getState().prepare).toBe('preparing');
    expect(session.getState().downloadUrl).toBeNull();
    expect(urls.revoked).toContain(initialUrl);

    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    expect(fake.exportMock).toHaveBeenCalledTimes(initialCalls + 1);
    const options = lastExportOptions(fake);
    expect(options?.download).toBe(false);
    const blob = options?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe('text/plain;charset=utf-8');
    expect(await blob?.text()).toBe('  First line\nSecond line\n');
  });

  it('omits comments.txt when the reviewer clears or blanks the draft', async () => {
    const { fake, urls, session } = createReview();
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    session.setComments('Draft context');
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    const commentedUrl = session.getState().downloadUrl;
    expect(commentedUrl).not.toBeNull();

    session.setComments(' \n\t ');

    expect(session.getState().comments).toBe('');
    expect(session.getState().prepare).toBe('preparing');
    expect(session.getState().downloadUrl).toBeNull();
    expect(urls.revoked).toContain(commentedUrl);

    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    expect(lastExportOptions(fake)).toEqual({ download: false });
    expect(lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]).toBeUndefined();
  });

  it('caps programmatic comment input at the textarea maximum', async () => {
    const { fake, session } = createReview();
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    session.setComments('x'.repeat(EMBED_REVIEW_COMMENTS_MAX_LENGTH + 25));

    expect(session.getState().comments).toHaveLength(EMBED_REVIEW_COMMENTS_MAX_LENGTH);
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    const blob = lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME];
    expect((await blob?.text())?.length).toBe(EMBED_REVIEW_COMMENTS_MAX_LENGTH);
  });

  it('keeps the same comments for compiled and raw ZIPs', async () => {
    for (const processing of [COMPILED_PROCESSING, undefined]) {
      const { fake, session } = createReview();
      fake.emit('processing-complete', { bundle: reviewBundle(processing) });
      await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

      session.setComments('Shared review context');
      await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

      const state = session.getState();
      const blob = lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME];
      expect(await blob?.text()).toBe('Shared review context');
      expect(state.fileName).toBe(
        processing ? 'highlite-session-compiled.zip' : 'highlite-session-raw.zip',
      );
      expect(state.comments).toBe('Shared review context');
    }
  });

  it('never lets a stale archive from an older draft regain the save link', async () => {
    const pending: Array<{ comments: string | null; resolve: (blob: Blob) => void }> = [];
    const createArchive = vi.fn(
      (comments: string | null) =>
        new Promise<Blob>((resolve) => {
          pending.push({ comments, resolve });
        }),
    );
    const { fake, urls, session } = createReview({ createArchive });

    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0]!.comments).toBeNull();
    pending[0]!.resolve(new Blob(['initial'], { type: 'application/zip' }));
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    session.setComments('older draft');
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    session.setComments('latest draft');
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    expect(pending.map((entry) => entry.comments)).toEqual([null, 'older draft', 'latest draft']);

    pending[2]!.resolve(new Blob(['latest'], { type: 'application/zip' }));
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    const latestUrl = session.getState().downloadUrl;
    expect(latestUrl).not.toBeNull();
    const createdForLatest = urls.created.length;

    pending[1]!.resolve(new Blob(['older'], { type: 'application/zip' }));
    await Promise.resolve();
    await Promise.resolve();

    expect(session.getState().downloadUrl).toBe(latestUrl);
    expect(urls.created).toHaveLength(createdForLatest);
    expect(urls.revoked).not.toContain(latestUrl);
  });

  it('coalesces rapid edits into one debounced rebuild of the latest draft', async () => {
    const { fake, session } = createReview({ commentsDebounceMs: 30 });
    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    const calls = fake.exportMock.mock.calls.length;

    session.setComments('a');
    session.setComments('ab');
    session.setComments('abc');

    await vi.waitFor(() => expect(fake.exportMock).toHaveBeenCalledTimes(calls + 1));
    expect(
      await lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]?.text(),
    ).toBe('abc');
    await delay(60);
    expect(fake.exportMock).toHaveBeenCalledTimes(calls + 1);
  });

  it('reuses the current draft when a failed comment rebuild is retried', async () => {
    let attempt = 0;
    const commentsSeen: Array<string | null> = [];
    const createArchive = vi.fn(async (comments: string | null) => {
      commentsSeen.push(comments);
      attempt += 1;
      if (attempt === 2) throw new Error('local ZIP failed');
      return new Blob(['ok'], { type: 'application/zip' });
    });
    const { fake, session } = createReview({ createArchive });
    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    session.setComments('Retry context');
    await vi.waitFor(() => expect(session.getState().prepare).toBe('failed'));

    expect(session.getState().comments).toBe('Retry context');
    session.retry();
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    expect(commentsSeen).toEqual([null, 'Retry context', 'Retry context']);
  });

  it('cancels a pending comment rebuild on discard, new capture, and destroy', async () => {
    {
      const { fake, session } = createReview({ commentsDebounceMs: 30 });
      fake.emit('processing-complete', { bundle: reviewBundle() });
      await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
      const calls = fake.exportMock.mock.calls.length;

      session.setComments('discard me');
      await session.discard();
      expect(session.getState().comments).toBe('');
      await delay(60);
      expect(fake.exportMock).toHaveBeenCalledTimes(calls);
    }

    {
      const { fake, session } = createReview({ commentsDebounceMs: 30 });
      fake.emit('processing-complete', { bundle: reviewBundle() });
      await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
      const calls = fake.exportMock.mock.calls.length;

      session.setComments('new capture will reset me');
      fake.emit('recording-started', { sessionId: 'next', microphone: 'disabled' });
      expect(session.getState().comments).toBe('');
      await delay(60);
      expect(fake.exportMock).toHaveBeenCalledTimes(calls);
      expect(fake.discardMock).not.toHaveBeenCalled();
    }

    {
      const { fake, session } = createReview({ commentsDebounceMs: 30 });
      fake.emit('processing-complete', { bundle: reviewBundle() });
      await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
      const calls = fake.exportMock.mock.calls.length;

      session.setComments('destroy me');
      session.destroy();
      await delay(60);
      expect(fake.exportMock).toHaveBeenCalledTimes(calls);
      expect(session.getState().comments).toBe('');
    }
  });
});

describe('createEmbedReviewSession relay send', () => {
  function deferredSend() {
    const calls: Array<{
      extraFiles: Readonly<Record<string, Blob>> | undefined;
      signal: AbortSignal;
    }> = [];
    const pending: Array<{ resolve(): void; reject(error?: unknown): void }> = [];
    const sendCapture: EmbedReviewSendCapture = (extraFiles, signal) => {
      calls.push({ extraFiles, signal });
      return new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    };
    return { sendCapture, calls, pending };
  }

  it('keeps local save as the default and makes send a no-op without a sender', async () => {
    const { fake, session } = createReview();
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    expect(session.getState().destination).toBe('save');
    expect(session.getState().send).toBe('idle');
    session.send();
    session.retry();
    await delay(0);

    expect(fake.exportMock).toHaveBeenCalledTimes(1);
    expect(session.getState().send).toBe('idle');
    expect(session.getState().downloadUrl).not.toBeNull();
  });

  it('opens send mode without building a ZIP, upload, or download URL', async () => {
    const send = deferredSend();
    const { fake, urls, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });

    const state = session.getState();
    expect(state.visible).toBe(true);
    expect(state.destination).toBe('send');
    expect(state.send).toBe('idle');
    expect(state.prepare).toBe('ready');
    expect(state.downloadUrl).toBeNull();
    expect(fake.exportMock).not.toHaveBeenCalled();
    expect(send.calls).toHaveLength(0);
    // Only the local preview gets an object URL; there is no ZIP URL to revoke.
    expect(urls.created).toHaveLength(1);
  });

  it('keeps a v2 raw fallback local with Save raw ZIP and never uploads', async () => {
    const send = deferredSend();
    const { fake, urls, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });

    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));

    const state = session.getState();
    expect(state.visible).toBe(true);
    expect(state.variant).toBe('raw');
    expect(state.destination).toBe('save');
    expect(state.fileName).toBe('highlite-session-raw.zip');
    expect(state.downloadUrl).not.toBeNull();
    expect(fake.exportMock).toHaveBeenCalledTimes(1);
    // One preview URL and the local raw ZIP; there is no relay transport URL.
    expect(urls.created).toHaveLength(2);

    session.setComments('Raw fallback context');
    await vi.waitFor(() => expect(session.getState().prepare).toBe('ready'));
    expect(
      await lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]?.text(),
    ).toBe('Raw fallback context');

    session.send();
    session.retry();
    await delay(0);
    expect(send.calls).toHaveLength(0);
    expect(session.getState().send).toBe('idle');
    expect(session.getState().destination).toBe('save');
    // The rebuild replaced the first ZIP with another local-only object URL.
    expect(urls.created).toHaveLength(3);
  });

  it('sends only on demand with the latest exact comments and releases the capture', async () => {
    const send = deferredSend();
    const { fake, urls, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(session.getState().destination).toBe('send'));

    session.setComments('First draft');
    session.setComments('Final line\nsecond line');
    await delay(20);
    expect(session.getState().comments).toBe('Final line\nsecond line');
    expect(session.getState().prepare).toBe('ready');
    expect(fake.exportMock).not.toHaveBeenCalled();
    expect(send.calls).toHaveLength(0);

    session.send();

    expect(send.calls).toHaveLength(1);
    expect(session.getState().send).toBe('sending');
    const extraFiles = send.calls[0]!.extraFiles;
    expect(await extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]?.text()).toBe(
      'Final line\nsecond line',
    );
    expect(send.calls[0]!.signal).toBeInstanceOf(AbortSignal);

    send.pending[0]!.resolve();
    await vi.waitFor(() => expect(session.getState().send).toBe('sent'));

    expect(session.getState().visible).toBe(true);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(fake.exportMock).not.toHaveBeenCalled();
    expect(urls.created).toHaveLength(1);

    // Done closes the finished review without discarding the released capture again.
    await session.discard();
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(session.getState().visible).toBe(false);
  });

  it('omits extra files for a blank comment draft', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    session.setComments(' \n\t ');
    session.send();

    expect(send.calls).toHaveLength(1);
    expect(send.calls[0]!.extraFiles).toBeUndefined();

    send.pending[0]!.resolve();
    await vi.waitFor(() => expect(session.getState().send).toBe('sent'));
  });

  it('never sends twice for repeated clicks, retries, or late settles', async () => {
    const frame = new Blob(['one'], { type: 'image/png' });
    const bundle = createBundle({
      framePaths: ['frames/frame-01.png'],
      files: { 'frames/frame-01.png': frame },
      processing: COMPILED_PROCESSING,
    });
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle });
    session.setComments(' \n\t ');
    session.send();
    session.send();
    session.retry();

    expect(send.calls).toHaveLength(1);
    expect(send.calls[0]!.extraFiles).toBeUndefined();

    send.pending[0]!.resolve();
    await vi.waitFor(() => expect(session.getState().send).toBe('sent'));
    session.send();
    session.retry();
    await delay(0);
    expect(send.calls).toHaveLength(1);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces a failed send and retries the current draft', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    session.setComments('Keep this context');

    session.send();
    send.pending[0]!.reject(new Error('Relay token secret rejected'));
    await vi.waitFor(() => expect(session.getState().send).toBe('failed'));

    expect(session.getState().visible).toBe(true);
    expect(session.getState().comments).toBe('Keep this context');
    expect(fake.discardMock).not.toHaveBeenCalled();

    session.retry();
    expect(send.calls).toHaveLength(2);
    expect(await send.calls[1]!.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]?.text()).toBe(
      'Keep this context',
    );

    send.pending[1]!.resolve();
    await vi.waitFor(() => expect(session.getState().send).toBe('sent'));
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
  });

  it('aborts and ignores a stale success after discard', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });

    session.send();
    const signal = send.calls[0]!.signal;
    await session.discard();

    expect(signal.aborted).toBe(true);
    expect(session.getState().visible).toBe(false);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);

    send.pending[0]!.resolve();
    await delay(0);

    expect(session.getState().visible).toBe(false);
    expect(session.getState().send).toBe('idle');
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight send when a new capture starts without cancelling it', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });

    session.send();
    const signal = send.calls[0]!.signal;
    fake.emit('recording-started', { sessionId: 'next', microphone: 'disabled' });

    expect(signal.aborted).toBe(true);
    expect(session.getState().visible).toBe(false);
    expect(fake.discardMock).not.toHaveBeenCalled();

    send.pending[0]!.resolve();
    await delay(0);
    expect(session.getState().visible).toBe(false);
    expect(fake.discardMock).not.toHaveBeenCalled();
  });

  it('aborts an in-flight send on destroy', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });

    session.send();
    const signal = send.calls[0]!.signal;
    session.destroy();

    expect(signal.aborted).toBe(true);
    expect(session.getState().visible).toBe(false);
    expect(fake.listenerCount('processing-complete')).toBe(0);

    send.pending[0]!.resolve();
    await delay(0);
    expect(fake.discardMock).not.toHaveBeenCalled();
  });
});

describe('createEmbedReviewSession required raw upload', () => {
  function deferredSend() {
    const calls: Array<{
      extraFiles: Readonly<Record<string, Blob>> | undefined;
      signal: AbortSignal;
    }> = [];
    const pending: Array<{ resolve(): void; reject(error?: unknown): void }> = [];
    const sendCapture: EmbedReviewSendCapture = (extraFiles, signal) => {
      calls.push({ extraFiles, signal });
      return new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    };
    return { sendCapture, calls, pending };
  }

  function uploadDelivery(
    send: EmbedReviewSendCapture,
    overrides: Partial<EmbedReviewDelivery> = {},
  ): EmbedReviewDelivery {
    return {
      send,
      mode: 'upload',
      accepts: 'raw',
      requiresVideo: true,
      disclosure: ['The continuous source video.', 'Interaction timing.'],
      copy: {
        badge: 'Raw source capture',
        action: 'Send capture',
        sending: 'Uploading capture…',
        failed: 'Could not upload the capture.',
        sent: 'Capture queued for processing.',
        done: 'Done',
      },
      blockedMessage: 'No source video was recorded.',
      ...overrides,
    };
  }

  function rawVideoBundle(withVideo = true): HighliteBundle {
    return createBundle({
      framePaths: ['frames/frame-01.png'],
      files: {
        'frames/frame-01.png': new Blob(['one'], { type: 'image/png' }),
        ...(withVideo
          ? { 'video.webm': new Blob([new Uint8Array([9, 8, 7])], { type: 'video/webm' }) }
          : {}),
      },
      manifest: {
        artifacts: withVideo ? { video: 'video.webm' } : {},
        videoOffsetMs: 0,
      },
    });
  }

  it('offers only explicit Send for a raw source capture with no local save', async () => {
    const send = deferredSend();
    const { fake, urls, session } = createReview({
      delivery: uploadDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: rawVideoBundle() });

    const state = session.getState();
    expect(state.visible).toBe(true);
    expect(state.variant).toBe('raw');
    expect(state.destination).toBe('send');
    expect(state.deliveryMode).toBe('upload');
    expect(state.prepare).toBe('ready');
    expect(state.downloadUrl).toBeNull();
    expect(state.disclosure.length).toBe(2);
    expect(state.sendBlocked).toBeNull();
    expect(fake.exportMock).not.toHaveBeenCalled();
    expect(urls.created).toHaveLength(1);
    expect(send.calls).toHaveLength(0);
  });

  it('requires a video artifact and keeps Send visibly blocked without one', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: uploadDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: rawVideoBundle(false) });

    expect(session.getState().destination).toBe('send');
    expect(session.getState().sendBlocked).toBe('No source video was recorded.');
    session.send();
    session.retry();
    await delay(0);
    expect(send.calls).toHaveLength(0);
    expect(fake.exportMock).not.toHaveBeenCalled();
  });

  it('sends one queued raw capture on demand and releases it after success', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: uploadDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: rawVideoBundle() });
    session.setComments('Raw source note');

    session.send();
    expect(send.calls).toHaveLength(1);
    expect(session.getState().send).toBe('sending');
    expect(await send.calls[0]!.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]?.text()).toBe(
      'Raw source note',
    );

    send.pending[0]!.resolve();
    await vi.waitFor(() => expect(session.getState().send).toBe('sent'));
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(fake.exportMock).not.toHaveBeenCalled();

    session.send();
    await delay(0);
    expect(send.calls).toHaveLength(1);
  });

  it('aborts an in-flight upload on discard and ignores a late success', async () => {
    const send = deferredSend();
    const { fake, session } = createReview({
      delivery: uploadDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: rawVideoBundle() });

    session.send();
    const signal = send.calls[0]!.signal;
    await session.discard();
    expect(signal.aborted).toBe(true);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);

    send.pending[0]!.resolve();
    await delay(0);
    expect(session.getState().visible).toBe(false);
    expect(session.getState().send).toBe('idle');
  });
});

type FakeListener = (event?: unknown) => void;

interface FakeShadowRoot {
  children: FakeElement[];
  activeElement: FakeElement | null;
  append(...nodes: FakeElement[]): void;
}

interface FakeDocState {
  activeElement: FakeElement | null;
  shadow: FakeShadowRoot | null;
}

interface FakeElement {
  tagName: string;
  attributes: Map<string, string>;
  children: FakeElement[];
  hidden: boolean;
  className: string;
  id: string;
  htmlFor: string;
  textContent: string;
  value: string;
  rows: number;
  maxLength: number;
  spellcheck: boolean;
  autocomplete: string;
  autocapitalize: string;
  tabIndex: number;
  disabled: boolean;
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
  scrollTo?: (options: { left: number; behavior: string }) => void;
  offsetLeft: number;
  offsetWidth: number;
  type: string;
  href: string;
  download: string;
  placeholder: string;
  alt: string;
  src: string;
  loading: string;
  decoding: string;
  parent: FakeElement | null;
  shadowRoot: FakeShadowRoot | null;
  listeners: Map<string, Set<FakeListener>>;
  readonly firstChild: FakeElement | null;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: FakeElement[]): void;
  remove(): void;
  addEventListener(type: string, handler: FakeListener): void;
  removeEventListener(type: string, handler: FakeListener): void;
  attachShadow(init: { mode: 'open' | 'closed' }): FakeShadowRoot;
  focus(): void;
  fire(type: string, event?: unknown): void;
}

function createFakeElement(tagName: string, state: FakeDocState): FakeElement {
  const element = {
    tagName,
    attributes: new Map<string, string>(),
    children: [] as FakeElement[],
    hidden: false,
    className: '',
    id: '',
    htmlFor: '',
    textContent: '',
    value: '',
    rows: 0,
    maxLength: 0,
    spellcheck: true,
    autocomplete: '',
    autocapitalize: '',
    tabIndex: 0,
    disabled: false,
    scrollWidth: 0,
    clientWidth: 0,
    scrollLeft: 0,
    offsetLeft: 0,
    offsetWidth: 0,
    type: '',
    href: '',
    download: '',
    placeholder: '',
    alt: '',
    src: '',
    loading: '',
    decoding: '',
    parent: null as FakeElement | null,
    shadowRoot: null as FakeShadowRoot | null,
    listeners: new Map<string, Set<FakeListener>>(),
    get firstChild(): FakeElement | null {
      return element.children[0] ?? null;
    },
    setAttribute(name: string, value: string) {
      element.attributes.set(name, value);
    },
    getAttribute(name: string) {
      return element.attributes.get(name) ?? null;
    },
    removeAttribute(name: string) {
      element.attributes.delete(name);
    },
    append(...nodes: FakeElement[]) {
      for (const node of nodes) {
        node.parent = element;
        element.children.push(node);
      }
    },
    remove() {
      const parent = element.parent;
      if (!parent) return;
      parent.children = parent.children.filter((child) => child !== element);
      element.parent = null;
    },
    addEventListener(type: string, handler: FakeListener) {
      const handlers = element.listeners.get(type) ?? new Set<FakeListener>();
      handlers.add(handler);
      element.listeners.set(type, handlers);
    },
    removeEventListener(type: string, handler: FakeListener) {
      element.listeners.get(type)?.delete(handler);
    },
    attachShadow() {
      const shadow = {
        children: [] as FakeElement[],
        activeElement: null as FakeElement | null,
        append(...nodes: FakeElement[]) {
          for (const node of nodes) {
            node.parent = null;
            shadow.children.push(node);
          }
        },
      };
      element.shadowRoot = shadow;
      state.shadow = shadow;
      return shadow;
    },
    focus() {
      state.activeElement = element;
      if (state.shadow) state.shadow.activeElement = element;
    },
    fire(type: string, event?: unknown) {
      for (const handler of element.listeners.get(type) ?? []) handler(event);
    },
  };

  return element as FakeElement;
}

function createFakeDocument(): {
  doc: Document;
  body: FakeElement;
  state: FakeDocState;
  fire(type: string, event?: unknown): void;
  fireView(type: string, event?: unknown): void;
} {
  const state: FakeDocState = { activeElement: null, shadow: null };
  const body = createFakeElement('body', state);
  const listeners = new Map<string, Set<FakeListener>>();
  const viewListeners = new Map<string, Set<FakeListener>>();
  const view = {
    addEventListener(type: string, handler: FakeListener) {
      const handlers = viewListeners.get(type) ?? new Set<FakeListener>();
      handlers.add(handler);
      viewListeners.set(type, handlers);
    },
    removeEventListener(type: string, handler: FakeListener) {
      viewListeners.get(type)?.delete(handler);
    },
  };
  const doc = {
    body,
    documentElement: body,
    defaultView: view,
    get activeElement() {
      return state.activeElement;
    },
    createElement(tag: string) {
      return createFakeElement(tag, state);
    },
    addEventListener(type: string, handler: FakeListener) {
      const handlers = listeners.get(type) ?? new Set<FakeListener>();
      handlers.add(handler);
      listeners.set(type, handlers);
    },
    removeEventListener(type: string, handler: FakeListener) {
      listeners.get(type)?.delete(handler);
    },
  } as unknown as Document;

  return {
    doc,
    body,
    state,
    fire(type: string, event?: unknown) {
      for (const handler of listeners.get(type) ?? []) handler(event);
    },
    fireView(type: string, event?: unknown) {
      for (const handler of viewListeners.get(type) ?? []) handler(event);
    },
  };
}

function elementsUnder(root: FakeShadowRoot | null): FakeElement[] {
  const elements: FakeElement[] = [];
  const visit = (element: FakeElement): void => {
    elements.push(element);
    for (const child of element.children) visit(child);
  };
  for (const child of root?.children ?? []) visit(child);
  return elements;
}

function findElement(
  root: FakeShadowRoot | null,
  tagName: string,
  predicate: (element: FakeElement) => boolean = () => true,
): FakeElement {
  const element = elementsUnder(root).find(
    (candidate) => candidate.tagName === tagName && predicate(candidate),
  );
  if (!element) throw new Error(`Expected a <${tagName}> in the review UI.`);
  return element;
}

function createReviewUi(overrides: { delivery?: EmbedReviewDelivery } = {}) {
  const fake = createFakeController();
  const status = createEmbedCompileStatusStore({ phase: 'ready', message: '' });
  const urls = createObjectUrls();
  const harness = createFakeDocument();
  const ui = mountEmbedReviewUi(fake.controller, {
    compileStatus: status,
    createObjectURL: urls.createObjectURL,
    revokeObjectURL: urls.revokeObjectURL,
    commentsDebounceMs: 0,
    ...(overrides.delivery ? { delivery: overrides.delivery } : {}),
    doc: harness.doc,
  });
  const shadow = (): FakeShadowRoot => {
    if (!harness.state.shadow) throw new Error('Expected the mounted review shadow root.');
    return harness.state.shadow;
  };
  return { fake, status, urls, harness, ui, shadow };
}

describe('mountEmbedReviewUi comments field', () => {
  it('shows only the title, previews, compact comments, and actions for a compiled review', async () => {
    const { fake, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() =>
      expect(findElement(shadow(), 'a', (element) => element.className === 'primary').hidden).toBe(
        false,
      ),
    );

    const title = findElement(shadow(), 'h2', (element) => element.className === 'title');
    expect(title.textContent).toBe('Review your capture');
    expect(findElement(shadow(), 'span', (element) => element.className === 'badge').hidden).toBe(
      true,
    );
    for (const className of ['summary', 'description', 'notice', 'hint']) {
      const element = elementsUnder(shadow()).find(
        (candidate) => candidate.className === className,
      );
      expect(element).toBeUndefined();
    }

    const textarea = findElement(shadow(), 'textarea');
    expect(textarea.getAttribute('placeholder')).toBeNull();
    expect(textarea.getAttribute('aria-describedby')).toBeNull();
    const removedHelper = elementsUnder(shadow()).find(
      (candidate) => candidate.className === 'comments-help',
    );
    expect(removedHelper).toBeUndefined();

    const status = findElement(shadow(), 'p', (element) => element.className === 'status');
    expect(status.textContent).toBe('');
    const saveLink = findElement(shadow(), 'a', (element) => element.className === 'primary');
    expect(saveLink.textContent).toBe('Save compiled ZIP');

    ui.destroy();
  });

  it('keeps only the required raw fallback label and Save raw ZIP action', async () => {
    const { fake, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() =>
      expect(findElement(shadow(), 'a', (element) => element.className === 'primary').hidden).toBe(
        false,
      ),
    );

    const badge = findElement(shadow(), 'span', (element) => element.className === 'badge raw');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('Raw capture — not compiled');
    const saveLink = findElement(shadow(), 'a', (element) => element.className === 'primary');
    expect(saveLink.textContent).toBe('Save raw ZIP');
    expect(saveLink.download).toBe('highlite-session-raw.zip');

    ui.destroy();
  });

  it('renders the comments group below the screenshot previews', () => {
    const { fake, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });

    const elements = elementsUnder(shadow());
    const order = (className: string): number =>
      elements.findIndex((element) => element.className === className);
    expect(order('frames')).toBeGreaterThan(-1);
    expect(order('empty')).toBeGreaterThan(order('frames'));
    expect(order('comments')).toBeGreaterThan(order('empty'));

    ui.destroy();
  });

  it('renders the comments group below the zero-frame empty state', () => {
    const { fake, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', {
      bundle: createBundle({ framePaths: [], files: {} }),
    });

    const elements = elementsUnder(shadow());
    const order = (className: string): number =>
      elements.findIndex((element) => element.className === className);
    const empty = findElement(shadow(), 'p', (element) => element.className === 'empty');
    expect(empty.hidden).toBe(false);
    expect(order('comments')).toBeGreaterThan(order('empty'));

    ui.destroy();
  });

  it('exposes an accessible, memory-only textarea and writes typed comments into the ZIP', async () => {
    const { fake, harness, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() =>
      expect(findElement(shadow(), 'a', (element) => element.className === 'primary').hidden).toBe(
        false,
      ),
    );

    const textarea = findElement(shadow(), 'textarea');
    const label = findElement(
      shadow(),
      'label',
      (element) => element.className === 'comments-label',
    );

    expect(label.textContent).toBe(EMBED_REVIEW_COMMENTS_COPY.label);
    expect(label.htmlFor).toBe(textarea.id);
    expect(textarea.id).toBe('highlite-review-comments');
    expect(textarea.maxLength).toBe(EMBED_REVIEW_COMMENTS_MAX_LENGTH);
    expect(textarea.rows).toBe(2);
    expect(textarea.spellcheck).toBe(false);
    expect(textarea.autocomplete).toBe('off');
    expect(textarea.autocapitalize).toBe('off');
    expect(textarea.getAttribute('autocorrect')).toBe('off');
    expect(textarea.getAttribute('name')).toBeNull();
    expect(textarea.getAttribute('aria-describedby')).toBeNull();

    // The dialog owns focus on open, and Tab reaches the comment field first.
    const panel = findElement(shadow(), 'div', (element) => element.className === 'panel');
    const saveLink = findElement(shadow(), 'a', (element) => element.className === 'primary');
    expect(saveLink.hidden).toBe(false);
    expect(shadow().activeElement).toBe(panel);
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(textarea);

    // Shift+Tab from the first control wraps to the save link.
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(saveLink);

    textarea.value = 'Line one\nLine two';
    textarea.fire('input');
    // The native save link cannot expose the previous, comment-free ZIP.
    expect(saveLink.hidden).toBe(true);
    expect(saveLink.getAttribute('href')).toBeNull();
    await vi.waitFor(() =>
      expect(lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]).toBeDefined(),
    );
    const blob = lastExportOptions(fake)?.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME];
    expect(await blob?.text()).toBe('Line one\nLine two');

    const beforeClear = fake.exportMock.mock.calls.length;
    textarea.value = '   ';
    textarea.fire('input');
    await vi.waitFor(() => expect(fake.exportMock).toHaveBeenCalledTimes(beforeClear + 1));
    expect(lastExportOptions(fake)?.extraFiles).toBeUndefined();

    await vi.waitFor(() => expect(saveLink.hidden).toBe(false));
    saveLink.fire('click');
    const status = findElement(shadow(), 'p', (element) => element.className === 'status');
    expect(status.textContent).toBe('');
    expect(status.getAttribute('data-tone')).toBeNull();

    harness.fire('keydown', {
      key: 'Escape',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    await vi.waitFor(() => expect(fake.discardMock).toHaveBeenCalledTimes(1));
    expect(harness.body.children[0]!.hidden).toBe(true);

    ui.destroy();
  });

  it('resets the draft and cancels its rebuild when a new capture starts', async () => {
    const { fake, harness, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() =>
      expect(findElement(shadow(), 'a', (element) => element.className === 'primary').hidden).toBe(
        false,
      ),
    );

    const textarea = findElement(shadow(), 'textarea');
    textarea.value = 'Draft for the old capture';
    textarea.fire('input');
    const callsWhileDrafting = fake.exportMock.mock.calls.length;

    fake.emit('recording-started', { sessionId: 'next', microphone: 'disabled' });
    expect(harness.body.children[0]!.hidden).toBe(true);

    await delay(30);
    expect(fake.exportMock).toHaveBeenCalledTimes(callsWhileDrafting);
    expect(fake.discardMock).not.toHaveBeenCalled();

    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() => expect(harness.body.children[0]!.hidden).toBe(false));
    expect(textarea.value).toBe('');
    expect(lastExportOptions(fake)?.extraFiles).toBeUndefined();

    ui.destroy();
  });
});

describe('mountEmbedReviewUi relay send', () => {
  function deferredSend() {
    const calls: Array<{
      extraFiles: Readonly<Record<string, Blob>> | undefined;
      signal: AbortSignal;
    }> = [];
    const pending: Array<{ resolve(): void; reject(error?: unknown): void }> = [];
    const sendCapture: EmbedReviewSendCapture = (extraFiles, signal) => {
      calls.push({ extraFiles, signal });
      return new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    };
    return { sendCapture, calls, pending };
  }

  const primarySend = (root: FakeShadowRoot): FakeElement =>
    findElement(root, 'button', (element) => element.className === 'primary');

  it('keeps a v2 raw fallback on the existing Save raw ZIP and Discard review', async () => {
    const send = deferredSend();
    const { fake, ui, shadow } = createReviewUi({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() =>
      expect(findElement(shadow(), 'a', (element) => element.className === 'primary').hidden).toBe(
        false,
      ),
    );

    const saveLink = findElement(shadow(), 'a', (element) => element.className === 'primary');
    expect(saveLink.textContent).toBe('Save raw ZIP');
    expect(saveLink.download).toBe('highlite-session-raw.zip');
    expect(primarySend(shadow()).hidden).toBe(true);
    expect(
      findElement(shadow(), 'span', (element) => element.className === 'badge raw').hidden,
    ).toBe(false);
    expect(fake.exportMock).toHaveBeenCalledTimes(1);
    expect(send.calls).toHaveLength(0);

    const discard = findElement(shadow(), 'button', (element) => element.className === 'secondary');
    expect(discard.textContent).toBe('Discard');
    discard.fire('click');
    await vi.waitFor(() => expect(fake.discardMock).toHaveBeenCalledTimes(1));

    ui.destroy();
  });

  it('sends once, disables editing, announces success, and closes with Done', async () => {
    const send = deferredSend();
    const { fake, harness, ui, shadow } = createReviewUi({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(primarySend(shadow()).hidden).toBe(false));

    const sendButton = primarySend(shadow());
    const textarea = findElement(shadow(), 'textarea');
    const status = findElement(shadow(), 'p', (element) => element.className === 'status');
    textarea.value = 'Latest review context';
    textarea.fire('input');

    sendButton.fire('click');
    sendButton.fire('click');

    expect(send.calls).toHaveLength(1);
    expect(await send.calls[0]!.extraFiles?.[EMBED_REVIEW_COMMENTS_FILE_NAME]?.text()).toBe(
      'Latest review context',
    );
    expect(sendButton.textContent).toBe(EMBED_REVIEW_SEND_COPY.sending);
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.getAttribute('aria-busy')).toBe('true');
    expect(textarea.disabled).toBe(true);
    expect(status.textContent).toBe(EMBED_REVIEW_SEND_COPY.sending);
    expect(fake.exportMock).not.toHaveBeenCalled();

    send.pending[0]!.resolve();
    await vi.waitFor(() => expect(sendButton.textContent).toBe(EMBED_REVIEW_SEND_COPY.done));

    expect(status.textContent).toBe('Capture sent.');
    expect(status.getAttribute('data-tone')).toBe('success');
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute('aria-busy')).toBeNull();
    expect(textarea.disabled).toBe(true);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(shadow().activeElement).toBe(sendButton);

    sendButton.fire('click');
    await vi.waitFor(() => expect(harness.body.children[0]!.hidden).toBe(true));
    expect(fake.discardMock).toHaveBeenCalledTimes(1);

    ui.destroy();
  });

  it('shows generic failure copy, re-enables editing, and retries', async () => {
    const send = deferredSend();
    const { fake, ui, shadow } = createReviewUi({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(primarySend(shadow()).hidden).toBe(false));

    const sendButton = primarySend(shadow());
    const textarea = findElement(shadow(), 'textarea');
    const status = findElement(shadow(), 'p', (element) => element.className === 'status');
    sendButton.fire('click');
    send.pending[0]!.reject(new Error('Relay rejected Bearer secret-token'));
    await vi.waitFor(() => expect(sendButton.textContent).toBe('Try again'));

    expect(status.textContent).toBe(EMBED_REVIEW_SEND_COPY.failed);
    expect(status.textContent).not.toContain('secret-token');
    expect(status.getAttribute('data-tone')).toBe('error');
    expect(textarea.disabled).toBe(false);
    expect(sendButton.disabled).toBe(false);
    expect(fake.discardMock).not.toHaveBeenCalled();

    sendButton.fire('click');
    expect(send.calls).toHaveLength(2);
    expect(send.calls[1]!.signal).not.toBe(send.calls[0]!.signal);
    send.pending[1]!.resolve();
    await vi.waitFor(() => expect(sendButton.textContent).toBe(EMBED_REVIEW_SEND_COPY.done));
    expect(status.textContent).toBe('Capture sent.');

    ui.destroy();
  });

  it('aborts an in-flight send on page hide without implying it was unsent', async () => {
    const send = deferredSend();
    const { fake, harness, ui, shadow } = createReviewUi({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(primarySend(shadow()).hidden).toBe(false));

    primarySend(shadow()).fire('click');
    const signal = send.calls[0]!.signal;
    harness.fireView('pagehide');
    await vi.waitFor(() => expect(harness.body.children[0]!.hidden).toBe(true));

    expect(signal.aborted).toBe(true);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);

    ui.destroy();
  });

  it('keeps the send action in the focus loop while editing is disabled', async () => {
    const send = deferredSend();
    const { fake, harness, ui, shadow } = createReviewUi({
      delivery: compiledDelivery(send.sendCapture),
    });
    fake.emit('processing-complete', { bundle: reviewBundle(COMPILED_PROCESSING) });
    await vi.waitFor(() => expect(primarySend(shadow()).hidden).toBe(false));

    const panel = findElement(shadow(), 'div', (element) => element.className === 'panel');
    const textarea = findElement(shadow(), 'textarea');
    const sendButton = primarySend(shadow());

    panel.focus();
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(textarea);

    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(sendButton);

    textarea.value = 'Send me';
    textarea.fire('input');
    sendButton.fire('click');
    expect(textarea.disabled).toBe(true);

    // With the textarea disabled, Shift+Tab from the first remaining control wraps.
    sendButton.focus();
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(
      findElement(shadow(), 'button', (element) => element.className === 'secondary'),
    );

    send.pending[0]!.resolve();
    await vi.waitFor(() => expect(sendButton.textContent).toBe(EMBED_REVIEW_SEND_COPY.done));
    ui.destroy();
  });
});

function railButton(root: FakeShadowRoot, text: string): FakeElement {
  return findElement(
    root,
    'button',
    (element) => element.className === 'rail-button' && element.textContent === text,
  );
}

/** Give the fake rail real scroll geometry so its overflow behavior is measurable. */
function layoutFrameRail(root: FakeShadowRoot, count: number): FakeElement {
  const list = findElement(root, 'ol', (element) => element.className === 'frames');
  const itemWidth = 400;
  const step = 440;
  list.clientWidth = 900;
  list.scrollWidth = count === 0 ? 0 : step * (count - 1) + itemWidth;
  list.children.forEach((item, index) => {
    item.offsetWidth = itemWidth;
    item.offsetLeft = index * step;
  });
  list.fire('scroll');
  return list;
}

async function openRailReview(frameCount: number) {
  const harness = createReviewUi();
  harness.fake.emit('processing-complete', { bundle: reviewBundleWithFrames(frameCount) });
  await vi.waitFor(() =>
    expect(
      findElement(harness.shadow(), 'a', (element) => element.className === 'primary').hidden,
    ).toBe(false),
  );
  return harness;
}

describe('mountEmbedReviewUi screenshot rail', () => {
  it('keeps six screenshots in one ordered row and adds navigation only on overflow', async () => {
    const { fake, ui, shadow } = await openRailReview(6);

    const list = findElement(shadow(), 'ol', (element) => element.className === 'frames');
    const nav = findElement(shadow(), 'div', (element) => element.className === 'frames-nav');
    const previous = railButton(shadow(), EMBED_REVIEW_FRAMES_COPY.previous);
    const next = railButton(shadow(), EMBED_REVIEW_FRAMES_COPY.next);

    expect(list.getAttribute('aria-label')).toBe(EMBED_REVIEW_FRAMES_COPY.label);
    expect(list.children).toHaveLength(6);
    expect(list.children.map((item) => item.tagName)).toEqual(Array(6).fill('li'));
    expect(
      elementsUnder(shadow())
        .filter((element) => element.tagName === 'figcaption')
        .map((element) => element.textContent),
    ).toEqual([
      'Screenshot 1',
      'Screenshot 2',
      'Screenshot 3',
      'Screenshot 4',
      'Screenshot 5',
      'Screenshot 6',
    ]);
    expect(previous.getAttribute('aria-label')).toBe(EMBED_REVIEW_FRAMES_COPY.previousLabel);
    expect(next.getAttribute('aria-label')).toBe(EMBED_REVIEW_FRAMES_COPY.nextLabel);

    // Before the row is measurably wider than its viewport, the row stays plain.
    expect(nav.hidden).toBe(true);
    expect(list.tabIndex).toBe(-1);
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);

    // Six screenshots in a single horizontal rail is real overflow.
    layoutFrameRail(shadow(), 6);
    expect(nav.hidden).toBe(false);
    expect(list.tabIndex).toBe(0);
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);

    // Next walks to the last screenshot and stops there; Previous walks back.
    for (let index = 0; index < 6; index += 1) next.fire('click');
    expect(next.disabled).toBe(true);
    expect(previous.disabled).toBe(false);
    expect(list.scrollLeft).toBe(1700);

    previous.fire('click');
    expect(next.disabled).toBe(false);
    expect(list.scrollLeft).toBe(1510);

    for (let index = 0; index < 6; index += 1) previous.fire('click');
    expect(previous.disabled).toBe(true);
    expect(list.scrollLeft).toBe(0);

    expect(fake.exportMock.mock.calls.every(([options]) => options?.download === false)).toBe(true);
    ui.destroy();
  });

  it('moves the rail with arrow, Home, and End keys only while the rail owns focus', async () => {
    const { harness, ui, shadow } = await openRailReview(6);
    const list = layoutFrameRail(shadow(), 6);
    const previous = railButton(shadow(), EMBED_REVIEW_FRAMES_COPY.previous);
    const next = railButton(shadow(), EMBED_REVIEW_FRAMES_COPY.next);

    const pressRail = (key: string): ReturnType<typeof vi.fn> => {
      const preventDefault = vi.fn();
      list.fire('keydown', { key, target: list, preventDefault, stopPropagation: vi.fn() });
      return preventDefault;
    };

    list.focus();
    expect(pressRail('ArrowRight')).toHaveBeenCalledTimes(1);
    expect(previous.disabled).toBe(false);

    for (let index = 0; index < 5; index += 1) pressRail('ArrowRight');
    expect(next.disabled).toBe(true);
    // A further Right at the last screenshot is still the rail's key, not a wrap.
    expect(pressRail('ArrowRight')).toHaveBeenCalledTimes(1);
    expect(next.disabled).toBe(true);

    pressRail('ArrowLeft');
    expect(next.disabled).toBe(false);
    pressRail('Home');
    expect(previous.disabled).toBe(true);
    expect(list.scrollLeft).toBe(0);
    pressRail('End');
    expect(next.disabled).toBe(true);
    expect(list.scrollLeft).toBe(1700);

    // Arrows typed into the comments field keep the caret behavior and never scroll.
    const textarea = findElement(shadow(), 'textarea');
    textarea.focus();
    const commentPrevent = vi.fn();
    harness.fire('keydown', {
      key: 'ArrowLeft',
      preventDefault: commentPrevent,
      stopPropagation: vi.fn(),
    });
    expect(commentPrevent).not.toHaveBeenCalled();
    expect(next.disabled).toBe(true);
    expect(list.scrollLeft).toBe(1700);

    ui.destroy();
  });

  it('keeps a lone screenshot full-width and ignores rail navigation', async () => {
    const { fake, ui, shadow } = createReviewUi();
    fake.emit('processing-complete', { bundle: reviewBundle() });
    await vi.waitFor(() =>
      expect(findElement(shadow(), 'a', (element) => element.className === 'primary').hidden).toBe(
        false,
      ),
    );

    const list = findElement(shadow(), 'ol', (element) => element.className === 'frames');
    const nav = findElement(shadow(), 'div', (element) => element.className === 'frames-nav');
    expect(list.children).toHaveLength(1);
    expect(nav.hidden).toBe(true);
    expect(list.tabIndex).toBe(-1);

    const preventDefault = vi.fn();
    list.fire('keydown', {
      key: 'ArrowRight',
      target: list,
      preventDefault,
      stopPropagation: vi.fn(),
    });
    expect(preventDefault).not.toHaveBeenCalled();

    ui.destroy();
  });

  it('adds the overflow rail and its controls to the modal focus loop', async () => {
    const { harness, ui, shadow } = await openRailReview(6);
    layoutFrameRail(shadow(), 6);

    const list = findElement(shadow(), 'ol', (element) => element.className === 'frames');
    const saveLink = findElement(shadow(), 'a', (element) => element.className === 'primary');
    const panel = findElement(shadow(), 'div', (element) => element.className === 'panel');

    panel.focus();
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(list);

    // Last dialog control wraps to the rail, and the rail wraps back to the last.
    saveLink.focus();
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(list);

    list.focus();
    harness.fire('keydown', {
      key: 'Tab',
      shiftKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(shadow().activeElement).toBe(saveLink);

    ui.destroy();
  });
});
