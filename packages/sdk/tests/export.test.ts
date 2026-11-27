import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHighlite,
  type HighliteBundle,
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
  vi.stubGlobal('document', { title: 'Export test' });
  vi.stubGlobal('window', {
    innerWidth: 1_280,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  vi.stubGlobal('navigator', { userAgent: 'HighliteTest/1.0' });
}

/** A processor that adds nested bundle files, like a compiled or raw capture has. */
function processorWithArtifacts(): Processor {
  return {
    async process(input) {
      return {
        manifest: input.manifest,
        summary: 'Processed capture summary.',
        files: {
          ...input.files,
          'audio.webm': new Blob(['audio'], { type: 'audio/webm' }),
          'frames/0001.png': new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
        },
        processing: { kind: 'raw' },
      };
    },
  };
}

async function capture(
  options: { processor?: Processor; relay?: RelayOptions } = {},
): Promise<{ controller: ReturnType<typeof createHighlite>; bundle: HighliteBundle }> {
  const controller = createHighlite({
    ui: 'headless',
    capture: { microphone: false, frames: 'none', interactions: false },
    ...(options.processor ? { processor: options.processor } : {}),
    ...(options.relay ? { relay: options.relay } : {}),
  });
  await controller.start();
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

describe('SDK export extra files', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds a per-export file without changing bundle artifacts or leaking into later exports', async () => {
    stubSdkBrowser();
    const { controller, bundle } = await capture({ processor: processorWithArtifacts() });
    const bundleFilesBefore = Object.keys(bundle.files);
    const bundleSummaryBefore = bundle.summary;
    const manifestBefore = JSON.stringify(bundle.manifest);

    try {
      const baseline = await readArchive(await controller.export({ download: false }));
      expect(baseline.has('audio.webm')).toBe(true);
      expect(baseline.has('frames/0001.png')).toBe(true);

      const comments = new Blob(['General comments\nSecond line'], { type: 'text/plain' });
      const withComments = await readArchive(
        await controller.export({
          download: false,
          extraFiles: { 'comments.txt': comments },
        }),
      );

      const commentBytes = withComments.get('comments.txt');
      expect(commentBytes).toBeDefined();
      expect(text(commentBytes!)).toBe('General comments\nSecond line');

      const withoutComments = new Map(withComments);
      expect(withoutComments.delete('comments.txt')).toBe(true);
      expect(withoutComments).toEqual(baseline);

      const after = await readArchive(await controller.export({ download: false }));
      expect(after).toEqual(baseline);
      expect(after.has('comments.txt')).toBe(false);

      expect(Object.keys(bundle.files)).toEqual(bundleFilesBefore);
      expect(bundle.summary).toBe(bundleSummaryBefore);
      expect(JSON.stringify(bundle.manifest)).toBe(manifestBefore);
      expect(bundle.summary).not.toContain('General comments');
    } finally {
      await controller.destroy();
    }
  });

  it.each([
    ['generated manifest', { 'manifest.json': new Blob(['x']) }],
    ['generated manifest with different case', { 'MANIFEST.JSON': new Blob(['x']) }],
    ['generated summary', { 'summary.md': new Blob(['x']) }],
    ['generated web directory', { web: new Blob(['x']) }],
    ['bundle file', { 'audio.webm': new Blob(['x']) }],
    ['bundle directory', { frames: new Blob(['x']) }],
    ['parent path', { '../comments.txt': new Blob(['x']) }],
    ['nested path', { 'notes/comments.txt': new Blob(['x']) }],
    ['backslash path', { 'notes\\comments.txt': new Blob(['x']) }],
    ['nested directory name', { 'web/frames': new Blob(['x']) }],
    ['empty name', { '': new Blob(['x']) }],
    ['. name', { '.': new Blob(['x']) }],
    ['.. name', { '..': new Blob(['x']) }],
    ['surrounding whitespace', { ' comments.txt': new Blob(['x']) }],
    ['control character', { 'comments\u0000.txt': new Blob(['x']) }],
    [
      'duplicate names that differ only by case',
      { 'notes.txt': new Blob(['first']), 'Notes.txt': new Blob(['second']) },
    ],
    ['non-Blob value', { 'comments.txt': 'not a blob' as unknown as Blob }],
  ])('rejects an extra file with a %s', async (_label, extraFiles) => {
    stubSdkBrowser();
    const { controller } = await capture({ processor: processorWithArtifacts() });

    try {
      const baseline = await readArchive(await controller.export({ download: false }));
      await expect(controller.export({ download: false, extraFiles })).rejects.toThrow();

      // A rejected attachment must leave the bundle and its normal archive untouched.
      expect(await readArchive(await controller.export({ download: false }))).toEqual(baseline);
    } finally {
      await controller.destroy();
    }
  });

  it('does not attach per-export files to a relay upload', async () => {
    stubSdkBrowser();
    let uploaded: Blob | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        uploaded = init?.body as Blob;
        return new Response(JSON.stringify({ sessionId: 'session-1', status: 'queued' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const { controller } = await capture({
      processor: processorWithArtifacts(),
      relay: {
        endpoint: 'https://relay.example.com/v1/sessions',
        autoUpload: false,
      },
    });

    try {
      await controller.export({
        download: false,
        extraFiles: { 'comments.txt': new Blob(['private notes']) },
      });
      await controller.upload();

      expect(uploaded).toBeInstanceOf(Blob);
      const entries = await readArchive(uploaded!);
      expect(entries.has('comments.txt')).toBe(false);
    } finally {
      await controller.destroy();
    }
  });
});
