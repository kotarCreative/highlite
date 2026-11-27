//! Browser-facing WebAssembly ABI for the canonical Highlite compiler.
//!
//! The host never passes pointers into Rust functions. Instead it asks this
//! module for a buffer, writes bytes into that Rust-owned buffer through the
//! exported WebAssembly memory, and then asks Rust to run. Output is read from a
//! second Rust-owned buffer. This keeps all allocation and bounds checking on
//! the Rust side and avoids unsafe host-pointer reads.
//!
//! The ABI is deliberately tiny and dependency-free (no `wasm-bindgen`):
//!
//! ```text
//! highlite_input(len: u32) -> *mut u8   // 0 on failure / over the limit
//! highlite_aux(len: u32) -> *mut u8     // 0 on failure / over the limit
//! highlite_run(kind: u32) -> i32        // status; see STATUS_* below
//! highlite_output_ptr() -> *const u8
//! highlite_output_len() -> u32
//! highlite_reset()                      // free every buffer
//! highlite_abi_version() -> u32
//! ```
//!
//! Buffers are single-use and single-threaded: a pointer returned by
//! [`highlite_input`] or [`highlite_aux`] is valid only until the next call to
//! [`highlite_run`], [`highlite_reset`], or the matching allocator. After
//! `highlite_run`, and before reading the output, the host must refresh its
//! `Uint8Array` view because any allocation can grow WebAssembly memory.
//!
//! Calls are not reentrant. The host must finish a call before starting another;
//! WebAssembly builds are single-threaded.

use std::io::{self, Write};
use std::mem;
use std::sync::{Mutex, MutexGuard};

use highlite_compiler::compile_capture;
use highlite_compiler::model::{
    Annotation, CompileInput, CompiledBundle, NormalizedRect, ViewportRect,
};
use serde::Deserialize;

/// Version of this buffer ABI. Bump when an exported signature or status changes.
pub const ABI_VERSION: u32 = 1;

/// Compile a canonical `CompileInput` JSON document into canonical
/// `CompiledBundle` JSON.
pub const KIND_COMPILE: u32 = 0;

/// Render one keyframe. Input is `RenderFrameArgs` JSON, aux is the encoded
/// source image, and output is PNG bytes.
pub const KIND_RENDER_FRAME: u32 = 1;

/// Success. Output is the payload for the selected kind.
pub const STATUS_OK: i32 = 0;
/// The `kind` argument is not recognised.
pub const STATUS_INVALID_KIND: i32 = 1;
/// Input JSON, render arguments, or an input buffer is invalid or too large.
pub const STATUS_INVALID_INPUT: i32 = 2;
/// The canonical compiler could not produce its output.
pub const STATUS_COMPILE_ERROR: i32 = 3;
/// The canonical renderer rejected the frame or could not encode it.
pub const STATUS_RENDER_ERROR: i32 = 4;

/// Maximum bytes accepted by [`highlite_input`] (64 MiB).
pub const MAX_INPUT_BYTES: u32 = 64 * 1024 * 1024;
/// Maximum source-image bytes accepted by [`highlite_aux`] (64 MiB).
pub const MAX_AUX_BYTES: u32 = 64 * 1024 * 1024;
/// Maximum bytes a single run may produce (256 MiB).
pub const MAX_OUTPUT_BYTES: usize = 256 * 1024 * 1024;

/// Exact JSON shape for [`KIND_RENDER_FRAME`].
///
/// This mirrors the canonical Rust model types and feeds the canonical
/// `render_frame_png(source_bytes, crop, annotations, viewport, at_ms)` seam.
/// Source image bytes travel in the aux buffer, never in the JSON.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderFrameArgs {
    /// Normalized crop rectangle, or `null` for the full frame.
    #[serde(default)]
    pub crop: Option<NormalizedRect>,
    /// Annotations to burn into the frame.
    #[serde(default)]
    pub annotations: Vec<Annotation>,
    /// The CSS-pixel viewport the annotations were drawn in.
    #[serde(default)]
    pub viewport: Option<ViewportRect>,
    /// Timeline position used for annotation fade timing.
    pub at_ms: u64,
}

struct State {
    input: Vec<u8>,
    aux: Vec<u8>,
    output: Vec<u8>,
}

static STATE: Mutex<State> = Mutex::new(State {
    input: Vec::new(),
    aux: Vec::new(),
    output: Vec::new(),
});

fn state() -> MutexGuard<'static, State> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn allocate(len: u32, limit: u32) -> Option<Vec<u8>> {
    if len > limit {
        return None;
    }
    // Zero-filled so every byte is initialized before the host writes through
    // the returned pointer. The length is already what the host promised.
    Some(vec![0u8; len as usize])
}

fn bounded_output() -> LimitedVec {
    LimitedVec::new(MAX_OUTPUT_BYTES)
}

#[derive(Debug)]
struct Failure {
    status: i32,
    message: String,
}

impl Failure {
    fn new(status: i32, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

/// Copy a host-written buffer into the runner. This is deliberately safe: the
/// Vec already has the promised length, and only its own memory is read.
fn dispatch(kind: u32, input: &[u8], aux: &[u8]) -> Result<Vec<u8>, Failure> {
    match kind {
        KIND_COMPILE => compile_json(input),
        KIND_RENDER_FRAME => render_frame_png(input, aux),
        other => Err(Failure::new(
            STATUS_INVALID_KIND,
            format!("Unknown highlite_run kind {other}; expected 0 (compile) or 1 (render)."),
        )),
    }
}

fn compile_json(input: &[u8]) -> Result<Vec<u8>, Failure> {
    let input: CompileInput = serde_json::from_slice(input).map_err(|error| {
        Failure::new(
            STATUS_INVALID_INPUT,
            format!("Invalid CompileInput JSON: {error}"),
        )
    })?;
    let bundle: CompiledBundle = compile_capture(&input);
    let mut output = bounded_output();
    if let Err(error) = serde_json::to_writer(&mut output, &bundle) {
        let message = if output.exceeded {
            format!("Compiled bundle JSON exceeds the {MAX_OUTPUT_BYTES} byte output limit.")
        } else {
            format!("Could not serialize CompiledBundle JSON: {error}")
        };
        return Err(Failure::new(STATUS_COMPILE_ERROR, message));
    }
    Ok(output.into_inner())
}

fn render_frame_png(args_json: &[u8], source: &[u8]) -> Result<Vec<u8>, Failure> {
    let args: RenderFrameArgs = serde_json::from_slice(args_json).map_err(|error| {
        Failure::new(
            STATUS_INVALID_INPUT,
            format!("Invalid RenderFrameArgs JSON: {error}"),
        )
    })?;
    if source.is_empty() {
        return Err(Failure::new(
            STATUS_INVALID_INPUT,
            "Render frame source bytes are empty.",
        ));
    }

    let png = highlite_compiler::render::render_frame_png(
        source,
        args.crop,
        &args.annotations,
        args.viewport,
        args.at_ms,
    )
    .map_err(|error| Failure::new(STATUS_RENDER_ERROR, error.to_string()))?;
    if png.len() > MAX_OUTPUT_BYTES {
        return Err(Failure::new(
            STATUS_RENDER_ERROR,
            format!(
                "Rendered PNG exceeds the {MAX_OUTPUT_BYTES} byte output limit ({} bytes).",
                png.len()
            ),
        ));
    }
    Ok(png)
}

/// A writer that refuses to allocate past a fixed limit.
struct LimitedVec {
    bytes: Vec<u8>,
    limit: usize,
    exceeded: bool,
}

impl LimitedVec {
    fn new(limit: usize) -> Self {
        Self {
            bytes: Vec::new(),
            limit,
            exceeded: false,
        }
    }

    fn into_inner(self) -> Vec<u8> {
        self.bytes
    }
}

impl Write for LimitedVec {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        if self.bytes.len().saturating_add(buffer.len()) > self.limit {
            self.exceeded = true;
            return Err(io::Error::other("output exceeds the configured limit"));
        }
        self.bytes.extend_from_slice(buffer);
        Ok(buffer.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Allocate the compile-input / render-args buffer.
///
/// Returns 0 when `len` exceeds [`MAX_INPUT_BYTES`]. Calling this discards any
/// previous input, aux, and output buffers.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_input(len: u32) -> *mut u8 {
    let Some(buffer) = allocate(len, MAX_INPUT_BYTES) else {
        // A failed allocation must not leave a stale input that a later run
        // could compile by mistake.
        let mut state = state();
        state.input = Vec::new();
        state.aux = Vec::new();
        state.output = Vec::new();
        return std::ptr::null_mut();
    };
    let mut state = state();
    state.input = buffer;
    state.aux = Vec::new();
    state.output = Vec::new();
    state.input.as_mut_ptr()
}

/// Allocate the render-source buffer (encoded image bytes).
///
/// Returns 0 when `len` exceeds [`MAX_AUX_BYTES`]. Does not disturb the input
/// buffer, so the host can call [`highlite_input`] and then this function.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_aux(len: u32) -> *mut u8 {
    let Some(buffer) = allocate(len, MAX_AUX_BYTES) else {
        // Drop any stale source so a retried render cannot silently use it.
        let mut state = state();
        state.aux = Vec::new();
        state.output = Vec::new();
        return std::ptr::null_mut();
    };
    let mut state = state();
    state.aux = buffer;
    state.output = Vec::new();
    state.aux.as_mut_ptr()
}

/// Run the selected operation against the current input (and aux) buffers.
///
/// On success the output buffer holds UTF-8 `CompiledBundle` JSON for
/// [`KIND_COMPILE`]. On failure it holds a UTF-8 diagnostic message. The two
/// allocators' pointers are invalid after this call.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_run(kind: u32) -> i32 {
    let mut state = state();
    let input = mem::take(&mut state.input);
    let aux = mem::take(&mut state.aux);
    state.output = Vec::new();

    match dispatch(kind, &input, &aux) {
        Ok(output) => {
            state.output = output;
            STATUS_OK
        }
        Err(failure) => {
            state.output = failure.message.into_bytes();
            failure.status
        }
    }
}

/// Pointer to the current output buffer. Valid until the next mutating call.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_output_ptr() -> *const u8 {
    state().output.as_ptr()
}

/// Length of the current output buffer in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_output_len() -> u32 {
    u32::try_from(state().output.len()).unwrap_or(u32::MAX)
}

/// Release every buffer owned by the module.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_reset() {
    let mut state = state();
    state.input = Vec::new();
    state.aux = Vec::new();
    state.output = Vec::new();
}

/// Version of the exported buffer ABI.
#[unsafe(no_mangle)]
pub extern "C" fn highlite_abi_version() -> u32 {
    ABI_VERSION
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY_PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64,
        0xf8, 0xcf, 0x50, 0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34, 0x7d, 0x6b, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    fn fixture_input() -> Vec<u8> {
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/capture.json");
        std::fs::read(&path).unwrap_or_else(|error| {
            panic!("could not read {}: {error}", path.display());
        })
    }

    #[test]
    fn compiles_canonical_input_to_canonical_bundle() {
        let output = compile_json(&fixture_input()).expect("fixture should compile");
        let bundle: CompiledBundle =
            serde_json::from_slice(&output).expect("output should be CompiledBundle JSON");
        assert_eq!(bundle.schema_version, "0.1.0");
        assert_eq!(bundle.manifest.session_id, "session-1");
        assert!(!bundle.keyframes.is_empty());
        assert_eq!(bundle.analysis.session_id, "session-1");
    }

    #[test]
    fn rejects_invalid_json_without_panicking() {
        let failure = compile_json(b"{not json").expect_err("invalid JSON must fail");
        assert_eq!(failure.status, STATUS_INVALID_INPUT);
        assert!(failure.message.contains("Invalid CompileInput JSON"));
    }

    #[test]
    fn rejects_unknown_kinds() {
        let failure = dispatch(99, b"{}", b"").expect_err("unknown kind must fail");
        assert_eq!(failure.status, STATUS_INVALID_KIND);
    }

    #[test]
    fn render_contract_produces_canonical_png() {
        let args = br#"{"crop":null,"annotations":[],"viewport":null,"atMs":0}"#;
        let png = render_frame_png(args, TINY_PNG).expect("tiny PNG should render");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");

        let failure = render_frame_png(b"{", TINY_PNG).unwrap_err();
        assert_eq!(failure.status, STATUS_INVALID_INPUT);

        let failure = render_frame_png(args, b"").unwrap_err();
        assert_eq!(failure.status, STATUS_INVALID_INPUT);

        let failure = render_frame_png(args, b"not an image").unwrap_err();
        assert_eq!(failure.status, STATUS_RENDER_ERROR);
    }

    #[test]
    fn render_accepts_canonical_annotations() {
        let args = br#"{
            "crop": null,
            "annotations": [{
                "id": "a1",
                "atMs": 0,
                "kind": "circle",
                "points": [{"x": 0.1, "y": 0.1}, {"x": 0.9, "y": 0.9}],
                "coordinateSpace": "viewport-normalized",
                "strokeWidth": 4.0
            }],
            "viewport": {"x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0},
            "atMs": 10
        }"#;
        let png = render_frame_png(args, TINY_PNG).expect("annotations should deserialize");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn bounded_writer_stops_at_limit() {
        let mut writer = LimitedVec::new(4);
        assert!(writer.write_all(b"abcd").is_ok());
        assert!(writer.write_all(b"e").is_err());
        assert!(writer.exceeded);
        assert_eq!(writer.into_inner(), b"abcd");
    }
}
