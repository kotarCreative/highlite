import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  createEmbedCompilerProcessor,
  EMBED_COMPILER_LIMITS,
  type CompileRunner,
} from './embed-compiler';
import { COMPILER_WORKER_SOURCE } from './embed-worker-source';

// Only embed:verify supplies a freshly built module. A leftover ignored public
// asset must not change which tests run on an ordinary checkout.
const wasmPath = process.env.HIGHLITE_VERIFY_WASM_PATH;
const fixturePath = fileURLToPath(new URL('../../../../fixtures/capture.json', import.meta.url));

const ONE_PIXEL_PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

interface WorkerReply {
  id: number;
  ok: boolean;
  payload?: Uint8Array | string;
  error?: string;
}

function createWorkerHarness(
  load: typeof fetch = async () => {
    if (!wasmPath) throw new Error('Run embed:verify to build the compiler.');
    return new Response(readFileSync(wasmPath));
  },
) {
  let onmessage: ((event: { data: unknown }) => void) | undefined;
  let resolveReply: ((reply: WorkerReply) => void) | undefined;

  const self = {
    get onmessage() {
      return onmessage;
    },
    set onmessage(value: ((event: { data: unknown }) => void) | undefined) {
      onmessage = value;
    },
    postMessage(reply: WorkerReply) {
      const resolve = resolveReply;
      resolveReply = undefined;
      resolve?.(reply);
    },
  };

  const fetchImpl = vi.fn(load);

  const context = createContext({
    self,
    fetch: fetchImpl,
    WebAssembly,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    DataView,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Error,
    isFinite,
    console,
  });
  runInContext(COMPILER_WORKER_SOURCE, context);

  const send = (message: Record<string, unknown>): Promise<WorkerReply> => {
    return new Promise((resolve, reject) => {
      if (!onmessage) {
        reject(new Error('Worker did not install an onmessage handler.'));
        return;
      }
      resolveReply = resolve;
      onmessage({ data: message });
    });
  };

  return {
    send,
    fetchCount: () => fetchImpl.mock.calls.length,
  };
}

describe('inline compiler worker asset policy', () => {
  it('revalidates the asset without cookies and releases failed loads for a later request', async () => {
    const load = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response('not wasm'));
    const worker = createWorkerHarness(load);
    const message = {
      type: 'compile',
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      limits: EMBED_COMPILER_LIMITS,
      input: '{}',
    };
    expect(await worker.send({ ...message, id: 1 })).toMatchObject({
      id: 1,
      ok: false,
      error: 'Compiler asset could not be loaded.',
    });
    expect(await worker.send({ ...message, id: 2 })).toMatchObject({
      id: 2,
      ok: false,
      error: 'Compiler asset is not a WebAssembly module.',
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledWith(
      message.wasmUrl,
      expect.objectContaining({
        cache: 'no-cache',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }),
    );
  });
});

describe.skipIf(!wasmPath)('inline compiler worker source (real wasm)', () => {
  it('instantiates the public wasm once and runs compile and render through the ABI', async () => {
    const worker = createWorkerHarness();
    const wasmUrl = 'https://portal.example.com/embed/compiler-v2.wasm';

    const compiledReply = await worker.send({
      id: 1,
      type: 'compile',
      wasmUrl,
      limits: EMBED_COMPILER_LIMITS,
      input: readFileSync(fixturePath, 'utf8'),
    });
    expect(compiledReply.ok).toBe(true);
    const compiled = JSON.parse(new TextDecoder().decode(compiledReply.payload as Uint8Array));
    expect(compiled.schemaVersion).toBe('0.1.0');
    expect(Array.isArray(compiled.keyframes)).toBe(true);
    expect(typeof compiled.summary).toBe('string');

    const renderReply = await worker.send({
      id: 2,
      type: 'render',
      wasmUrl,
      limits: EMBED_COMPILER_LIMITS,
      options: JSON.stringify({
        crop: null,
        annotations: [],
        viewport: { x: 0, y: 0, width: 100, height: 100 },
        atMs: 0,
      }),
      source: ONE_PIXEL_PNG,
    });
    expect(renderReply.ok).toBe(true);
    const png = renderReply.payload as Uint8Array;
    expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    expect(worker.fetchCount()).toBe(1);
  });

  it('rejects a request without resolved limits instead of falling back to a second copy', async () => {
    const worker = createWorkerHarness();
    const reply = await worker.send({
      id: 1,
      type: 'compile',
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      input: '{}',
    });

    expect(reply.ok).toBe(false);
    expect(reply.error).toMatch(/limits are invalid/);
  });

  it('enforces the compile input and compiled output bounds from the resolved limits', async () => {
    const worker = createWorkerHarness();
    const wasmUrl = 'https://portal.example.com/embed/compiler-v2.wasm';
    const fixture = readFileSync(fixturePath, 'utf8');

    const inputReply = await worker.send({
      id: 1,
      type: 'compile',
      wasmUrl,
      limits: { ...EMBED_COMPILER_LIMITS, maxCompileInputBytes: 8 },
      input: fixture,
    });
    expect(inputReply.ok).toBe(false);
    expect(inputReply.error).toMatch(/safety limit/);

    const outputReply = await worker.send({
      id: 2,
      type: 'compile',
      wasmUrl,
      limits: { ...EMBED_COMPILER_LIMITS, maxCompiledOutputBytes: 4 },
      input: fixture,
    });
    expect(outputReply.ok).toBe(false);
    expect(outputReply.error).toMatch(/Compiler output exceeded/);
  });

  it('enforces the render option, frame source, and rendered frame bounds', async () => {
    const worker = createWorkerHarness();
    const wasmUrl = 'https://portal.example.com/embed/compiler-v2.wasm';
    const options = JSON.stringify({
      crop: null,
      annotations: [],
      viewport: { x: 0, y: 0, width: 100, height: 100 },
      atMs: 0,
    });

    const optionsReply = await worker.send({
      id: 1,
      type: 'render',
      wasmUrl,
      limits: { ...EMBED_COMPILER_LIMITS, maxRenderOptionsBytes: 1 },
      options,
      source: ONE_PIXEL_PNG,
    });
    expect(optionsReply.ok).toBe(false);
    expect(optionsReply.error).toMatch(/safety limit/);

    const sourceReply = await worker.send({
      id: 2,
      type: 'render',
      wasmUrl,
      limits: { ...EMBED_COMPILER_LIMITS, maxFrameSourceBytes: 8 },
      options,
      source: ONE_PIXEL_PNG,
    });
    expect(sourceReply.ok).toBe(false);
    expect(sourceReply.error).toMatch(/safety limit/);

    const frameReply = await worker.send({
      id: 3,
      type: 'render',
      wasmUrl,
      limits: { ...EMBED_COMPILER_LIMITS, maxRenderedFrameBytes: 4 },
      options,
      source: ONE_PIXEL_PNG,
    });
    expect(frameReply.ok).toBe(false);
    expect(frameReply.error).toMatch(/Compiler output exceeded/);

    expect(worker.fetchCount()).toBe(1);
  });

  it('rejects a render without a frame source instead of rendering empty bytes', async () => {
    const worker = createWorkerHarness();
    const reply = await worker.send({
      id: 1,
      type: 'render',
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      limits: EMBED_COMPILER_LIMITS,
      options: JSON.stringify({
        crop: null,
        annotations: [],
        viewport: { x: 0, y: 0, width: 100, height: 100 },
        atMs: 0,
      }),
    });

    expect(reply.ok).toBe(false);
    expect(reply.error).toMatch(/frame source is invalid/);
  });

  it('reports a compiler status as an error instead of returning it as output', async () => {
    const worker = createWorkerHarness();
    const reply = await worker.send({
      id: 1,
      type: 'compile',
      wasmUrl: 'https://portal.example.com/embed/compiler-v2.wasm',
      limits: EMBED_COMPILER_LIMITS,
      input: 'not valid CompileInput JSON',
    });

    expect(reply.ok).toBe(false);
    expect(reply.error).toMatch(/status 2/);
    expect(reply.error).toMatch(/Invalid CompileInput JSON/);
  });

  it('runs the full JS processor seam against the real compiler', async () => {
    const wasmUrl = 'https://portal.example.com/embed/compiler-v2.wasm';
    const worker = createWorkerHarness();
    let nextId = 1;
    const runner: CompileRunner = {
      async compile(inputJson) {
        const reply = await worker.send({
          id: nextId++,
          type: 'compile',
          wasmUrl,
          limits: EMBED_COMPILER_LIMITS,
          input: inputJson,
        });
        if (!reply.ok) throw new Error(reply.error ?? 'compile failed');
        return reply.payload as Uint8Array;
      },
      async renderFrame(optionsJson, source) {
        const reply = await worker.send({
          id: nextId++,
          type: 'render',
          wasmUrl,
          limits: EMBED_COMPILER_LIMITS,
          options: optionsJson,
          source,
        });
        if (!reply.ok) throw new Error(reply.error ?? 'render failed');
        return reply.payload as Uint8Array;
      },
      dispose() {},
    };

    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const files: Record<string, Blob> = {};
    for (const keyframe of fixture.manifest.keyframes as Array<{ imagePath: string }>) {
      files[keyframe.imagePath] = new Blob([ONE_PIXEL_PNG], { type: 'image/png' });
    }

    const statuses: string[] = [];
    const processor = createEmbedCompilerProcessor({
      wasmUrl,
      createRunner: () => runner,
      report: (status) => statuses.push(status.phase),
    });

    const bundle = await processor.process({ manifest: fixture.manifest, files });

    expect(statuses).toEqual(['starting', 'compiling', 'rendering', 'ready']);
    expect(bundle.manifest.keyframes).toHaveLength(4);
    expect(bundle.manifest.keyframes.map((keyframe) => keyframe.imagePath)).toEqual([
      'frames/frame-01.png',
      'frames/frame-02.png',
      'frames/frame-03.png',
      'frames/frame-04.png',
    ]);
    expect(Object.keys(bundle.files).sort()).toEqual([
      'analysis.json',
      'frames/frame-01.png',
      'frames/frame-02.png',
      'frames/frame-03.png',
      'frames/frame-04.png',
      'report.json',
    ]);
    expect(bundle.summary.length).toBeGreaterThan(0);
    expect(bundle.manifest.artifacts.contactSheet).toBeUndefined();
    expect(
      (bundle as typeof bundle & { processing?: { kind: string; compiler: unknown } }).processing,
    ).toEqual({
      kind: 'compiled',
      compiler: { name: 'highlite-compiler', version: '0.1.0' },
    });
    expect(worker.fetchCount()).toBe(1);
  });
});
