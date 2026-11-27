use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use highlite_compiler::CompiledBundle;
use highlite_compiler_wasm::{
    KIND_COMPILE, KIND_RENDER_FRAME, MAX_AUX_BYTES, MAX_INPUT_BYTES, STATUS_INVALID_INPUT,
    STATUS_OK, STATUS_RENDER_ERROR, highlite_abi_version, highlite_aux, highlite_input,
    highlite_output_len, highlite_output_ptr, highlite_reset, highlite_run,
};

const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64, 0xf8, 0xcf, 0x50,
    0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34, 0x7d, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

static TEST_LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn fixture(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name);
    std::fs::read(&path)
        .unwrap_or_else(|error| panic!("could not read {}: {error}", path.display()))
}

fn write_input(bytes: &[u8]) -> bool {
    let len = u32::try_from(bytes.len()).expect("test input fits in u32");
    let pointer = highlite_input(len);
    if pointer.is_null() {
        return false;
    }
    // The buffer was allocated with exactly `len` bytes and is Rust-owned.
    unsafe { std::slice::from_raw_parts_mut(pointer, bytes.len()) }.copy_from_slice(bytes);
    true
}

fn write_aux(bytes: &[u8]) -> bool {
    let len = u32::try_from(bytes.len()).expect("test aux fits in u32");
    let pointer = highlite_aux(len);
    if pointer.is_null() {
        return false;
    }
    unsafe { std::slice::from_raw_parts_mut(pointer, bytes.len()) }.copy_from_slice(bytes);
    true
}

fn read_output() -> Vec<u8> {
    let len = highlite_output_len() as usize;
    let pointer = highlite_output_ptr();
    if len == 0 {
        return Vec::new();
    }
    unsafe { std::slice::from_raw_parts(pointer, len) }.to_vec()
}

#[test]
fn abi_version_is_stable() {
    assert_eq!(highlite_abi_version(), 1);
}

#[test]
fn ffi_compile_roundtrip_produces_canonical_bundle() {
    let _guard = lock();
    highlite_reset();
    let input = fixture("capture.json");
    assert!(write_input(&input));
    assert_eq!(highlite_run(KIND_COMPILE), STATUS_OK);

    let output = read_output();
    let bundle: CompiledBundle =
        serde_json::from_slice(&output).expect("output should be canonical CompiledBundle JSON");
    assert_eq!(bundle.schema_version, "0.1.0");
    assert!(!bundle.keyframes.is_empty());
    highlite_reset();
    assert_eq!(highlite_output_len(), 0);
}

#[test]
fn ffi_compile_reports_invalid_json_as_a_message() {
    let _guard = lock();
    highlite_reset();
    assert!(write_input(b"not a compile input"));
    assert_eq!(highlite_run(KIND_COMPILE), STATUS_INVALID_INPUT);
    let message = String::from_utf8(read_output()).expect("diagnostics are UTF-8");
    assert!(message.contains("Invalid CompileInput JSON"));
    highlite_reset();
}

#[test]
fn ffi_render_roundtrip_produces_png() {
    let _guard = lock();
    highlite_reset();
    let args = br#"{"crop":null,"annotations":[],"viewport":null,"atMs":1234}"#;
    assert!(write_input(args));
    assert!(write_aux(TINY_PNG));
    assert_eq!(highlite_run(KIND_RENDER_FRAME), STATUS_OK);
    let png = read_output();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");

    assert!(write_input(args));
    assert!(write_aux(b"not an image"));
    assert_eq!(highlite_run(KIND_RENDER_FRAME), STATUS_RENDER_ERROR);

    assert!(write_input(b"{}"));
    assert!(write_aux(TINY_PNG));
    assert_eq!(highlite_run(KIND_RENDER_FRAME), STATUS_INVALID_INPUT);

    highlite_reset();
}

#[test]
fn oversized_allocations_are_refused_and_clear_stale_buffers() {
    let _guard = lock();
    highlite_reset();
    assert!(write_input(&fixture("capture.json")));
    assert_eq!(highlite_run(KIND_COMPILE), STATUS_OK);
    assert!(highlite_output_len() > 0);

    assert!(highlite_input(MAX_INPUT_BYTES + 1).is_null());
    assert_eq!(highlite_output_len(), 0);
    assert!(highlite_aux(MAX_AUX_BYTES + 1).is_null());
    assert_eq!(highlite_output_len(), 0);
    highlite_reset();
}
