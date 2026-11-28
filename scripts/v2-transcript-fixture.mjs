#!/usr/bin/env node
/**
 * Generate a relay-acceptable v2 reviewed ZIP from the canonical, already
 * transcribed `fixtures/capture.json`.
 *
 * This is a synthetic staging fixture, not a product capture path and not an
 * ASR surface. It deliberately reuses the production compiler processor and the
 * SDK archive:
 *
 *   fixtures/capture.json -> canonical Rust compiler (WebAssembly)
 *                         -> production embed processor (frame rendering,
 *                            layout validation, compiled marker)
 *                         -> SDK `export()` archive (manifest.json, summary.md,
 *                            web/*.json, rendered frames)
 *
 * The fixture has no captured frame images, so deterministic synthetic source
 * frames are generated at the canonical viewport size. The compiler still owns
 * keyframe selection, transcript alignment, cropping, annotation burning,
 * report ordering, and summary text.
 *
 * Usage:
 *   node scripts/v2-transcript-fixture.mjs <output.zip>
 *
 * Prerequisites (from the repository root):
 *   pnpm install
 *   pnpm --filter @highlite/portal embed:build
 *
 * The script writes the ZIP only. It never uploads, posts, deploys, or starts a
 * relay. Use a disposable loopback relay to validate delivery.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const SCRIPT_VERSION = 1;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const capturePath = resolve(repoRoot, 'fixtures/capture.json');
const compilerPath = resolve(repoRoot, 'apps/portal/public/embed/compiler-v2.wasm');
const MAX_FRAME_DIMENSION = 4096;

function fail(message) {
  throw new Error(message);
}

function usage() {
  process.stderr.write(
    [
      'Usage: node scripts/v2-transcript-fixture.mjs <output.zip>',
      '',
      'Build prerequisites from the repository root:',
      '  pnpm install',
      '  pnpm --filter @highlite/portal embed:build',
      '',
    ].join('\n'),
  );
}

function readCapture() {
  assert.ok(existsSync(capturePath), `Missing canonical capture fixture: ${capturePath}`);
  const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
  const manifest = capture?.manifest;
  assert.ok(manifest && typeof manifest === 'object', 'fixtures/capture.json has no manifest.');
  assert.ok(
    Array.isArray(manifest.transcript) && manifest.transcript.length > 0,
    'fixtures/capture.json has no pre-transcribed manifest.transcript.',
  );
  assert.ok(
    Array.isArray(manifest.keyframes) && manifest.keyframes.length > 0,
    'fixtures/capture.json has no keyframes.',
  );
  for (const keyframe of manifest.keyframes) {
    assert.ok(
      typeof keyframe.imagePath === 'string' && keyframe.imagePath.length > 0,
      'A canonical keyframe is missing its imagePath.',
    );
  }
  return capture;
}

/** Minimal CRC-32 and PNG writer for deterministic synthetic source frames. */
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  CRC_TABLE[n] = value >>> 0;
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function fillPixels(raw, width, x0, y0, pixelWidth, pixelHeight, color) {
  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(width, Math.ceil(x0 + pixelWidth));
  const bottom = Math.max(0, Math.ceil(y0 + pixelHeight));
  for (let y = top; y < bottom; y += 1) {
    let offset = y * (1 + width * 4) + 1 + left * 4;
    for (let x = left; x < right; x += 1) {
      raw[offset] = color[0];
      raw[offset + 1] = color[1];
      raw[offset + 2] = color[2];
      raw[offset + 3] = 255;
      offset += 4;
    }
  }
}

function syntheticFramePng(width, height, index) {
  const palette = [
    [
      [37, 51, 74],
      [82, 113, 255],
      [238, 240, 245],
    ],
    [
      [45, 55, 61],
      [66, 184, 131],
      [242, 236, 219],
    ],
    [
      [54, 42, 60],
      [255, 138, 101],
      [250, 242, 255],
    ],
    [
      [32, 58, 60],
      [255, 214, 10],
      [232, 250, 249],
    ],
  ][index % 4];
  const [background, accent, card] = palette;
  const raw = Buffer.alloc((1 + width * 4) * height);
  for (let y = 0; y < height; y += 1) raw[y * (1 + width * 4)] = 0;
  fillPixels(raw, width, 0, 0, width, height, background);
  fillPixels(raw, width, 0, 0, width, height * 0.09, accent);
  fillPixels(raw, width, width * 0.2, height * 0.3, width * 0.48, height * 0.4, card);
  const barWidth = width * 0.055;
  const barGap = width * 0.025;
  for (let bar = 0; bar < 5; bar += 1) {
    const barHeight = height * (0.1 + ((index + bar) % 4) * 0.055);
    fillPixels(
      raw,
      width,
      width * 0.25 + bar * (barWidth + barGap),
      height * 0.65 - barHeight,
      barWidth,
      barHeight,
      accent,
    );
  }
  fillPixels(raw, width, width * 0.2, height * 0.86, width * 0.48, height * 0.025, accent);

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function frameSources(manifest) {
  const viewport = manifest.viewport ?? { x: 0, y: 0, width: 1000, height: 800 };
  const width = Math.max(1, Math.min(MAX_FRAME_DIMENSION, Math.round(viewport.width || 1000)));
  const height = Math.max(1, Math.min(MAX_FRAME_DIMENSION, Math.round(viewport.height || 800)));
  const files = {};
  const paths = new Set(manifest.keyframes.map((keyframe) => keyframe.imagePath));
  for (const [index, path] of [...paths].entries()) {
    const bytes = syntheticFramePng(width, height, index);
    files[path] = new Blob([bytes], { type: 'image/png' });
  }
  return { files, width, height };
}

async function loadProductionModules() {
  let esbuild;
  try {
    esbuild = await import('esbuild');
  } catch {
    fail('esbuild is unavailable. Run `pnpm install` at the repository root first.');
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'highlite-v2-fixture-'));
  const outfile = join(tempDir, 'production-modules.mjs');
  try {
    await esbuild.build({
      stdin: {
        contents: [
          `export { createEmbedCompilerProcessor } from ${JSON.stringify(
            resolve(repoRoot, 'apps/portal/src/lib/embed-compiler.ts'),
          )};`,
          `export { createHighlite } from ${JSON.stringify(
            resolve(repoRoot, 'packages/sdk/src/index.ts'),
          )};`,
        ].join('\n'),
        resolveDir: repoRoot,
        sourcefile: 'v2-transcript-fixture-entry.ts',
        loader: 'ts',
      },
      alias: {
        '@highlite/core': resolve(repoRoot, 'packages/core/src/index.ts'),
        '@highlite/sdk': resolve(repoRoot, 'packages/sdk/src/index.ts'),
      },
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      outfile,
      logLevel: 'error',
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function createLocalWasmRunner(wasmPath) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const module = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasmPath)), {});
  const exports = module.exports;
  for (const name of [
    'highlite_input',
    'highlite_aux',
    'highlite_run',
    'highlite_output_ptr',
    'highlite_output_len',
  ]) {
    assert.equal(typeof exports[name], 'function', `Compiler ABI is missing ${name}.`);
  }

  const write = (name, bytes) => {
    const pointer = exports[name](bytes.byteLength);
    assert.ok(Number.isInteger(pointer) && pointer >= 0, `${name} returned an invalid pointer.`);
    assert.ok(
      pointer + bytes.byteLength <= exports.memory.buffer.byteLength,
      `${name} pointer was outside linear memory.`,
    );
    new Uint8Array(exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
  };

  const run = (kind) => {
    const status = exports.highlite_run(kind);
    const pointer = exports.highlite_output_ptr();
    const length = exports.highlite_output_len();
    assert.ok(
      Number.isInteger(pointer) &&
        pointer >= 0 &&
        pointer + length <= exports.memory.buffer.byteLength,
      'Compiler output was outside linear memory.',
    );
    const bytes = new Uint8Array(exports.memory.buffer, pointer, length).slice();
    if (status !== 0) fail(`Compiler returned status ${status}: ${decoder.decode(bytes)}`);
    return bytes;
  };

  return {
    async compile(inputJson, signal) {
      if (signal.aborted) fail('Compilation was cancelled.');
      write('highlite_input', encoder.encode(inputJson));
      return run(0);
    },
    async renderFrame(optionsJson, source, signal) {
      if (signal.aborted) fail('Frame rendering was cancelled.');
      write('highlite_input', encoder.encode(optionsJson));
      write('highlite_aux', source);
      return run(1);
    },
    dispose() {
      exports.highlite_reset?.();
    },
  };
}

function installCaptureGlobals(manifest) {
  const targetUrl = manifest.page?.initialUrl ?? 'https://app.example.com/';
  const noop = () => {};
  const values = {
    window: {
      innerWidth: manifest.viewport?.width ?? 1000,
      innerHeight: manifest.viewport?.height ?? 800,
      setTimeout,
      clearTimeout,
      addEventListener: noop,
      removeEventListener: noop,
    },
    document: {
      title: manifest.page?.title ?? 'v2 transcript fixture',
      addEventListener: noop,
      removeEventListener: noop,
      querySelector: () => null,
      body: { append: noop },
    },
    location: { href: targetUrl, pathname: '/' },
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  if (typeof globalThis.navigator === 'undefined') {
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'highlite-v2-transcript-fixture' },
      configurable: true,
      writable: true,
    });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] === '--help' || args[0] === '-h') {
    usage();
    process.exitCode = args.length === 1 ? 0 : 2;
    return;
  }
  const outputPath = resolve(process.cwd(), args[0]);
  mkdirSync(dirname(outputPath), { recursive: true });

  assert.ok(
    existsSync(compilerPath),
    `Missing ${compilerPath}. Run \`pnpm --filter @highlite/portal embed:build\` first.`,
  );

  const capture = readCapture();
  const manifest = capture.manifest;
  const { files, width, height } = frameSources(manifest);
  const { createEmbedCompilerProcessor, createHighlite } = await loadProductionModules();

  const processor = createEmbedCompilerProcessor({
    wasmUrl: compilerPath,
    createRunner: () => createLocalWasmRunner(compilerPath),
  });
  const fixtureBundle = await processor.process({ manifest, files });
  assert.equal(
    fixtureBundle.processing?.kind,
    'compiled',
    'The production compiler did not return a compiled bundle.',
  );
  assert.equal(
    fixtureBundle.manifest.sessionId,
    manifest.sessionId,
    'The compiled bundle changed the canonical session id.',
  );
  assert.deepEqual(
    fixtureBundle.manifest.transcript,
    manifest.transcript,
    'The compiled bundle changed the canonical pre-transcribed transcript.',
  );

  installCaptureGlobals(manifest);
  const controller = createHighlite({
    ui: 'headless',
    capture: { microphone: false, frames: 'none', interactions: false },
    processor: { process: async () => fixtureBundle },
    clock: { now: () => 0 },
  });
  try {
    await controller.start();
    const bundle = await controller.stop();
    assert.equal(bundle.processing?.kind, 'compiled', 'The SDK did not keep the compiled bundle.');
    const archive = await controller.export({ download: false });
    const bytes = Buffer.from(await archive.arrayBuffer());
    assert.ok(
      bytes.length > 4 && bytes.subarray(0, 2).toString('binary') === 'PK',
      'SDK export is not a ZIP.',
    );
    try {
      writeFileSync(outputPath, bytes, { flag: 'wx' });
    } catch (error) {
      if (error?.code === 'EEXIST') {
        fail(
          `Refusing to overwrite existing output: ${outputPath}. Remove it or choose another path.`,
        );
      }
      throw error;
    }

    const compiler = fixtureBundle.processing?.compiler;
    process.stdout.write(
      [
        `Generated v2 transcript fixture v${SCRIPT_VERSION}.`,
        `  output: ${outputPath}`,
        `  bytes: ${bytes.length}`,
        `  sessionId: ${manifest.sessionId}`,
        `  transcript: ${manifest.transcript.length} segment(s)`,
        `  frames: ${manifest.keyframes.length} source(s), ${fixtureBundle.manifest.keyframes.length} selected at ${width}x${height}`,
        `  compiler: ${compiler?.name ?? 'unknown'} ${compiler?.version ?? ''}`.trimEnd(),
        '  upload: none (file only)',
        '',
      ].join('\n'),
    );
  } finally {
    await controller.destroy();
  }
}

main().catch((error) => {
  process.stderr.write(`v2-transcript-fixture: ${error.message}\n`);
  if (process.env.HIGHLITE_V2_FIXTURE_DEBUG === '1') process.stderr.write(`${error.stack}\n`);
  process.exitCode = 1;
});
