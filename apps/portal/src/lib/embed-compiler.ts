import type { BundleProcessing, HighliteBundle, HighliteManifest, Processor } from '@highlite/sdk';
import {
  EMBED_COMPILE_MESSAGES,
  renderingStatus,
  type EmbedCompileStatus,
} from './embed-compile-status';
import { COMPILER_WORKER_SOURCE } from './embed-worker-source';

/**
 * Bounded, non-negotiable limits for the browser compiler. They protect the
 * host page from a malformed capture, a runaway Rust build, or a worker that
 * never answers. This object is the single owner of every byte, frame, and
 * timeout bound: the processor validates inputs and the compiled result, and
 * passes the same resolved object to the runner and its worker. The Rust ABI's
 * own hard caps stay in `crates/highlite-compiler-wasm` and are not restated
 * here.
 */
export interface EmbedCompilerLimits {
  maxCompileInputBytes: number;
  maxRenderOptionsBytes: number;
  maxFrameSourceBytes: number;
  maxRenderedFrameBytes: number;
  maxCompiledOutputBytes: number;
  maxSelectedFrames: number;
  compileTimeoutMs: number;
  frameTimeoutMs: number;
  totalTimeoutMs: number;
}

export const EMBED_COMPILER_LIMITS: EmbedCompilerLimits = Object.freeze({
  maxCompileInputBytes: 8 * 1024 * 1024,
  maxRenderOptionsBytes: 1024 * 1024,
  maxFrameSourceBytes: 25 * 1024 * 1024,
  maxRenderedFrameBytes: 32 * 1024 * 1024,
  maxCompiledOutputBytes: 64 * 1024 * 1024,
  maxSelectedFrames: 24,
  compileTimeoutMs: 45_000,
  frameTimeoutMs: 20_000,
  totalTimeoutMs: 60_000,
});

export interface RawCaptureInput {
  manifest: HighliteManifest;
  files: Record<string, Blob>;
}

export interface EmbedCompileInputJson {
  manifest: HighliteManifest;
  viewport?: NonNullable<HighliteManifest['viewport']>;
}

export interface NormalizedRectJson {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompiledKeyframeJson {
  id: string;
  index: number;
  atMs: number;
  imagePath: string;
  targetIds: string[];
  annotationIds: string[];
  transcriptSegmentIds: string[];
  reason?: string;
  crop?: NormalizedRectJson | null;
  [key: string]: unknown;
}

export interface CompiledAnalysisJson {
  keyframes?: CompiledKeyframeJson[];
  [key: string]: unknown;
}

export interface CompiledBundleJson {
  manifest: HighliteManifest;
  viewport?: NonNullable<HighliteManifest['viewport']> | null;
  keyframes: CompiledKeyframeJson[];
  analysis?: CompiledAnalysisJson;
  report: Record<string, unknown>;
  summary: string;
  warnings?: string[];
  [key: string]: unknown;
}

export interface RenderFrameRequestJson {
  crop: NormalizedRectJson | null;
  annotations: HighliteManifest['annotations'];
  viewport: NonNullable<HighliteManifest['viewport']> | null;
  atMs: number;
}

/**
 * Marks a fully successful browser-compiled result. The shape mirrors the SDK's
 * optional `HighliteBundle.processing` union. A processor sets `kind:
 * 'compiled'` only after every selected frame rendered; a failure never returns
 * a bundle, so a raw SDK bundle can never be relabeled here.
 */
export type CompiledProcessingMarker = Extract<BundleProcessing, { kind: 'compiled' }>;

/**
 * Low-width transport seam. A runner moves raw bytes across a worker boundary;
 * it never decodes or parses compiler output. The processor owns serialization,
 * every limit check, and output mapping, so replacing the runner cannot bypass
 * them.
 */
export interface CompileRunner {
  compile(inputJson: string, signal: AbortSignal): Promise<Uint8Array>;
  renderFrame(optionsJson: string, source: Uint8Array, signal: AbortSignal): Promise<Uint8Array>;
  dispose(): void;
}

/** The resolved limits are passed to every runner, including the default worker. */
export type CompileRunnerFactory = (wasmUrl: string, limits: EmbedCompilerLimits) => CompileRunner;

export interface EmbedCompilerOptions {
  /** Fixed, public `/embed/compiler-v2.wasm` URL; never carries session data. */
  wasmUrl: string;
  createRunner?: CompileRunnerFactory;
  report?: (status: EmbedCompileStatus) => void;
  limits?: Partial<EmbedCompilerLimits>;
}

export class EmbedCompileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'EmbedCompileError';
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * The reviewed archive's media cap. Match the relay's closed layout: one flat
 * ASCII name of at most 121 bytes, so a collision rename must stay inside it.
 */
const MAX_ARCHIVE_MEDIA_NAME_BYTES = 121;

const RESERVED_ARCHIVE_NAMES = new Set([
  'manifest.json',
  'summary.md',
  'report.json',
  'analysis.json',
  'bundle.json',
  'scrawl.json',
  'contact-sheet.png',
  // Reserved for the review save path's optional notes; media with this name is renamed.
  'comments.txt',
  // Root directory entries in the reviewed archive. A flat media file with
  // either name sits beside that directory and is rejected as a duplicate.
  'web',
  'frames',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertByteLength(label: string, bytes: number, limit: number): void {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new EmbedCompileError(`The ${label} is not a valid byte length.`);
  }
  if (bytes > limit) {
    throw new EmbedCompileError(`The ${label} exceeds the browser compiler limit.`);
  }
}

function readString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new EmbedCompileError(`The compiler returned an invalid ${label}.`);
  }
  return value;
}

function readNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new EmbedCompileError(`The compiler returned an invalid ${label}.`);
  }
  return value;
}

function readStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new EmbedCompileError(`The compiler returned an invalid ${label}.`);
  }
  return value as string[];
}

function readCompiledKeyframe(value: unknown): CompiledKeyframeJson {
  if (!isRecord(value)) {
    throw new EmbedCompileError('The compiler returned an invalid keyframe.');
  }
  const crop = value.crop;
  if (crop !== undefined && crop !== null && !isRecord(crop)) {
    throw new EmbedCompileError('The compiler returned an invalid frame crop.');
  }
  return {
    ...value,
    id: readString(value.id, 'keyframe id'),
    index: readNumber(value.index, 'keyframe index'),
    atMs: readNumber(value.atMs, 'keyframe time'),
    imagePath: readString(value.imagePath, 'keyframe path'),
    targetIds: readStringArray(value.targetIds, 'keyframe target ids'),
    annotationIds: readStringArray(value.annotationIds, 'keyframe annotation ids'),
    transcriptSegmentIds: readStringArray(value.transcriptSegmentIds, 'keyframe transcript ids'),
    ...(crop === undefined ? {} : { crop: crop as NormalizedRectJson | null }),
  };
}

function readCompiledBundle(value: unknown, maxSelectedFrames: number): CompiledBundleJson {
  if (!isRecord(value)) {
    throw new EmbedCompileError('The compiler returned an invalid bundle.');
  }
  if (!isRecord(value.manifest)) {
    throw new EmbedCompileError('The compiler returned an invalid manifest.');
  }
  const manifest = value.manifest;
  if (!Array.isArray(manifest.keyframes)) {
    throw new EmbedCompileError('The compiled manifest has no keyframe list.');
  }
  if (!Array.isArray(manifest.annotations)) {
    throw new EmbedCompileError('The compiled manifest has no annotation list.');
  }
  if (!isRecord(manifest.artifacts)) {
    throw new EmbedCompileError('The compiled manifest has no artifact list.');
  }
  if (!Array.isArray(value.keyframes)) {
    throw new EmbedCompileError('The compiler returned no keyframe list.');
  }
  if (value.keyframes.length > maxSelectedFrames) {
    throw new EmbedCompileError('The compiler selected more frames than the browser allows.');
  }
  const keyframes = value.keyframes.map(readCompiledKeyframe);
  if (manifest.keyframes.length !== keyframes.length) {
    throw new EmbedCompileError('The compiled manifest and keyframe list disagree.');
  }
  const ids = new Set<string>();
  for (const keyframe of keyframes) {
    if (ids.has(keyframe.id)) {
      throw new EmbedCompileError('The compiler returned duplicate keyframe ids.');
    }
    ids.add(keyframe.id);
  }
  if (!isRecord(value.report)) {
    throw new EmbedCompileError('The compiler returned an invalid report.');
  }
  const summary = readString(value.summary, 'summary');
  const analysis = value.analysis;
  if (analysis !== undefined && !isRecord(analysis)) {
    throw new EmbedCompileError('The compiler returned an invalid analysis.');
  }
  if (isRecord(analysis) && analysis.keyframes !== undefined) {
    if (!Array.isArray(analysis.keyframes)) {
      throw new EmbedCompileError('The compiler returned an invalid analysis frame list.');
    }
    analysis.keyframes = analysis.keyframes.map(readCompiledKeyframe);
  }

  return {
    ...value,
    manifest: manifest as unknown as HighliteManifest,
    keyframes,
    report: value.report,
    summary,
    ...(isRecord(analysis) ? { analysis: analysis as CompiledAnalysisJson } : {}),
  } as CompiledBundleJson;
}

/**
 * Read the compiler identity the Rust bundle already reports. This is minimal
 * provenance validation, not a new schema: the canonical compiler owns
 * provenance, and the browser only copies its name and version into the bundle
 * marker. A successful compile without that identity fails closed rather than
 * returning evidence whose origin is unknown.
 */
function readCompiledProcessing(value: unknown): CompiledProcessingMarker {
  if (!isRecord(value) || !isRecord(value.compiler)) {
    throw new EmbedCompileError('The compiler did not report its identity.');
  }
  const compiler = value.compiler;
  return {
    kind: 'compiled',
    compiler: {
      name: readString(compiler.name, 'compiler name'),
      version: readString(compiler.version, 'compiler version'),
    },
  };
}

/**
 * A runner may be injected, so the processor — not the worker transport — must
 * reject a non-byte result and check the raw output length before decoding or
 * parsing it.
 */
function readRunnerBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new EmbedCompileError('The compiler returned an invalid response.');
  }
  return value;
}

function parseCompiledBundle(bytes: Uint8Array, limit: number): unknown {
  assertByteLength('compiled bundle output', bytes.byteLength, limit);
  try {
    return JSON.parse(textDecoder.decode(bytes));
  } catch (error) {
    throw new EmbedCompileError('The compiler returned malformed JSON.', { cause: error });
  }
}

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((value, index) => bytes[index] === value)
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

async function withTimeout<T>(
  label: string,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new EmbedCompileError(`The ${label} took too long.`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Bound one operation by both its own timeout and the whole capture deadline.
 * Without the second bound, 24 frames times a 20-second frame timeout could
 * keep a tab compiling for many minutes.
 */
async function withDeadline<T>(
  label: string,
  operationTimeoutMs: number,
  deadline: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    throw new EmbedCompileError(`The ${label} took too long.`);
  }
  return withTimeout(label, Math.min(operationTimeoutMs, remainingMs), operation);
}

function assertBeforeDeadline(label: string, deadline: number): void {
  if (Date.now() >= deadline) {
    throw new EmbedCompileError(`The ${label} took too long.`);
  }
}

const BYTE_LIMIT_NAMES = [
  'maxCompileInputBytes',
  'maxRenderOptionsBytes',
  'maxFrameSourceBytes',
  'maxRenderedFrameBytes',
  'maxCompiledOutputBytes',
] as const;

function validateLimits(limits: EmbedCompilerLimits): void {
  for (const name of BYTE_LIMIT_NAMES) {
    const value = limits[name];
    if (!Number.isInteger(value) || value <= 0) {
      throw new EmbedCompileError(`The ${name} browser compiler limit must be a positive integer.`);
    }
  }
  if (!Number.isInteger(limits.maxSelectedFrames) || limits.maxSelectedFrames <= 0) {
    throw new EmbedCompileError(
      'The maxSelectedFrames browser compiler limit must be a positive integer.',
    );
  }
  for (const name of ['compileTimeoutMs', 'frameTimeoutMs', 'totalTimeoutMs'] as const) {
    const value = limits[name];
    if (!Number.isFinite(value) || value <= 0) {
      throw new EmbedCompileError(`The ${name} browser compiler limit must be a positive number.`);
    }
  }
}

function mediaExtension(path: string, fallback: string): string {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(path);
  return match ? match[1]!.toLowerCase() : fallback;
}

function isReservedArchiveName(name: string): boolean {
  return RESERVED_ARCHIVE_NAMES.has(name.toLowerCase());
}

/**
 * Resolve a manifest artifact path to one safe flat ZIP name. Capture paths are
 * never trusted as ZIP paths: only the basename survives, and collisions with
 * generated report files or the archive's root directories are renamed.
 */
function archiveMediaName(path: string, kind: 'audio' | 'video'): string {
  const base = path.split(/[\\/]/).filter(Boolean).pop() ?? '';
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(base) && !isReservedArchiveName(base)) {
    return base;
  }
  return `${kind}.${mediaExtension(base, kind === 'audio' ? 'webm' : 'mp4')}`;
}

/**
 * Trim a collision-renamed media name back to the archive's media cap. Media
 * names are ASCII, so the character budget is also the byte budget; keep a
 * short extension when the name has one so the artifact stays recognizable.
 */
function boundedMediaName(name: string): string {
  if (name.length <= MAX_ARCHIVE_MEDIA_NAME_BYTES) return name;
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? '';
  const head = name.slice(0, MAX_ARCHIVE_MEDIA_NAME_BYTES - extension.length);
  return `${head}${extension}`;
}

/**
 * ZIP readers on case-insensitive filesystems and the reviewed archive's
 * duplicate check treat `Audio.webm` and `audio.webm` as the same entry.
 */
function hasArchiveName(files: Record<string, Blob>, name: string): boolean {
  const reservation = name.toLowerCase();
  return Object.keys(files).some((existing) => existing.toLowerCase() === reservation);
}

function addMediaFile(
  files: Record<string, Blob>,
  capture: RawCaptureInput,
  path: string | undefined,
  kind: 'audio' | 'video',
): string | undefined {
  if (!path) return undefined;
  const source = capture.files[path];
  if (!source) return undefined;
  const canonical = archiveMediaName(path, kind);
  let name = canonical;
  for (let attempt = 1; hasArchiveName(files, name); attempt += 1) {
    const prefix = attempt === 1 ? `${kind}-` : `${kind}-${attempt}-`;
    name = boundedMediaName(`${prefix}${canonical}`);
  }
  files[name] = source;
  return name;
}

function jsonBlob(value: unknown): Blob {
  return new Blob([JSON.stringify(value)], { type: 'application/json;charset=utf-8' });
}

function reportStatus(report: EmbedCompilerOptions['report'], status: EmbedCompileStatus): void {
  try {
    report?.(status);
  } catch {
    // Status is presentation only; never let it break compilation.
  }
}

/**
 * Turn the SDK's raw capture into the canonical Rust-compiled bundle, then let
 * the SDK's existing ZIP export package the result. The worker starts lazily in
 * the first `process()` call, after capture has stopped.
 */
export function createEmbedCompilerProcessor(options: EmbedCompilerOptions): Processor {
  const limits: EmbedCompilerLimits = Object.freeze({
    ...EMBED_COMPILER_LIMITS,
    ...options.limits,
  });
  const createRunner = options.createRunner ?? createWorkerCompileRunner;
  validateLimits(limits);

  return {
    async process(capture: RawCaptureInput): Promise<HighliteBundle> {
      reportStatus(options.report, {
        phase: 'starting',
        message: EMBED_COMPILE_MESSAGES.starting,
      });

      const deadline = Date.now() + limits.totalTimeoutMs;
      let runner: CompileRunner | undefined;
      try {
        const compileInput: EmbedCompileInputJson = {
          manifest: capture.manifest,
          ...(capture.manifest.viewport ? { viewport: capture.manifest.viewport } : {}),
        };
        const compileJson = JSON.stringify(compileInput);
        assertByteLength(
          'compiled capture input',
          textEncoder.encode(compileJson).byteLength,
          limits.maxCompileInputBytes,
        );

        runner = createRunner(options.wasmUrl, limits);
        reportStatus(options.report, {
          phase: 'compiling',
          message: EMBED_COMPILE_MESSAGES.compiling,
        });

        const compiledBytes = await withDeadline(
          'compilation',
          limits.compileTimeoutMs,
          deadline,
          (signal) => runner!.compile(compileJson, signal),
        );
        // Check the raw size before decoding or parsing, for every runner.
        const rawBundle = parseCompiledBundle(
          readRunnerBytes(compiledBytes),
          limits.maxCompiledOutputBytes,
        );
        const compiled = readCompiledBundle(rawBundle, limits.maxSelectedFrames);
        const processing = readCompiledProcessing(compiled.provenance);

        const annotationById = new Map(
          compiled.manifest.annotations.map((annotation) => [annotation.id, annotation]),
        );
        const selectedFrames = compiled.keyframes.length;
        reportStatus(options.report, renderingStatus(selectedFrames));

        const files: Record<string, Blob> = {};
        const pathsById = new Map<string, string>();
        const orderedPaths: string[] = [];

        for (const [position, keyframe] of compiled.keyframes.entries()) {
          assertBeforeDeadline('frame rendering', deadline);
          const source = capture.files[keyframe.imagePath];
          if (!source) {
            throw new EmbedCompileError('A selected keyframe is missing from the capture.');
          }
          assertByteLength('selected frame source', source.size, limits.maxFrameSourceBytes);
          const sourceBytes = new Uint8Array(await source.arrayBuffer());
          assertByteLength(
            'selected frame source',
            sourceBytes.byteLength,
            limits.maxFrameSourceBytes,
          );

          const annotations = keyframe.annotationIds
            .map((id) => annotationById.get(id))
            .filter(
              (annotation): annotation is HighliteManifest['annotations'][number] =>
                annotation !== undefined,
            );
          const renderRequest: RenderFrameRequestJson = {
            crop: keyframe.crop ?? null,
            annotations,
            viewport: compiled.viewport ?? compiled.manifest.viewport ?? null,
            atMs: keyframe.atMs,
          };
          const renderJson = JSON.stringify(renderRequest);
          assertByteLength(
            'frame render options',
            textEncoder.encode(renderJson).byteLength,
            limits.maxRenderOptionsBytes,
          );

          const rendered = await withDeadline(
            'frame rendering',
            limits.frameTimeoutMs,
            deadline,
            (signal) => runner!.renderFrame(renderJson, sourceBytes, signal),
          );
          assertByteLength('rendered frame', rendered.byteLength, limits.maxRenderedFrameBytes);
          if (!isPng(rendered)) {
            throw new EmbedCompileError('The compiler returned a frame that is not a PNG image.');
          }

          const path = `frames/frame-${String(position + 1).padStart(2, '0')}.png`;
          files[path] = new Blob([new Uint8Array(rendered)], { type: 'image/png' });
          pathsById.set(keyframe.id, path);
          orderedPaths.push(path);
        }

        // Rewrite only the selected frames to safe, flat bundle paths. Report
        // evidence keeps keyframe ids, so it stays valid without path rewriting.
        compiled.keyframes.forEach((keyframe, position) => {
          keyframe.imagePath = orderedPaths[position]!;
        });
        compiled.manifest.keyframes.forEach((keyframe) => {
          const path = pathsById.get(keyframe.id);
          if (!path) {
            throw new EmbedCompileError('The compiled manifest contains an unknown keyframe.');
          }
          keyframe.imagePath = path;
        });
        for (const keyframe of compiled.analysis?.keyframes ?? []) {
          const path = pathsById.get(keyframe.id);
          if (path) keyframe.imagePath = path;
        }

        const artifacts = compiled.manifest.artifacts;
        delete artifacts.contactSheet;
        artifacts.audio = addMediaFile(files, capture, artifacts.audio, 'audio');
        artifacts.video = addMediaFile(files, capture, artifacts.video, 'video');

        files['report.json'] = jsonBlob(compiled.report);
        if (compiled.analysis) files['analysis.json'] = jsonBlob(compiled.analysis);

        reportStatus(options.report, {
          phase: 'ready',
          message: EMBED_COMPILE_MESSAGES.ready,
        });

        return Object.assign(
          {
            manifest: compiled.manifest,
            summary: compiled.summary,
            files,
          } satisfies HighliteBundle,
          { processing },
        );
      } catch (error) {
        reportStatus(options.report, {
          phase: 'failed',
          message: EMBED_COMPILE_MESSAGES.failed,
        });
        if (error instanceof EmbedCompileError) throw error;
        if (isAbortError(error)) {
          throw new EmbedCompileError('The on-device compiler was cancelled.', { cause: error });
        }
        throw new EmbedCompileError('The on-device compiler failed.', { cause: error });
      } finally {
        try {
          runner?.dispose();
        } catch {
          // Disposal must not mask the compilation result.
        }
      }
    },
  };
}

interface PendingWorkerCall {
  resolve(value: Uint8Array): void;
  reject(reason: Error): void;
  cleanup(): void;
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new EmbedCompileError('The compiler worker returned an invalid response.');
}

/**
 * The real runner. It creates one Blob worker lazily on the first compile call,
 * reuses it for every selected frame, and terminates it on disposal.
 */
export function createWorkerCompileRunner(
  wasmUrl: string,
  limits: EmbedCompilerLimits = EMBED_COMPILER_LIMITS,
): CompileRunner {
  let worker: Worker | undefined;
  let blobUrl: string | undefined;
  let nextId = 1;
  let disposed = false;
  const pending = new Map<number, PendingWorkerCall>();

  const rejectAll = (message: string): void => {
    for (const [id, call] of pending) {
      pending.delete(id);
      call.cleanup();
      call.reject(new EmbedCompileError(message));
    }
  };

  const ensureWorker = (): Worker => {
    if (disposed) throw new EmbedCompileError('The compiler worker is disposed.');
    if (worker) return worker;
    if (typeof Worker === 'undefined' || typeof URL?.createObjectURL !== 'function') {
      throw new EmbedCompileError('This browser cannot start the on-device compiler worker.');
    }
    const blob = new Blob([COMPILER_WORKER_SOURCE], { type: 'text/javascript' });
    blobUrl = URL.createObjectURL(blob);
    try {
      worker = new Worker(blobUrl);
    } catch (error) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = undefined;
      throw new EmbedCompileError('The compiler worker could not start.', { cause: error });
    }
    worker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as
        | { id?: unknown; ok?: unknown; payload?: unknown; error?: unknown }
        | undefined;
      if (!data || typeof data.id !== 'number') return;
      const call = pending.get(data.id);
      if (!call) return;
      pending.delete(data.id);
      call.cleanup();
      if (data.ok === true) {
        try {
          call.resolve(toBytes(data.payload));
        } catch (error) {
          call.reject(
            new EmbedCompileError('The compiler worker returned an invalid response.', {
              cause: error,
            }),
          );
        }
        return;
      }
      call.reject(
        new EmbedCompileError(
          typeof data.error === 'string' ? data.error : 'The compiler worker failed.',
        ),
      );
    });
    worker.addEventListener('error', () => {
      rejectAll('The compiler worker stopped unexpectedly.');
      worker?.terminate();
      worker = undefined;
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = undefined;
      }
    });
    return worker;
  };

  const call = (
    message: Record<string, unknown>,
    transfer: Transferable[],
    signal: AbortSignal,
  ): Promise<Uint8Array> => {
    return new Promise<Uint8Array>((resolve, reject) => {
      if (signal.aborted) {
        reject(new EmbedCompileError('The compiler operation was cancelled.'));
        return;
      }
      let activeWorker: Worker;
      try {
        activeWorker = ensureWorker();
      } catch (error) {
        reject(error instanceof Error ? error : new EmbedCompileError('The worker failed.'));
        return;
      }

      const id = nextId++;
      const onAbort = (): void => {
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        entry.cleanup();
        entry.reject(new EmbedCompileError('The compiler operation was cancelled.'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      pending.set(id, {
        resolve,
        reject,
        cleanup: () => signal.removeEventListener('abort', onAbort),
      });
      try {
        activeWorker.postMessage({ ...message, id }, transfer);
      } catch (error) {
        const entry = pending.get(id);
        if (entry) {
          pending.delete(id);
          entry.cleanup();
        }
        reject(new EmbedCompileError('The compiler request could not be sent.', { cause: error }));
      }
    });
  };

  return {
    async compile(inputJson: string, signal: AbortSignal): Promise<Uint8Array> {
      // Raw bytes only: the processor owns the size check, decoding, and
      // parsing so an injected runner cannot bypass them.
      return call({ type: 'compile', wasmUrl, limits, input: inputJson }, [], signal);
    },
    async renderFrame(
      optionsJson: string,
      source: Uint8Array,
      signal: AbortSignal,
    ): Promise<Uint8Array> {
      const messageSource = new Uint8Array(source);
      return call(
        {
          type: 'render',
          wasmUrl,
          limits,
          options: optionsJson,
          source: messageSource,
        },
        [messageSource.buffer],
        signal,
      );
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      rejectAll('The compiler worker was disposed.');
      worker?.terminate();
      worker = undefined;
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = undefined;
      }
    },
  };
}
