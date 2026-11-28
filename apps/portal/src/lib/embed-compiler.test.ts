import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HighliteManifest } from '@highlite/sdk';
import {
  createEmbedCompilerProcessor,
  EMBED_COMPILER_LIMITS,
  EmbedCompileError,
  type CompileRunner,
  type CompiledBundleJson,
  type CompiledProcessingMarker,
  type EmbedCompilerLimits,
  type RawCaptureInput,
} from './embed-compiler';
import { createEmbedCompileStatusStore } from './embed-compile-status';

const KEY_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function createManifest(): HighliteManifest {
  return {
    schemaVersion: '0.1.0',
    sessionId: 'session-test',
    createdAt: '2026-01-01T00:00:00.000Z',
    page: { initialUrl: 'https://app.example.com/checkout', title: 'Checkout' },
    viewport: { x: 0, y: 0, width: 1280, height: 800 },
    durationMs: 12_000,
    timeline: [],
    targets: [],
    annotations: [
      {
        id: 'annotation-1',
        atMs: 100,
        kind: 'circle',
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.2, y: 0.2 },
        ],
        coordinateSpace: 'viewport-normalized',
      },
    ],
    transcript: [],
    keyframes: [
      {
        id: 'k1',
        atMs: 100,
        imagePath: 'frames/0001.png',
        targetIds: [],
        annotationIds: ['annotation-1'],
        transcriptSegmentIds: [],
        reason: 'annotation',
      },
      {
        id: 'k2',
        atMs: 200,
        imagePath: 'frames/0002.png',
        targetIds: [],
        annotationIds: [],
        transcriptSegmentIds: [],
        reason: 'interaction',
      },
      {
        id: 'k3',
        atMs: 300,
        imagePath: 'frames/0003.png',
        targetIds: [],
        annotationIds: [],
        transcriptSegmentIds: [],
        reason: 'interaction',
      },
    ],
    artifacts: { audio: 'audio.webm', contactSheet: 'contact-sheet.png' },
    captureWarnings: [],
  };
}

function createCapture(): RawCaptureInput {
  const manifest = createManifest();
  return {
    manifest,
    files: {
      'frames/0001.png': new Blob(['one']),
      'frames/0002.png': new Blob(['two']),
      // Deliberately no third frame: an unselected frame must never be read.
      'audio.webm': new Blob(['audio']),
      'contact-sheet.png': new Blob(['contact']),
    },
  };
}

function createCompiled(paths = ['frames/0001.png', 'frames/0002.png']): CompiledBundleJson {
  const manifest = createManifest();
  const keyframes = paths.map((imagePath, index) => ({
    id: `k${index + 1}`,
    index: index + 1,
    atMs: (index + 1) * 100,
    imagePath,
    reason: 'interaction',
    targetIds: [],
    annotationIds: index === 0 ? ['annotation-1'] : [],
    transcriptSegmentIds: [],
    ...(index === 0 ? { crop: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } } : {}),
  }));
  return {
    schemaVersion: '0.1.0',
    manifest: {
      ...manifest,
      keyframes: keyframes.map((keyframe) => ({
        id: keyframe.id,
        atMs: keyframe.atMs,
        imagePath: keyframe.imagePath,
        targetIds: [],
        annotationIds: keyframe.annotationIds,
        transcriptSegmentIds: [],
        reason: 'interaction',
      })),
    },
    viewport: manifest.viewport,
    keyframes,
    analysis: {
      sessionId: manifest.sessionId,
      keyframes: keyframes.map((keyframe) => ({ ...keyframe })),
    },
    report: { schemaVersion: '0.1.0', actions: [] },
    summary: '# Compiled handoff\n',
    warnings: [],
    provenance: {
      compiler: { name: 'highlite-compiler', version: '0.1.0' },
      compiledAt: '2026-01-01T00:00:00.000Z',
      options: {
        maxKeyframes: 24,
        minGapMs: 500,
        clauseGapMs: 1500,
        crop: true,
        coverage: true,
        speechCues: true,
        cueWindowMs: 1200,
      },
    },
  };
}

const textEncoder = new TextEncoder();

function encodeCompiled(bundle: unknown = createCompiled()): Uint8Array {
  return textEncoder.encode(JSON.stringify(bundle));
}

interface FakeRunner {
  runner: CompileRunner;
  compile: ReturnType<typeof vi.fn>;
  renderFrame: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}

function createFakeRunner(
  options: {
    bundle?: unknown;
    bytes?: Uint8Array;
    render?: Uint8Array;
    compile?: (input: string, signal: AbortSignal) => Promise<Uint8Array>;
  } = {},
): FakeRunner {
  const compile = vi.fn(
    options.compile ??
      (async () => options.bytes ?? encodeCompiled(options.bundle ?? createCompiled())),
  );
  const renderFrame = vi.fn(async () => options.render ?? KEY_PNG);
  const dispose = vi.fn();
  return {
    runner: { compile, renderFrame, dispose } as unknown as CompileRunner,
    compile,
    renderFrame,
    dispose,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createEmbedCompilerProcessor', () => {
  it('starts the runner lazily once and renders only selected keyframes', async () => {
    const fake = createFakeRunner();
    const createRunner = vi.fn((_wasmUrl: string, _limits: EmbedCompilerLimits) => fake.runner);
    const statuses: string[] = [];
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner,
      report: (status) => statuses.push(status.phase),
    });

    expect(createRunner).not.toHaveBeenCalled();

    const bundle = await processor.process(createCapture());

    expect(createRunner).toHaveBeenCalledTimes(1);
    expect(fake.compile).toHaveBeenCalledTimes(1);
    expect(fake.renderFrame).toHaveBeenCalledTimes(2);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual(['starting', 'compiling', 'rendering', 'ready']);

    const compileInput = JSON.parse(fake.compile.mock.calls[0]![0] as string);
    expect(compileInput.manifest.sessionId).toBe('session-test');
    expect(compileInput.frames).toBeUndefined();
    expect(compileInput.viewport).toEqual({ x: 0, y: 0, width: 1280, height: 800 });

    const renderOptions = JSON.parse(fake.renderFrame.mock.calls[0]![0] as string);
    expect(renderOptions).toEqual({
      crop: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
      annotations: [expect.objectContaining({ id: 'annotation-1' })],
      viewport: { x: 0, y: 0, width: 1280, height: 800 },
      atMs: 100,
    });

    expect(Object.keys(bundle.files).sort()).toEqual([
      'analysis.json',
      'audio.webm',
      'frames/frame-01.png',
      'frames/frame-02.png',
      'report.json',
    ]);
    expect(bundle.manifest.keyframes.map((keyframe) => keyframe.imagePath)).toEqual([
      'frames/frame-01.png',
      'frames/frame-02.png',
    ]);
    expect(
      bundle.manifest.keyframes.every((keyframe) => keyframe.id === 'k1' || keyframe.id === 'k2'),
    ).toBe(true);
    expect(bundle.summary).toBe('# Compiled handoff\n');
    expect(bundle.manifest.artifacts.audio).toBe('audio.webm');
    expect(bundle.manifest.artifacts.contactSheet).toBeUndefined();
    expect((bundle.files['analysis.json'] as Blob).type).toContain('application/json');

    const resolvedLimits = createRunner.mock.calls[0]![1] as typeof EMBED_COMPILER_LIMITS;
    expect(Object.isFrozen(resolvedLimits)).toBe(true);
    expect(resolvedLimits).toEqual(EMBED_COMPILER_LIMITS);

    const processing = (bundle as typeof bundle & { processing?: CompiledProcessingMarker })
      .processing;
    expect(processing).toEqual({
      kind: 'compiled',
      compiler: { name: 'highlite-compiler', version: '0.1.0' },
    });
  });

  it('keeps every selected frame path safe and does not include unselected frames', async () => {
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    const bundle = await processor.process(createCapture());
    const files = Object.keys(bundle.files);

    expect(files).not.toContain('frames/0003.png');
    expect(files).not.toContain('contact-sheet.png');
    expect(bundle.manifest.artifacts.contactSheet).toBeUndefined();
    expect(bundle.manifest.keyframes).toHaveLength(2);
  });

  it('drops an audio artifact whose bytes are not in the capture', async () => {
    const capture = createCapture();
    delete capture.files['audio.webm'];
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    const bundle = await processor.process(capture);

    expect(bundle.manifest.artifacts.audio).toBeUndefined();
    expect(Object.keys(bundle.files)).not.toContain('audio.webm');
  });

  it.each(['comments.txt', 'Comments.txt'])(
    'renames a media artifact reserved for reviewer comments (%s)',
    async (path) => {
      const capture = createCapture();
      capture.files[path] = new Blob(['audio']);
      const fake = createFakeRunner({
        compile: async () => {
          const bundle = createCompiled();
          bundle.manifest.artifacts.audio = path;
          return encodeCompiled(bundle);
        },
      });
      const processor = createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
      });

      const bundle = await processor.process(capture);

      expect(bundle.manifest.artifacts.audio).toBe('audio.txt');
      expect(Object.keys(bundle.files)).toContain('audio.txt');
      expect(Object.keys(bundle.files)).not.toContain(path);
      expect(Object.keys(bundle.files)).not.toContain('comments.txt');
    },
  );

  it.each([
    ['audio', 'WEB', 'audio.webm'],
    ['audio', 'Frames', 'audio.webm'],
    ['video', 'Web', 'video.mp4'],
    ['video', 'FRAMES', 'video.mp4'],
  ] as const)(
    'renames an extensionless %s artifact that uses a reserved root name (%s)',
    async (kind, path, expected) => {
      const capture = createCapture();
      capture.files[path] = new Blob([kind]);
      const fake = createFakeRunner({
        compile: async () => {
          const bundle = createCompiled();
          bundle.manifest.artifacts[kind] = path;
          return encodeCompiled(bundle);
        },
      });
      const processor = createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
      });

      const bundle = await processor.process(capture);
      const names = Object.keys(bundle.files);

      expect(bundle.manifest.artifacts[kind]).toBe(expected);
      expect(names).toContain(expected);
      expect(names).not.toContain(path);
      const rootNames = names.map((name) => name.toLowerCase());
      expect(rootNames).not.toContain('web');
      expect(rootNames).not.toContain('frames');
    },
  );

  it('detects an audio/video collision case-insensitively', async () => {
    const audioPath = 'recordings/Audio.webm';
    const videoPath = 'recordings/audio.webm';
    const capture = createCapture();
    capture.files[audioPath] = new Blob(['audio']);
    capture.files[videoPath] = new Blob(['video']);
    const fake = createFakeRunner({
      compile: async () => {
        const bundle = createCompiled();
        bundle.manifest.artifacts.audio = audioPath;
        bundle.manifest.artifacts.video = videoPath;
        return encodeCompiled(bundle);
      },
    });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    const bundle = await processor.process(capture);

    expect(bundle.manifest.artifacts.audio).toBe('Audio.webm');
    expect(bundle.manifest.artifacts.video).toBe('video-audio.webm');
    const names = Object.keys(bundle.files);
    expect(names).toContain('Audio.webm');
    expect(names).toContain('video-audio.webm');
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
  });

  it('keeps a collision-renamed media name within the 121-byte archive cap', async () => {
    // 116 + 5 = 121 bytes, the relay's maximum media name.
    const audioName = `${'A'.repeat(116)}.webm`;
    const videoName = `${'a'.repeat(116)}.webm`;
    const capture = createCapture();
    capture.files[audioName] = new Blob(['audio']);
    capture.files[videoName] = new Blob(['video']);
    const fake = createFakeRunner({
      compile: async () => {
        const bundle = createCompiled();
        bundle.manifest.artifacts.audio = audioName;
        bundle.manifest.artifacts.video = videoName;
        return encodeCompiled(bundle);
      },
    });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    const bundle = await processor.process(capture);
    const audio = bundle.manifest.artifacts.audio!;
    const video = bundle.manifest.artifacts.video!;

    // The first media name fits the cap exactly and is kept as-is.
    expect(audio).toBe(audioName);
    expect(textEncoder.encode(audio).byteLength).toBe(121);
    expect(video).not.toBe(videoName);
    expect(video.startsWith('video-')).toBe(true);
    expect(video.endsWith('.webm')).toBe(true);
    expect(textEncoder.encode(video).byteLength).toBeLessThanOrEqual(121);
    expect(new Set([audio.toLowerCase(), video.toLowerCase()]).size).toBe(2);
    expect(Object.keys(bundle.files)).toContain(audio);
    expect(Object.keys(bundle.files)).toContain(video);
  });

  it('fails closed when a selected frame is missing and still disposes the runner', async () => {
    const capture = createCapture();
    delete capture.files['frames/0002.png'];
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    await expect(processor.process(capture)).rejects.toBeInstanceOf(EmbedCompileError);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-PNG render output instead of passing it off as compiled evidence', async () => {
    const fake = createFakeRunner({ render: new Uint8Array([1, 2, 3]) });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/PNG/);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('reports a failed status and rejects invalid compiler output', async () => {
    const statuses: string[] = [];
    const fake = createFakeRunner({ bundle: { summary: 42 } });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      report: (status) => statuses.push(status.phase),
    });

    await expect(processor.process(createCapture())).rejects.toBeInstanceOf(EmbedCompileError);
    expect(statuses).toEqual(['starting', 'compiling', 'failed']);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('times out a hung compile, reports failure, and disposes the runner', async () => {
    const fake = createFakeRunner({
      compile: () => new Promise<Uint8Array>(() => {}),
    });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { compileTimeoutMs: 5 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/too long/);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('stops the whole capture at an absolute deadline instead of accumulating frame timeouts', async () => {
    vi.useFakeTimers();
    const fake = createFakeRunner({
      compile: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40_000));
        return encodeCompiled();
      },
    });
    fake.renderFrame.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      return KEY_PNG;
    });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { totalTimeoutMs: 60_000, compileTimeoutMs: 55_000, frameTimeoutMs: 20_000 },
    });

    const processing = processor.process(createCapture());
    const rejection = expect(processing).rejects.toThrow(/too long/);

    await vi.advanceTimersByTimeAsync(40_000);
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;

    expect(fake.renderFrame).toHaveBeenCalledTimes(2);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('requires positive timeout limits', () => {
    const fake = createFakeRunner();
    expect(() =>
      createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
        limits: { totalTimeoutMs: 0 },
      }),
    ).toThrow(/positive/);
    expect(() =>
      createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
        limits: { frameTimeoutMs: Number.NaN },
      }),
    ).toThrow(/positive/);
  });

  it('requires positive byte and frame limits', () => {
    const fake = createFakeRunner();
    expect(() =>
      createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
        limits: { maxCompiledOutputBytes: 0 },
      }),
    ).toThrow(/positive integer/);
    expect(() =>
      createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
        limits: { maxFrameSourceBytes: 12.5 },
      }),
    ).toThrow(/positive integer/);
    expect(() =>
      createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
        limits: { maxSelectedFrames: 0 },
      }),
    ).toThrow(/positive integer/);
  });

  it('enforces the compile input bound before creating a runner', async () => {
    const fake = createFakeRunner();
    const createRunner = vi.fn(() => fake.runner);
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner,
      limits: { maxCompileInputBytes: 1 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/limit/);
    expect(createRunner).not.toHaveBeenCalled();
  });

  it('checks compiled output size before decoding or parsing, for any runner', async () => {
    // Non-JSON bytes prove the size check wins over a decode/parse error.
    const fake = createFakeRunner({ bytes: new Uint8Array(16) });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { maxCompiledOutputBytes: 8 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/compiled bundle output/);
    expect(fake.renderFrame).not.toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects a runner result that is not raw bytes', async () => {
    const fake = createFakeRunner({
      compile: async () => ({ summary: 'not bytes' }) as unknown as Uint8Array,
    });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/invalid response/);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('fails closed when compiled provenance has no compiler identity', async () => {
    const fake = createFakeRunner({
      compile: async () => {
        const bundle = createCompiled() as CompiledBundleJson & { provenance?: unknown };
        delete bundle.provenance;
        return encodeCompiled(bundle);
      },
    });
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/identity/);
    expect(fake.renderFrame).not.toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty compiler name or version from provenance', async () => {
    for (const provenance of [
      { compiler: { name: '', version: '0.1.0' } },
      { compiler: { name: 'highlite-compiler', version: '' } },
    ]) {
      const fake = createFakeRunner({
        compile: async () => {
          const bundle = createCompiled();
          (bundle as Record<string, unknown>).provenance = provenance;
          return encodeCompiled(bundle);
        },
      });
      const processor = createEmbedCompilerProcessor({
        wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
        createRunner: () => fake.runner,
      });

      await expect(processor.process(createCapture())).rejects.toThrow(/invalid compiler/);
      expect(fake.dispose).toHaveBeenCalledTimes(1);
    }
  });

  it('enforces render option bounds before rendering', async () => {
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { maxRenderOptionsBytes: 1 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/limit/);
    expect(fake.renderFrame).not.toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('enforces rendered frame bounds', async () => {
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { maxRenderedFrameBytes: 1 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/limit/);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('enforces frame source bounds before sending bytes to the runner', async () => {
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { maxFrameSourceBytes: 1 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/limit/);
    expect(fake.renderFrame).not.toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('enforces the selected-frame budget', async () => {
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      limits: { maxSelectedFrames: 1 },
    });

    await expect(processor.process(createCapture())).rejects.toThrow(/more frames/);
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not let a failing status listener break compilation', async () => {
    const fake = createFakeRunner();
    const processor = createEmbedCompilerProcessor({
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      createRunner: () => fake.runner,
      report: () => {
        throw new Error('UI listener failed');
      },
    });

    await expect(processor.process(createCapture())).resolves.toBeTruthy();
  });
});

describe('createEmbedCompileStatusStore', () => {
  it('starts idle and notifies subscribers without one listener breaking others', () => {
    const store = createEmbedCompileStatusStore();
    expect(store.get().phase).toBe('idle');

    const seen: string[] = [];
    store.subscribe(() => {
      throw new Error('bad listener');
    });
    const unsubscribe = store.subscribe((status) => seen.push(status.phase));

    store.set({ phase: 'compiling', message: 'working' });
    expect(seen).toEqual(['compiling']);
    expect(store.get().message).toBe('working');

    unsubscribe();
    store.set({ phase: 'ready', message: 'ready' });
    expect(seen).toEqual(['compiling']);
  });
});
