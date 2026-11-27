# highlite-compiler-wasm

Browser-facing WebAssembly build of the canonical `highlite-compiler` crate.

This crate is a thin, audited ABI. It does not reimplement compilation. It
parses the canonical `CompileInput` JSON, calls
`highlite_compiler::compile_capture`, and serializes the canonical
`CompiledBundle` JSON. Input and output buffers are owned by Rust; the browser
only writes into memory that Rust allocated and bounded.

No `wasm-bindgen` or JavaScript glue is required. The WebAssembly module exports
plain functions with the `extern "C"` ABI below.

## Exports

| Export                   | Signature                | Meaning                                                                                                              |
| ------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `highlite_abi_version()` | `() -> u32`              | `1` for this ABI.                                                                                                    |
| `highlite_input(len)`    | `(u32) -> u32` (pointer) | Allocate the input buffer. Returns `0` on failure or when `len > 64 MiB`. Clears aux and output.                     |
| `highlite_aux(len)`      | `(u32) -> u32` (pointer) | Allocate the aux/source-image buffer. Returns `0` on failure or when `len > 64 MiB`. Leaves the input buffer intact. |
| `highlite_run(kind)`     | `(u32) -> i32`           | Run kind `0` or `1`. See statuses.                                                                                   |
| `highlite_output_ptr()`  | `() -> u32` (pointer)    | Pointer to the output buffer.                                                                                        |
| `highlite_output_len()`  | `() -> u32`              | Output length in bytes.                                                                                              |
| `highlite_reset()`       | `() -> ()`               | Free all buffers.                                                                                                    |

On wasm32, Rust pointers and `usize` are 32-bit. The table shows the raw
WebAssembly value type. In JavaScript, pointer exports return `number` and must
be used as offsets into `WebAssembly.Memory.buffer`.

### Rules

- Single-threaded and non-reentrant. Finish one call sequence before starting
  another.
- Pointers from `highlite_input` / `highlite_aux` become invalid after the next
  `highlite_run`, `highlite_reset`, or matching allocator call.
- A zero return from an allocator means failure and that allocator's buffer is
  cleared. Do not call `highlite_run` after a failed allocation.
- Call `highlite_input` first, write the input, then (for render) call
  `highlite_aux`, write the source, then call `highlite_run`.
- Refresh the `Uint8Array`/`DataView` after every allocator call. Any allocation
  can grow WebAssembly memory and detach existing views.
- Copy output out before calling `highlite_reset` or another run.
- `highlite_run` discards the input and aux buffers, so they do not accumulate
  across frames.

## Kind 0 — compile

Input buffer: UTF-8 canonical `CompileInput` JSON (`camelCase` field names).

Output on `STATUS_OK`: UTF-8 compact canonical `CompiledBundle` JSON.

Rust types:

```text
input  -> highlite_compiler::model::CompileInput
output -> highlite_compiler::model::CompiledBundle
```

`CompileInput` is exactly the shared type used by the native compiler, including
`manifest`, optional `frames`, optional `viewport`, and optional `options`. The
browser does not need a separate schema.

## Kind 1 — render one frame

Input buffer: UTF-8 `RenderFrameArgs` JSON:

```json
{
  "crop": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
  "annotations": [],
  "viewport": { "x": 0.0, "y": 0.0, "width": 1000.0, "height": 800.0 },
  "atMs": 1234
}
```

- `crop`: `NormalizedRect | null`
- `annotations`: canonical `Annotation[]`
- `viewport`: canonical `ViewportRect | null`
- `atMs`: `u64` (JSON number; use an integer)

Aux buffer: encoded source image bytes (PNG/JPEG/WebP, as accepted by the
native compiler). The canonical decoder's dimension and allocation limits apply,
so malformed or oversized source images fail with `STATUS_RENDER_ERROR`.

Output on `STATUS_OK`: PNG bytes.

Rust seam:

```rust
highlite_compiler::render::render_frame_png(
    source_bytes: &[u8],
    crop: Option<NormalizedRect>,
    annotations: &[Annotation],
    viewport: Option<ViewportRect>,
    at_ms: u64,
) -> Result<Vec<u8>, RenderError>
```

The browser build calls that exact function. It does not carry a second
renderer, so crop, annotation, fade, and PNG behavior stay identical to the
native compiler.

## Statuses

| Value | Constant               | Output buffer                                                |
| ----- | ---------------------- | ------------------------------------------------------------ |
| `0`   | `STATUS_OK`            | Payload for the kind (`CompiledBundle` JSON or PNG).         |
| `1`   | `STATUS_INVALID_KIND`  | UTF-8 diagnostic.                                            |
| `2`   | `STATUS_INVALID_INPUT` | UTF-8 diagnostic (bad JSON, empty source, or invalid args).  |
| `3`   | `STATUS_COMPILE_ERROR` | UTF-8 diagnostic (serialization/output limit).               |
| `4`   | `STATUS_RENDER_ERROR`  | UTF-8 diagnostic (decode, crop, annotation, or PNG failure). |

Statuses are error classes; the output buffer never contains raw image or JSON
data on a non-zero status.

## JavaScript example

```js
const { instance } = await WebAssembly.instantiateStreaming(fetch(url));
const wasm = instance.exports;

function write(alloc, bytes) {
  const pointer = alloc(bytes.length);
  if (pointer === 0) throw new Error('wasm buffer allocation failed');
  new Uint8Array(wasm.memory.buffer, pointer, bytes.length).set(bytes);
}

function readOutput() {
  const pointer = wasm.highlite_output_ptr();
  const length = wasm.highlite_output_len();
  return new Uint8Array(wasm.memory.buffer, pointer, length).slice();
}

const input = new TextEncoder().encode(JSON.stringify(compileInput));
write(wasm.highlite_input, input);
const status = wasm.highlite_run(0);
const output = readOutput();
if (status !== 0) throw new Error(new TextDecoder().decode(output));
const bundle = JSON.parse(new TextDecoder().decode(output));
```

## Build

An isolated toolchain is used so no system or global Rust defaults change.
The browser build was validated with Rust `1.98.1`; the tools live under
`$HOME/.cache/highlite/wasm-toolchain`, not `~/.rustup` or `~/.cargo`.

### One-time isolated toolchain setup

```sh
TC="$HOME/.cache/highlite/wasm-toolchain"
mkdir -p "$TC"
cd "$TC"
curl -fsSLO https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init
curl -fsSLO https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init.sha256
sha256sum -c rustup-init.sha256
chmod +x rustup-init

CARGO_HOME="$TC/cargo" RUSTUP_HOME="$TC/rustup" \
  ./rustup-init -y --no-modify-path \
  --default-toolchain 1.98.1 --profile minimal

CARGO_HOME="$TC/cargo" RUSTUP_HOME="$TC/rustup" \
  "$TC/cargo/bin/rustup" target add wasm32-unknown-unknown --toolchain 1.98.1
```

### Build the module

From the workspace root:

```sh
TC="$HOME/.cache/highlite/wasm-toolchain"
CARGO_HOME="$TC/cargo" RUSTUP_HOME="$TC/rustup" \
  "$TC/cargo/bin/cargo" build \
  -p highlite-compiler-wasm \
  --target wasm32-unknown-unknown \
  --release

# Artifact:
# target/wasm32-unknown-unknown/release/highlite_compiler_wasm.wasm
```

If `/tmp` is quota-limited, prefix build and test commands with
`TMPDIR="$PWD/target/tmp"` (create the directory first). This environment needed
that for rustdoc and wasm tooling temp files.

The artifact exports `memory` and the seven functions above, and has no imports.
Native host tests (no WASM target needed):

```sh
cargo test -p highlite-compiler-wasm
```
