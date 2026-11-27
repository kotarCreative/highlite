import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEmbedWasm, publicWasmPath } from './build-wasm.mjs';

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixturePath = resolve(appRoot, '../../fixtures/capture.json');
const MAX_OUTPUT = 64 * 1024 * 1024;

// A valid 1x1 transparent PNG. The compiler's render entry point only needs a
// decodable source image; the visual result is not asserted here.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function memoryBytes(exports) {
  assert.ok(exports.memory, 'Compiler module did not export linear memory.');
  return exports.memory.buffer.byteLength;
}

function write(exports, name, bytes, limit) {
  assert.ok(bytes.byteLength <= limit, `${name} input exceeded its limit.`);
  const ptr = exports[name](bytes.byteLength);
  assert.ok(Number.isInteger(ptr) && ptr >= 0, `${name} returned an invalid pointer.`);
  assert.ok(ptr + bytes.byteLength <= memoryBytes(exports), `${name} pointer was out of bounds.`);
  new Uint8Array(exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
}

function output(exports) {
  const ptr = exports.highlite_output_ptr();
  const len = exports.highlite_output_len();
  assert.ok(Number.isInteger(ptr) && ptr >= 0, 'Output pointer was invalid.');
  assert.ok(Number.isInteger(len) && len >= 0 && len <= MAX_OUTPUT, 'Output length was invalid.');
  assert.ok(ptr + len <= memoryBytes(exports), 'Output range was outside linear memory.');
  return new Uint8Array(exports.memory.buffer, ptr, len).slice();
}

function isPng(bytes) {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

const wasmPath = (await buildEmbedWasm()) ?? publicWasmPath;
const module = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const exports = module.instance.exports;
for (const name of [
  'highlite_input',
  'highlite_aux',
  'highlite_run',
  'highlite_output_ptr',
  'highlite_output_len',
]) {
  assert.equal(typeof exports[name], 'function', `Compiler ABI is missing ${name}.`);
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const compileInput = JSON.stringify(fixture);
write(exports, 'highlite_input', new TextEncoder().encode(compileInput), 8 * 1024 * 1024);
assert.equal(exports.highlite_run(0), 0, 'CompileInput compilation returned a non-zero status.');

const compiledBytes = output(exports);
const compiled = JSON.parse(new TextDecoder().decode(compiledBytes));
assert.equal(typeof compiled.summary, 'string');
assert.ok(Array.isArray(compiled.keyframes), 'The compiled bundle has no keyframe list.');
assert.equal(typeof compiled.report, 'object');
assert.equal(typeof compiled.manifest, 'object');
assert.ok(Array.isArray(compiled.manifest.keyframes), 'The compiled manifest has no keyframes.');

const renderOptions = JSON.stringify({
  crop: null,
  annotations: [],
  viewport: fixture.viewport ?? fixture.manifest.viewport ?? null,
  atMs: 0,
});
write(exports, 'highlite_input', new TextEncoder().encode(renderOptions), 1024 * 1024);
write(exports, 'highlite_aux', new Uint8Array(ONE_PIXEL_PNG), 25 * 1024 * 1024);
assert.equal(exports.highlite_run(1), 0, 'Frame rendering returned a non-zero status.');
assert.ok(isPng(output(exports)), 'Frame rendering did not return a PNG.');

console.log(
  `[embed] Verified ${wasmPath}: ${compiledBytes.byteLength} compiled bytes, ${compiled.keyframes.length} selected keyframes, PNG render ok.`,
);
