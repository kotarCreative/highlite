import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEmbedWasm } from './build-wasm.mjs';

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixturesRoot = resolve(appRoot, '../../fixtures');
const capturePath = resolve(fixturesRoot, 'capture.json');
const expectedBundlePath = resolve(fixturesRoot, 'expected-bundle.json');
const formCapturePath = resolve(fixturesRoot, 'form-capture.json');
const expectedReportPath = resolve(fixturesRoot, 'expected-report.json');
const MAX_COMPILE_INPUT = 8 * 1024 * 1024;
const MAX_RENDER_OPTIONS = 1024 * 1024;
const MAX_RENDER_SOURCE = 25 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024 * 1024;
const FORM_TEST_SECRET = 'must-not-leak';

// A valid 1x1 transparent PNG. The compiler's render entry point only needs a
// decodable source image; the visual result is not asserted here.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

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

/**
 * JSON has one number type in JavaScript, so `JSON.parse` already treats Rust's
 * `1` and `1.0` as the same IEEE-754 value. Normalize the remaining
 * representation difference (`-0.0` versus `0.0`) without rounding, coercing, or
 * dropping any other numeric difference.
 */
function normalizeJsonNumbers(value) {
  if (typeof value === 'number') {
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeJsonNumbers);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, normalizeJsonNumbers(child)]),
    );
  }
  return value;
}

function assertMatchesFixture(actual, expected, label, fixtureName) {
  try {
    assert.deepStrictEqual(
      normalizeJsonNumbers(actual),
      normalizeJsonNumbers(expected),
      `${label} drifted from fixtures/${fixtureName}.`,
    );
  } catch (error) {
    error.message = `${label} drifted from fixtures/${fixtureName}.\n${error.message}`;
    throw error;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function compileFixture(exports, name, fixture) {
  const input = encoder.encode(JSON.stringify(fixture));
  write(exports, 'highlite_input', input, MAX_COMPILE_INPUT);
  const status = exports.highlite_run(0);
  const bytes = output(exports);
  const text = decoder.decode(bytes);
  if (status !== 0) {
    throw new Error(`Compiling fixtures/${name} returned status ${status}: ${text}`);
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`Compiling fixtures/${name} did not produce JSON: ${error.message}`);
  }
  return { bytes, text, json };
}

const wasmPath = await buildEmbedWasm();
assert.ok(wasmPath, 'Verification requires a successful Rust WASM build.');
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

const capture = readJson(capturePath);
const expectedBundle = readJson(expectedBundlePath);
const compiled = compileFixture(exports, 'capture.json', capture);

assert.equal(typeof compiled.json.summary, 'string');
assert.ok(Array.isArray(compiled.json.keyframes), 'The compiled bundle has no keyframe list.');
assert.equal(typeof compiled.json.report, 'object');
assert.equal(typeof compiled.json.manifest, 'object');
assertMatchesFixture(
  compiled.json,
  expectedBundle,
  'The canonical capture bundle',
  'expected-bundle.json',
);

const formCapture = readJson(formCapturePath);
const expectedReport = readJson(expectedReportPath);
assert.ok(
  readFileSync(formCapturePath, 'utf8').includes(FORM_TEST_SECRET),
  `fixtures/form-capture.json no longer contains the "${FORM_TEST_SECRET}" test secret.`,
);

const formCompiled = compileFixture(exports, 'form-capture.json', formCapture);
assertMatchesFixture(
  formCompiled.json.report,
  expectedReport,
  'The canonical form report',
  'expected-report.json',
);
assert.ok(
  !formCompiled.text.includes(FORM_TEST_SECRET),
  `The serialized form bundle leaked the "${FORM_TEST_SECRET}" test secret.`,
);

const renderOptions = JSON.stringify({
  crop: null,
  annotations: [],
  viewport: capture.viewport ?? capture.manifest.viewport ?? null,
  atMs: 0,
});
write(exports, 'highlite_input', encoder.encode(renderOptions), MAX_RENDER_OPTIONS);
write(exports, 'highlite_aux', new Uint8Array(ONE_PIXEL_PNG), MAX_RENDER_SOURCE);
const renderStatus = exports.highlite_run(1);
const renderBytes = output(exports);
assert.equal(
  renderStatus,
  0,
  `Frame rendering returned status ${renderStatus}: ${decoder.decode(renderBytes)}`,
);
assert.ok(isPng(renderBytes), 'Frame rendering did not return a PNG.');

console.log(
  `[embed] Verified ${wasmPath}: capture bundle matches expected-bundle.json (${compiled.bytes.byteLength} compiled bytes, ${compiled.json.keyframes.length} selected keyframes), form report matches expected-report.json (${formCompiled.json.report.actions.length} actions), form secret absent, PNG render ok.`,
);

// Exercise the actual inline worker against the same build, including the
// transfer limits and status mapping that direct ABI calls bypass.
const vitest = fileURLToPath(new URL('vitest.mjs', import.meta.resolve('vitest/package.json')));
execFileSync(process.execPath, [vitest, 'run', 'src/lib/embed-worker.test.ts'], {
  cwd: appRoot,
  env: { ...process.env, HIGHLITE_VERIFY_WASM_PATH: wasmPath },
  stdio: 'inherit',
});
