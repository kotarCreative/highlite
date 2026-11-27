/**
 * Inline source for the v2 embed's Blob Web Worker.
 *
 * The worker is intentionally a string so `/embed/v2.js` can create it from an
 * inline Blob without shipping a second JavaScript asset. Its only network
 * request is the fixed, public, CORS-enabled `/embed/compiler-v2.wasm` file.
 * Capture bytes and JSON are transferred to this worker and never fetched,
 * stored, or posted to the portal.
 *
 * The worker mirrors the ABI documented for the Rust wasm crate:
 *   highlite_input(len) -> input pointer
 *   highlite_aux(len)   -> auxiliary (frame source) pointer
 *   highlite_run(kind)  -> 0 on success; kind 0 compiles input JSON,
 *                           kind 1 renders input JSON + aux source bytes to PNG
 *   highlite_output_ptr(), highlite_output_len()
 *
 * Every byte bound arrives with the request as the resolved
 * EMBED_COMPILER_LIMITS object; the worker does not keep a second copy. The Rust
 * ABI's own hard caps still apply on the far side of each allocator call.
 *
 * Keep this file plain JavaScript inside the template string; it is evaluated
 * in a classic Worker without module resolution.
 */
export const COMPILER_WORKER_SOURCE = String.raw`
'use strict';

var wasmInstance = null;
var loadPromise = null;

function fail(message) {
  throw new Error(message);
}

function isInteger(value) {
  return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
}

function limitValue(limits, name) {
  var value = limits ? limits[name] : undefined;
  if (!isInteger(value) || value <= 0) fail('Compiler limits are invalid.');
  return value;
}

function memoryBytes(exports) {
  var memory = exports.memory;
  if (!memory || !memory.buffer) fail('Compiler module did not expose linear memory.');
  return memory.buffer.byteLength;
}

function checkRange(exports, ptr, len) {
  var total = memoryBytes(exports);
  if (!isInteger(ptr) || ptr < 0) fail('Compiler returned an invalid pointer.');
  if (!isInteger(len) || len < 0) fail('Compiler returned an invalid length.');
  if (ptr + len > total) fail('Compiler returned a range outside linear memory.');
}

function checkBytes(label, len, maxLen) {
  if (!isInteger(len) || len < 0) fail(label + ' length is invalid.');
  if (len > maxLen) fail(label + ' exceeded the browser safety limit.');
}

function readOutput(exports, maxLen) {
  var ptr = exports.highlite_output_ptr();
  var len = exports.highlite_output_len();
  checkRange(exports, ptr, len);
  checkBytes('Compiler output', len, maxLen);
  if (len === 0) return new Uint8Array(0);
  return new Uint8Array(exports.memory.buffer, ptr, len).slice();
}

function allocate(exports, name, len, maxLen) {
  checkBytes('Compiler input', len, maxLen);
  var allocator = exports[name];
  if (typeof allocator !== 'function') fail('Compiler module is missing ' + name + '.');
  var ptr = allocator(len);
  if (len > 0 && ptr === 0) fail('Compiler could not allocate an input buffer.');
  checkRange(exports, ptr, len);
  return ptr;
}

function diagnostic(exports) {
  try {
    var bytes = readOutput(exports, 4096);
    if (bytes.byteLength === 0) return '';
    return new TextDecoder().decode(bytes);
  } catch (_error) {
    return '';
  }
}

function writeBytes(exports, name, bytes, maxLen) {
  var ptr = allocate(exports, name, bytes.byteLength, maxLen);
  if (bytes.byteLength > 0) {
    new Uint8Array(exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
  }
}

function run(kind, inputBytes, auxBytes, limits) {
  var exports = wasmInstance.exports;
  var inputLimit;
  var outputLimit;
  var auxLimit = limitValue(limits, 'maxFrameSourceBytes');

  if (kind === 0) {
    inputLimit = limitValue(limits, 'maxCompileInputBytes');
    outputLimit = limitValue(limits, 'maxCompiledOutputBytes');
  } else {
    inputLimit = limitValue(limits, 'maxRenderOptionsBytes');
    outputLimit = limitValue(limits, 'maxRenderedFrameBytes');
  }

  writeBytes(exports, 'highlite_input', inputBytes, inputLimit);
  if (auxBytes && auxBytes.byteLength > 0) {
    writeBytes(exports, 'highlite_aux', auxBytes, auxLimit);
  }
  var status = exports.highlite_run(kind);
  if (!isInteger(status) || status !== 0) {
    var detail = diagnostic(exports);
    fail(
      'Compiler returned status ' +
        String(status) +
        ' for operation ' +
        String(kind) +
        (detail ? ': ' + detail : '.'),
    );
  }
  return readOutput(exports, outputLimit);
}

function ensureWasm(url) {
  if (wasmInstance) return Promise.resolve(wasmInstance);
  if (loadPromise) return loadPromise;

  loadPromise = fetch(url, {
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-cache',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
    .then(function (response) {
      if (!response.ok) fail('Compiler asset could not be loaded.');
      return response.arrayBuffer();
    })
    .then(function (buffer) {
      var bytes = new Uint8Array(buffer);
      if (
        bytes.byteLength < 8 ||
        bytes[0] !== 0 ||
        bytes[1] !== 97 ||
        bytes[2] !== 115 ||
        bytes[3] !== 109
      ) {
        fail('Compiler asset is not a WebAssembly module.');
      }
      return WebAssembly.instantiate(buffer, {});
    })
    .then(function (result) {
      var instance = result.instance || result;
      var exports = instance.exports;
      if (!exports || !exports.memory) fail('Compiler module did not expose memory.');
      if (typeof exports.highlite_input !== 'function') fail('Compiler ABI is incomplete.');
      if (typeof exports.highlite_aux !== 'function') fail('Compiler ABI is incomplete.');
      if (typeof exports.highlite_run !== 'function') fail('Compiler ABI is incomplete.');
      if (typeof exports.highlite_output_ptr !== 'function') fail('Compiler ABI is incomplete.');
      if (typeof exports.highlite_output_len !== 'function') fail('Compiler ABI is incomplete.');
      if (typeof exports.highlite_abi_version !== 'function') fail('Compiler ABI is incomplete.');
      if (exports.highlite_abi_version() !== 1) fail('Unsupported compiler ABI version.');
      wasmInstance = instance;
      return instance;
    })
    .catch(function (error) {
      loadPromise = null;
      throw error;
    });

  return loadPromise;
}

self.onmessage = function (event) {
  var data = event.data || {};
  if (typeof data.id !== 'number') return;

  var respond = function (ok, payload, transfer) {
    try {
      if (ok) {
        self.postMessage({ id: data.id, ok: true, payload: payload }, transfer || []);
      } else {
        self.postMessage({ id: data.id, ok: false, error: String(payload) });
      }
    } catch (_error) {
      self.postMessage({ id: data.id, ok: false, error: 'Compiler response could not be sent.' });
    }
  };

  var task;
  if (data.type === 'compile') {
    task = ensureWasm(data.wasmUrl).then(function () {
      if (typeof data.input !== 'string') fail('Compiler input is invalid.');
      var input = new TextEncoder().encode(data.input);
      return run(0, input, null, data.limits);
    });
  } else if (data.type === 'render') {
    task = ensureWasm(data.wasmUrl).then(function () {
      if (typeof data.options !== 'string') fail('Compiler render options are invalid.');
      if (!(data.source instanceof Uint8Array)) fail('Compiler frame source is invalid.');
      var options = new TextEncoder().encode(data.options);
      return run(1, options, data.source, data.limits);
    });
  } else {
    respond(false, null, []);
    return;
  }

  task.then(
    function (bytes) {
      respond(true, bytes, [bytes.buffer]);
    },
    function (error) {
      var message =
        error && typeof error.message === 'string' && error.message.length > 0
          ? error.message
          : 'The compiler worker failed.';
      respond(false, message, []);
    },
  );
};
`;
