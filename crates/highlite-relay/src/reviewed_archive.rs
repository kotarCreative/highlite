//! Validation for the v2 reviewed archive.
//!
//! The v2 browser path compiles the capture with the WebAssembly build of
//! `highlite-compiler`, then exports the exact SDK ZIP around that compiled
//! bundle. This module is the relay's trust boundary for that archive: it
//! accepts only the closed output layout the SDK and embed compiler produce,
//! checks the manifest/report/analysis relations, bounds every declared and
//! decompressed byte, and returns only metadata the route may persist. The
//! uploaded archive itself is never rewritten; the route keeps the original
//! bytes and serves frames from them by numeric index.
//!
//! It deliberately does not decode PNG pixels or reconstruct media. It checks
//! the PNG wrapper shape, the ZIP CRC, and every size bound, which is enough to
//! reject a file that is not the producer's rendered frame without adding an
//! image codec to the relay.

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Seek};

use axum::http::StatusCode;
use highlite_compiler::model::{
    COMPILER_SCHEMA_VERSION, CaptureAnalysis, CaptureReport, HighliteManifest,
    REPORT_SCHEMA_VERSION,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use zip::read::ZipFile;
use zip::{CompressionMethod, ZipArchive};

use super::{
    COMMENTS_FILE_NAME, MANIFEST_SCHEMA_VERSION, MAX_COMMENTS_BYTES, RelayConfig, UploadError,
    checked_session_id,
};

/// The browser compiler currently selects at most 24 frames.
const MAX_FRAME_COUNT: usize = 24;
/// The browser processor rejects a compiled result above this bound before it
/// parses it, so no single compact compiled member can be larger than this.
const MAX_COMPILED_OUTPUT_BYTES: u64 = 64 * 1024 * 1024;
/// The SDK pretty-prints the compiled manifest with two-space indentation, so
/// the ZIP member is larger than the compact manifest inside the compiler
/// output. Size it from the producer's compiled-output ceiling, not from the
/// smaller compact compile-input bound; the archive-wide uncompressed cap still
/// bounds the sum of all retained members.
const MAX_MANIFEST_BYTES: u64 = MAX_COMPILED_OUTPUT_BYTES;
/// The three `web/` views are pretty-printed copies of manifest arrays. Each is
/// bounded like the manifest rather than by the compact compile input, and they
/// are read independently.
const MAX_WEB_BYTES: u64 = MAX_COMPILED_OUTPUT_BYTES;
/// `report.json` and `analysis.json` are compact members of the compiled output.
const MAX_STRUCTURED_BYTES: u64 = MAX_COMPILED_OUTPUT_BYTES;
/// A rendered frame is capped at 32 MiB by the browser compiler.
const MAX_FRAME_BYTES: u64 = 32 * 1024 * 1024;
/// The handoff summary is part of the compiled output and is clamped for
/// display only after it has been read, so the read bound must not be smaller
/// than the producer's compiled-output ceiling.
const MAX_SUMMARY_BYTES: u64 = MAX_COMPILED_OUTPUT_BYTES;
/// Derived title and URL are stored in session metadata and shown in the UI.
const MAX_TITLE_CHARS: usize = 512;
const MAX_URL_CHARS: usize = 2_048;
/// The stored summary is a display value, not the evidence archive.
const MAX_SUMMARY_CHARS: usize = 128 * 1024;
/// A per-frame excerpt is display-only context shown beside one screenshot.
/// The compiler already partitions narration by clause; this bound only keeps a
/// malformed or hostile `analysis.json` from inflating the detail response.
const MAX_FRAME_NARRATION_CHARS: usize = 1_024;
/// Detail reads the same optional `analysis.json` member the ingest path already
/// accepted and validated. Reuse that exact ceiling: a smaller detail-only bound
/// would hide valid narration from an archive ingest accepted, while detail still
/// degrades to no excerpts on any read or parse failure.
const MAX_FRAME_NARRATION_BYTES: u64 = MAX_STRUCTURED_BYTES;
/// Archive member names in the closed v2 layout are short ASCII strings.
const MAX_ENTRY_NAME_BYTES: usize = 255;

const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const PNG_IEND: &[u8; 12] = b"\x00\x00\x00\x00IEND\xaeB\x60\x82";
const PNG_IHDR_MIN_LENGTH: usize = 8 + 4 + 4 + 13 + 4 + PNG_IEND.len();

/// Metadata the relay needs from a validated reviewed archive.
///
/// Details that can only be derived from the archive are returned here; the
/// route may store them split across its session record. The archive bytes stay
/// untouched and are the canonical reviewed artifact.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ReviewedArchive {
    pub(super) session_id: String,
    pub(super) page_title: Option<String>,
    pub(super) page_url: Option<String>,
    pub(super) duration_ms: u64,
    pub(super) summary: String,
    pub(super) comments: Option<String>,
    pub(super) frame_count: usize,
}

/// What the closed v2 output may contain.
struct Inventory {
    /// File name to ZIP index. Directory entries are validated but not stored.
    by_name: HashMap<String, usize>,
}

/// Validate a reviewed v2 archive and return the metadata the route persists.
///
/// `bytes` is the upload body, exactly as received. This function only reads it.
pub(super) fn inspect(bytes: &[u8], config: &RelayConfig) -> Result<ReviewedArchive, UploadError> {
    // The SDK starts the archive with a local file header. Refusing a prefixed
    // archive also prevents a self-extracting/polyglot body from using the
    // ZIP reader's archive-offset detection.
    if !bytes.starts_with(b"PK\x03\x04") {
        return Err(UploadError::bad_request(
            "the archive is not a reviewed ZIP archive",
        ));
    }

    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| UploadError::bad_request("the archive is not a reviewed ZIP archive"))?;
    if archive.offset() != 0 {
        return Err(UploadError::bad_request(
            "the archive has data before its ZIP header",
        ));
    }

    // Directory entries for `web/` and `frames/` are the only expected
    // overhead beyond file entries.
    let max_entries = config.max_files.saturating_add(2);
    if archive.len() > max_entries {
        return Err(UploadError::bad_request("the archive has too many entries"));
    }

    // Rejects duplicate central-directory names, local/central header
    // disagreement, and overlapping entries before any content is read.
    archive
        .validate_header_consistency()
        .map_err(|_| UploadError::bad_request("the archive has an inconsistent ZIP structure"))?;

    let inventory = inventory(&mut archive, config)?;

    // Keep the raw value as well: the `web/` views are byte-for-byte semantic
    // copies of its arrays, while typed deserialization can normalize numbers.
    // The value owns its data, so the raw member is dropped before the typed
    // manifest is built; a large pretty-printed manifest stays one live copy
    // instead of a buffer plus a cloned value plus the typed model.
    let manifest_value: Value = {
        let bytes = read_named(
            &mut archive,
            &inventory,
            "manifest.json",
            MAX_MANIFEST_BYTES,
        )?;
        parse_json(&bytes, "manifest")?
    };
    let manifest = HighliteManifest::deserialize(&manifest_value)
        .map_err(|_| UploadError::unprocessable("the archive manifest JSON is invalid"))?;
    validate_manifest(&manifest)?;
    let session_id = checked_session_id(&manifest.session_id)
        .ok_or_else(|| UploadError::bad_request("manifest.json has an invalid sessionId"))?;

    let has_analysis = inventory.by_name.contains_key("analysis.json");
    let has_comments = inventory.by_name.contains_key(COMMENTS_FILE_NAME);
    let (expected, media_names) = expected_names(&manifest, has_analysis, has_comments)?;
    verify_closed(&inventory, &expected)?;

    // The summary is stored only as a bounded display value. Clamp in this
    // block so the full compiled member is released before the remaining
    // members are read, rather than living until the end of validation.
    let summary = {
        let text = String::from_utf8(read_named(
            &mut archive,
            &inventory,
            "summary.md",
            MAX_SUMMARY_BYTES,
        )?)
        .map_err(|_| UploadError::unprocessable("summary.md must be valid UTF-8"))?;
        if text.trim().is_empty() {
            return Err(UploadError::unprocessable("summary.md must not be empty"));
        }
        clamp_text(&text, MAX_SUMMARY_CHARS)
    };

    let report: CaptureReport = {
        let bytes = read_named(
            &mut archive,
            &inventory,
            "report.json",
            MAX_STRUCTURED_BYTES,
        )?;
        parse_json(&bytes, "report")?
    };

    let analysis = if has_analysis {
        let bytes = read_named(
            &mut archive,
            &inventory,
            "analysis.json",
            MAX_STRUCTURED_BYTES,
        )?;
        Some(parse_json::<CaptureAnalysis>(&bytes, "analysis")?)
    } else {
        None
    };

    verify_web_view(
        &mut archive,
        &inventory,
        "web/interactions.json",
        &manifest_value["timeline"],
    )?;
    verify_web_view(
        &mut archive,
        &inventory,
        "web/targets.json",
        &manifest_value["targets"],
    )?;
    verify_web_view(
        &mut archive,
        &inventory,
        "web/annotations.json",
        &manifest_value["annotations"],
    )?;
    // Every view has been compared; release the parsed manifest before frames
    // are read so a large capture does not hold two metadata copies at once.
    drop(manifest_value);

    let comments = if has_comments {
        read_comments(&mut archive, &inventory)?
    } else {
        None
    };

    for index in 0..manifest.keyframes.len() {
        let path = frame_path(index);
        let frame = read_named(&mut archive, &inventory, &path, MAX_FRAME_BYTES)?;
        if !is_png(&frame) {
            return Err(UploadError::unprocessable("a frame is not a PNG image"));
        }
    }
    for name in &media_names {
        let index = *inventory
            .by_name
            .get(name)
            .ok_or_else(|| UploadError::unprocessable("a referenced media file is missing"))?;
        verify_streamed_file(
            &mut archive,
            index,
            config.max_uncompressed_bytes,
            "a referenced media file is invalid",
        )?;
    }

    validate_report(&report, &manifest)?;
    if let Some(analysis) = analysis.as_ref() {
        validate_analysis(analysis, &manifest)?;
    }

    let page_title = bounded_title(&manifest.page.title);
    let page_url = derive_page_url(&manifest.page.initial_url)?;

    Ok(ReviewedArchive {
        session_id,
        page_title,
        page_url,
        duration_ms: manifest.duration_ms,
        summary,
        comments,
        frame_count: manifest.keyframes.len(),
    })
}

/// Read one rendered frame by its validated numeric index (`1..=24`).
///
/// The caller supplies the same archive bytes it received. The only name this
/// function can read is `frames/frame-NN.png`; user-controlled paths are never
/// used. The returned bytes are bounded and checked as PNG.
pub(super) fn read_frame<R: Read + Seek>(archive: R, frame: usize) -> Result<Vec<u8>, UploadError> {
    if !(1..=MAX_FRAME_COUNT).contains(&frame) {
        return Err(frame_not_found());
    }

    let mut archive = ZipArchive::new(archive).map_err(|_| frame_not_found())?;
    if archive.offset() != 0 {
        return Err(frame_not_found());
    }
    archive
        .validate_header_consistency()
        .map_err(|_| frame_not_found())?;

    let name = frame_path(frame - 1);
    let index = archive.index_for_name(&name).ok_or_else(frame_not_found)?;
    let mut entry = archive.by_index(index).map_err(|_| frame_not_found())?;
    if entry.is_dir()
        || entry.is_symlink()
        || entry.encrypted()
        || !matches!(
            entry.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        )
    {
        return Err(frame_not_found());
    }
    let declared = entry.size();
    if declared > MAX_FRAME_BYTES {
        return Err(UploadError::unprocessable("the frame image is too large"));
    }
    if entry
        .unix_mode()
        .is_some_and(|mode| mode & 0o170000 != 0 && mode & 0o170000 != 0o100000)
    {
        return Err(frame_not_found());
    }

    let mut bytes = Vec::new();
    let reserve = usize::try_from(declared)
        .map_err(|_| UploadError::unprocessable("the frame image is too large"))?;
    bytes
        .try_reserve_exact(reserve)
        .map_err(|_| UploadError::internal("could not allocate the frame image"))?;
    let mut reader = (&mut entry).take(declared.saturating_add(1));
    reader
        .read_to_end(&mut bytes)
        .map_err(|_| UploadError::unprocessable("the frame image is corrupt"))?;
    if bytes.len() as u64 != declared || !is_png(&bytes) {
        return Err(UploadError::unprocessable(
            "the frame image is not a valid rendered PNG",
        ));
    }
    Ok(bytes)
}

/// Read the compiler's per-frame aligned narration (`analysis.keyframes[].said`).
///
/// `analysis.json` is optional in the reviewed layout, and older records may
/// predate it or omit `said`; both cases yield one `None` per frame. The result
/// is ordered exactly like the stored keyframes, so frame `n` maps to index
/// `n - 1`. It reads only the bounded analysis member and never rewrites or
/// stores anything.
pub(super) fn read_frame_narrations<R: Read + Seek>(
    archive: R,
    frame_count: usize,
) -> Result<Vec<Option<String>>, UploadError> {
    if frame_count == 0 || frame_count > MAX_FRAME_COUNT {
        return Ok(Vec::new());
    }

    let mut archive = ZipArchive::new(archive).map_err(|_| frame_narration_error())?;
    if archive.offset() != 0 {
        return Err(frame_narration_error());
    }
    archive
        .validate_header_consistency()
        .map_err(|_| frame_narration_error())?;

    let Some(index) = archive.index_for_name("analysis.json") else {
        return Ok(vec![None; frame_count]);
    };
    let mut entry = archive
        .by_index(index)
        .map_err(|_| frame_narration_error())?;
    if entry.is_dir()
        || entry.is_symlink()
        || entry.encrypted()
        || !matches!(
            entry.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        )
    {
        return Err(frame_narration_error());
    }

    let declared = entry.size();
    if declared > MAX_FRAME_NARRATION_BYTES {
        return Err(UploadError::unprocessable(
            "the reviewed frame narration is too large",
        ));
    }
    // Deserialize straight from the bounded member and keep only the fields the
    // detail view uses. `analysis.json` also carries targets, annotations, and
    // other arrays; building the whole member in memory only to discard them
    // would double the cost of a valid large analysis.
    let reader = (&mut entry).take(declared.saturating_add(1));
    let analysis: FrameNarrationFile = serde_json::from_reader(reader)
        .map_err(|_| UploadError::unprocessable("the reviewed frame narration JSON is invalid"))?;
    if analysis.keyframes.len() != frame_count {
        return Ok(vec![None; frame_count]);
    }

    Ok(analysis
        .keyframes
        .into_iter()
        .map(|frame| frame.said.as_deref().and_then(bounded_frame_narration))
        .collect())
}

fn bounded_frame_narration(value: &str) -> Option<String> {
    let mut clean = String::with_capacity(value.len());
    for character in value.chars() {
        clean.push(if character.is_control() {
            ' '
        } else {
            character
        });
    }
    let text = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        None
    } else {
        Some(text.chars().take(MAX_FRAME_NARRATION_CHARS).collect())
    }
}

fn frame_narration_error() -> UploadError {
    UploadError::internal("could not read the reviewed frame narration")
}

#[derive(Deserialize)]
struct FrameNarrationFile {
    keyframes: Vec<FrameNarrationFrame>,
}

#[derive(Deserialize)]
struct FrameNarrationFrame {
    #[serde(default)]
    said: Option<String>,
}

fn frame_not_found() -> UploadError {
    UploadError::new(StatusCode::NOT_FOUND, "frame not found")
}

fn inventory<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    config: &RelayConfig,
) -> Result<Inventory, UploadError> {
    let mut by_name = HashMap::new();
    let mut seen = HashSet::new();
    let mut file_count = 0usize;
    let mut uncompressed = 0u64;

    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|_| UploadError::bad_request("the archive contains an invalid entry"))?;
        let name = entry
            .name()
            .map_err(|_| UploadError::bad_request("the archive contains an invalid file name"))?;
        let name = name.as_ref();

        validate_entry_name(name)?;
        if entry.enclosed_name().is_none() {
            return Err(UploadError::bad_request(
                "the archive contains an unsafe file path",
            ));
        }

        let lowered = name.to_ascii_lowercase();
        if !seen.insert(lowered) {
            return Err(UploadError::bad_request(
                "the archive contains duplicate entries",
            ));
        }

        let is_dir = entry.is_dir();
        validate_entry_type(&entry, is_dir)?;

        if is_dir {
            if name != "web/" && name != "frames/" {
                return Err(UploadError::bad_request(
                    "the archive contains an unexpected directory",
                ));
            }
        } else {
            file_count = file_count.saturating_add(1);
            if file_count > config.max_files {
                return Err(UploadError::bad_request("the archive has too many files"));
            }
            classify_file_name(name)?;
            by_name.insert(name.to_owned(), index);
        }

        uncompressed = uncompressed.saturating_add(entry.size());
        if uncompressed > config.max_uncompressed_bytes {
            return Err(UploadError::bad_request(
                "the archive exceeds the uncompressed size limit",
            ));
        }
    }

    Ok(Inventory { by_name })
}

fn validate_entry_name(name: &str) -> Result<(), UploadError> {
    if name.is_empty()
        || name.len() > MAX_ENTRY_NAME_BYTES
        || !name.is_ascii()
        || name.starts_with('/')
        || name.contains('\\')
        || name.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
    {
        return Err(UploadError::bad_request(
            "the archive contains an unsafe file name",
        ));
    }

    let body = name.strip_suffix('/').unwrap_or(name);
    if body.is_empty()
        || body
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(UploadError::bad_request(
            "the archive contains an unsafe file path",
        ));
    }
    Ok(())
}

fn validate_entry_type<R: Read + Seek>(
    entry: &ZipFile<'_, R>,
    is_dir: bool,
) -> Result<(), UploadError> {
    if entry.encrypted() || entry.is_symlink() {
        return Err(UploadError::bad_request(
            "the archive contains an unsupported entry",
        ));
    }
    if !matches!(
        entry.compression(),
        CompressionMethod::Stored | CompressionMethod::Deflated
    ) {
        return Err(UploadError::bad_request(
            "the archive contains an unsupported compression method",
        ));
    }

    if let Some(mode) = entry.unix_mode() {
        let file_type = mode & 0o170000;
        let expected = if is_dir { 0o040000 } else { 0o100000 };
        if file_type != 0 && file_type != expected {
            return Err(UploadError::bad_request(
                "the archive contains an ambiguous entry type",
            ));
        }
    }

    if is_dir && (entry.size() != 0 || entry.compressed_size() != 0) {
        return Err(UploadError::bad_request(
            "the archive contains a directory with data",
        ));
    }
    Ok(())
}

fn classify_file_name(name: &str) -> Result<(), UploadError> {
    if matches!(
        name,
        "manifest.json"
            | "summary.md"
            | "report.json"
            | "analysis.json"
            | COMMENTS_FILE_NAME
            | "web/interactions.json"
            | "web/targets.json"
            | "web/annotations.json"
    ) {
        return Ok(());
    }

    if name.starts_with("frames/") {
        return parse_frame_name(name).map(|_| ()).ok_or_else(|| {
            UploadError::bad_request("the archive contains an unexpected frame name")
        });
    }

    if name.starts_with("web/") || name.contains('/') {
        return Err(UploadError::bad_request(
            "the archive contains an unexpected nested file",
        ));
    }

    if is_reserved_root_name(name) {
        return Err(UploadError::bad_request(
            "the archive contains a reserved file name",
        ));
    }
    if !is_media_name(name) {
        return Err(UploadError::bad_request(
            "the archive contains an unexpected file",
        ));
    }
    Ok(())
}

fn is_reserved_root_name(name: &str) -> bool {
    [
        "manifest.json",
        "summary.md",
        "report.json",
        "analysis.json",
        "bundle.json",
        "scrawl.json",
        "contact-sheet.png",
        COMMENTS_FILE_NAME,
        "web",
        "frames",
    ]
    .iter()
    .any(|reserved| name.eq_ignore_ascii_case(reserved))
}

/// Media names are the safe flat names produced by the embed compiler's
/// `archiveMediaName`: one ASCII word, no paths, no reserved bundle names.
fn is_media_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 121
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(*byte, b'.' | b'_' | b'-'))
        && !is_reserved_root_name(name)
}

fn parse_frame_name(name: &str) -> Option<usize> {
    let digits = name.strip_prefix("frames/frame-")?.strip_suffix(".png")?;
    if digits.len() != 2 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = digits.parse::<usize>().ok()?;
    (1..=MAX_FRAME_COUNT).contains(&number).then_some(number)
}

fn frame_path(index: usize) -> String {
    format!("frames/frame-{:02}.png", index + 1)
}

fn expected_names(
    manifest: &HighliteManifest,
    has_analysis: bool,
    has_comments: bool,
) -> Result<(HashSet<String>, Vec<String>), UploadError> {
    let mut expected = HashSet::new();
    for name in [
        "manifest.json",
        "summary.md",
        "report.json",
        "web/interactions.json",
        "web/targets.json",
        "web/annotations.json",
    ] {
        expected.insert(name.to_owned());
    }
    if has_analysis {
        expected.insert("analysis.json".to_owned());
    }
    if has_comments {
        expected.insert(COMMENTS_FILE_NAME.to_owned());
    }

    if manifest.artifacts.contact_sheet.is_some() {
        return Err(UploadError::unprocessable(
            "the reviewed archive must not contain a contact sheet",
        ));
    }

    for (index, keyframe) in manifest.keyframes.iter().enumerate() {
        let path = frame_path(index);
        if keyframe.image_path != path {
            return Err(UploadError::unprocessable(
                "the manifest frame paths are not the reviewed layout",
            ));
        }
        expected.insert(path);
    }

    let mut media = Vec::new();
    for name in [
        manifest.artifacts.audio.as_deref(),
        manifest.artifacts.video.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        if !is_media_name(name) {
            return Err(UploadError::unprocessable(
                "the manifest references an unsupported media file",
            ));
        }
        if media
            .iter()
            .any(|existing: &String| existing.eq_ignore_ascii_case(name))
            || !expected.insert(name.to_owned())
        {
            return Err(UploadError::unprocessable(
                "the manifest reuses a media file name",
            ));
        }
        media.push(name.to_owned());
    }

    Ok((expected, media))
}

fn verify_closed(inventory: &Inventory, expected: &HashSet<String>) -> Result<(), UploadError> {
    for name in inventory.by_name.keys() {
        if !expected.contains(name) {
            return Err(UploadError::bad_request(
                "the archive contains a file outside the reviewed layout",
            ));
        }
    }
    for name in expected {
        if !inventory.by_name.contains_key(name) {
            return Err(UploadError::unprocessable(
                "the archive is missing a required reviewed file",
            ));
        }
    }
    Ok(())
}

fn verify_web_view<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    inventory: &Inventory,
    name: &str,
    expected: &Value,
) -> Result<(), UploadError> {
    let bytes = read_named(archive, inventory, name, MAX_WEB_BYTES)?;
    let view: Value = parse_json(&bytes, "web view")?;
    if &view != expected {
        return Err(UploadError::unprocessable(
            "a web view does not match the manifest",
        ));
    }
    Ok(())
}

fn read_comments<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    inventory: &Inventory,
) -> Result<Option<String>, UploadError> {
    let index = *inventory
        .by_name
        .get(COMMENTS_FILE_NAME)
        .ok_or_else(|| UploadError::unprocessable("the reviewed archive comments are missing"))?;
    let bytes = read_entry(archive, index, MAX_COMMENTS_BYTES as u64).map_err(|error| {
        if error.status == StatusCode::BAD_REQUEST {
            UploadError::unprocessable("comments.txt must be at most 8192 bytes")
        } else {
            error
        }
    })?;
    let comments = String::from_utf8(bytes)
        .map_err(|_| UploadError::unprocessable("comments.txt must be valid UTF-8"))?;
    if comments.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(comments))
    }
}

fn read_named<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    inventory: &Inventory,
    name: &str,
    max: u64,
) -> Result<Vec<u8>, UploadError> {
    let index = *inventory.by_name.get(name).ok_or_else(|| {
        UploadError::unprocessable("the archive is missing a required reviewed file")
    })?;
    read_entry(archive, index, max)
}

fn read_entry<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    index: usize,
    max: u64,
) -> Result<Vec<u8>, UploadError> {
    let mut entry = archive
        .by_index(index)
        .map_err(|_| UploadError::bad_request("the archive entry could not be read"))?;
    if entry.is_dir() {
        return Err(UploadError::bad_request(
            "the archive expected a file but found a directory",
        ));
    }
    let declared = entry.size();
    if declared > max {
        return Err(UploadError::bad_request("a file exceeds the size limit"));
    }
    let reserve =
        usize::try_from(declared).map_err(|_| UploadError::bad_request("a file is too large"))?;
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(reserve)
        .map_err(|_| UploadError::internal("could not allocate an archive file"))?;

    let mut reader = (&mut entry).take(declared.saturating_add(1));
    reader
        .read_to_end(&mut bytes)
        .map_err(|_| UploadError::bad_request("a compressed file is corrupt"))?;
    if bytes.len() as u64 != declared {
        return Err(UploadError::bad_request(
            "a compressed file does not match its declared size",
        ));
    }
    Ok(bytes)
}

/// Verify a file's real decompressed length and CRC without retaining it.
fn verify_streamed_file<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    index: usize,
    max: u64,
    message: &'static str,
) -> Result<(), UploadError> {
    let entry = archive
        .by_index(index)
        .map_err(|_| UploadError::unprocessable(message))?;
    if entry.is_dir() || entry.is_symlink() || entry.encrypted() {
        return Err(UploadError::unprocessable(message));
    }
    let declared = entry.size();
    if declared > max {
        return Err(UploadError::unprocessable(message));
    }

    let mut reader = entry.take(declared.saturating_add(1));
    let mut buffer = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|_| UploadError::unprocessable(message))?;
        if read == 0 {
            break;
        }
        total = total.saturating_add(read as u64);
        if total > declared {
            return Err(UploadError::unprocessable(message));
        }
    }
    if total != declared {
        return Err(UploadError::unprocessable(message));
    }
    Ok(())
}

fn parse_json<T: DeserializeOwned>(bytes: &[u8], what: &'static str) -> Result<T, UploadError> {
    serde_json::from_slice(bytes)
        .map_err(|_| UploadError::unprocessable(format!("the archive {what} JSON is invalid")))
}

fn validate_manifest(manifest: &HighliteManifest) -> Result<(), UploadError> {
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
        return Err(UploadError::unprocessable(
            "unsupported manifest schema version",
        ));
    }
    checked_session_id(&manifest.session_id)
        .ok_or_else(|| UploadError::bad_request("manifest.json has an invalid sessionId"))?;
    if manifest.page.initial_url.trim().is_empty()
        || manifest.page.initial_url.chars().any(char::is_control)
    {
        return Err(UploadError::unprocessable(
            "the manifest page URL is invalid",
        ));
    }
    if manifest.keyframes.len() > MAX_FRAME_COUNT {
        return Err(UploadError::unprocessable(
            "the reviewed archive selects too many frames",
        ));
    }

    let mut event_ids = HashSet::new();
    for event in &manifest.timeline {
        if event.id.is_empty() || !event_ids.insert(event.id.as_str()) {
            return Err(UploadError::unprocessable(
                "the manifest timeline ids are invalid",
            ));
        }
    }
    let mut target_ids = HashSet::new();
    for target in &manifest.targets {
        if target.id.is_empty() || !target_ids.insert(target.id.as_str()) {
            return Err(UploadError::unprocessable(
                "the manifest target ids are invalid",
            ));
        }
    }
    let mut annotation_ids = HashSet::new();
    for annotation in &manifest.annotations {
        if annotation.id.is_empty() || !annotation_ids.insert(annotation.id.as_str()) {
            return Err(UploadError::unprocessable(
                "the manifest annotation ids are invalid",
            ));
        }
    }
    let transcript_ids: HashSet<String> = manifest
        .transcript
        .iter()
        .enumerate()
        .map(|(index, segment)| transcript_id(segment, index))
        .collect();

    let mut keyframe_ids = HashSet::new();
    let mut previous_at_ms = 0u64;
    for (index, keyframe) in manifest.keyframes.iter().enumerate() {
        if keyframe.id.is_empty() || !keyframe_ids.insert(keyframe.id.as_str()) {
            return Err(UploadError::unprocessable(
                "the manifest keyframe ids are invalid",
            ));
        }
        if index > 0 && keyframe.at_ms < previous_at_ms {
            return Err(UploadError::unprocessable(
                "the manifest keyframes are not in capture order",
            ));
        }
        previous_at_ms = keyframe.at_ms;
        if keyframe.at_ms > manifest.duration_ms {
            return Err(UploadError::unprocessable(
                "a manifest keyframe is outside the session duration",
            ));
        }
        if keyframe
            .target_ids
            .iter()
            .any(|id| !target_ids.contains(id.as_str()))
            || keyframe
                .annotation_ids
                .iter()
                .any(|id| !annotation_ids.contains(id.as_str()))
            || keyframe
                .transcript_segment_ids
                .iter()
                .any(|id| !transcript_ids.contains(id))
            || keyframe
                .event_ids
                .iter()
                .any(|id| !event_ids.contains(id.as_str()))
        {
            return Err(UploadError::unprocessable(
                "a manifest keyframe references a missing record",
            ));
        }
    }

    Ok(())
}

fn validate_report(report: &CaptureReport, manifest: &HighliteManifest) -> Result<(), UploadError> {
    if report.schema_version != REPORT_SCHEMA_VERSION {
        return Err(UploadError::unprocessable(
            "unsupported report schema version",
        ));
    }
    if report.session_id != manifest.session_id
        || report.page != manifest.page
        || report.viewport != manifest.viewport
    {
        return Err(UploadError::unprocessable(
            "the report does not describe the manifest session",
        ));
    }

    let events: HashMap<&str, _> = manifest
        .timeline
        .iter()
        .map(|event| (event.id.as_str(), event))
        .collect();
    let keyframe_ids: HashSet<&str> = manifest
        .keyframes
        .iter()
        .map(|keyframe| keyframe.id.as_str())
        .collect();
    let transcript_ids: HashSet<String> = manifest
        .transcript
        .iter()
        .enumerate()
        .map(|(index, segment)| transcript_id(segment, index))
        .collect();
    let target_ids: HashSet<&str> = manifest
        .targets
        .iter()
        .map(|target| target.id.as_str())
        .collect();

    let mut action_ids = HashSet::new();
    for action in &report.actions {
        if !action_ids.insert(action.event_id.as_str()) {
            return Err(UploadError::unprocessable(
                "the report repeats an action event",
            ));
        }
        let Some(event) = events.get(action.event_id.as_str()) else {
            return Err(UploadError::unprocessable(
                "the report references a missing timeline event",
            ));
        };
        if action.seq != event.seq
            || action.at_ms != event.at_ms
            || action.kind != event.kind
            || action.action.trim().is_empty()
        {
            return Err(UploadError::unprocessable(
                "a report action does not match its timeline event",
            ));
        }
        if let Some(target) = action.target.as_ref()
            && !target_ids.contains(target.id.as_str())
        {
            return Err(UploadError::unprocessable(
                "a report action references a missing target",
            ));
        }
        if action.at_ms > manifest.duration_ms {
            return Err(UploadError::unprocessable(
                "a report action is outside the session duration",
            ));
        }
        if action
            .evidence
            .keyframe_ids
            .iter()
            .any(|id| !keyframe_ids.contains(id.as_str()))
            || action
                .evidence
                .transcript_segment_ids
                .iter()
                .any(|id| !transcript_ids.contains(id))
            || !(0.0..=1.0).contains(&action.evidence.confidence)
        {
            return Err(UploadError::unprocessable(
                "a report action has invalid evidence links",
            ));
        }
    }

    for narration in &report.narration {
        if !transcript_ids.contains(&narration.id)
            || narration.start_ms > narration.end_ms
            || narration.end_ms > manifest.duration_ms
        {
            return Err(UploadError::unprocessable(
                "the report narration does not match the manifest transcript",
            ));
        }
    }

    Ok(())
}

fn validate_analysis(
    analysis: &CaptureAnalysis,
    manifest: &HighliteManifest,
) -> Result<(), UploadError> {
    if analysis.schema_version != COMPILER_SCHEMA_VERSION {
        return Err(UploadError::unprocessable(
            "unsupported analysis schema version",
        ));
    }
    if analysis.session_id != manifest.session_id
        || analysis.duration_ms != manifest.duration_ms
        || analysis.page != manifest.page
        || analysis.transcript.segments != manifest.transcript
        || analysis.targets != manifest.targets
        || analysis.annotations != manifest.annotations
        || analysis.warnings != manifest.capture_warnings
    {
        return Err(UploadError::unprocessable(
            "the analysis does not describe the manifest session",
        ));
    }
    if analysis.transcript.has_word_timings
        != manifest
            .transcript
            .iter()
            .any(|segment| !segment.word_timings.is_empty())
    {
        return Err(UploadError::unprocessable(
            "the analysis transcript metadata is inconsistent",
        ));
    }

    if analysis.keyframes.len() != manifest.keyframes.len() {
        return Err(UploadError::unprocessable(
            "the analysis and manifest frame lists disagree",
        ));
    }
    let event_ids: HashSet<&str> = manifest
        .timeline
        .iter()
        .map(|event| event.id.as_str())
        .collect();
    let keyframe_ids: HashSet<&str> = manifest
        .keyframes
        .iter()
        .map(|keyframe| keyframe.id.as_str())
        .collect();
    let transcript_ids: HashSet<String> = manifest
        .transcript
        .iter()
        .enumerate()
        .map(|(index, segment)| transcript_id(segment, index))
        .collect();
    let target_ids: HashSet<&str> = manifest
        .targets
        .iter()
        .map(|target| target.id.as_str())
        .collect();

    for (position, (selected, compiled)) in manifest
        .keyframes
        .iter()
        .zip(analysis.keyframes.iter())
        .enumerate()
    {
        if compiled.id != selected.id
            || compiled.index != position + 1
            || compiled.at_ms != selected.at_ms
            || compiled.reason != selected.reason
            || compiled.image_path != selected.image_path
            || compiled.target_ids != selected.target_ids
            || compiled.annotation_ids != selected.annotation_ids
            || compiled.transcript_segment_ids != selected.transcript_segment_ids
            || compiled.event_ids != selected.event_ids
        {
            return Err(UploadError::unprocessable(
                "the analysis keyframes do not match the manifest",
            ));
        }
    }

    for alignment in &analysis.alignment {
        if !event_ids.contains(alignment.event_id.as_str())
            || alignment
                .keyframe_ids
                .iter()
                .any(|id| !keyframe_ids.contains(id.as_str()))
            || alignment
                .segment_ids
                .iter()
                .any(|id| !transcript_ids.contains(id))
            || !(0.0..=1.0).contains(&alignment.confidence)
        {
            return Err(UploadError::unprocessable(
                "the analysis alignment has invalid references",
            ));
        }
    }

    for reference in &analysis.docs_refs {
        if !target_ids.contains(reference.target_id.as_str()) {
            return Err(UploadError::unprocessable(
                "the analysis documentation reference is not a manifest target",
            ));
        }
    }

    Ok(())
}

fn transcript_id(segment: &highlite_compiler::model::TranscriptSegment, index: usize) -> String {
    segment
        .id
        .clone()
        .unwrap_or_else(|| format!("segment-{}", index + 1))
}

fn bounded_title(title: &str) -> Option<String> {
    let title = title.trim();
    (!title.is_empty()).then(|| clamp_text(title, MAX_TITLE_CHARS))
}

fn derive_page_url(initial_url: &str) -> Result<Option<String>, UploadError> {
    // The canonical sanitizer removes credentials, query strings, and fragments
    // without changing the address itself.
    let url = highlite_compiler::sanitize_url(initial_url);
    let url = url.trim();
    if url.is_empty() {
        return Ok(None);
    }
    if url.chars().any(char::is_control) {
        return Err(UploadError::unprocessable(
            "the manifest page URL is invalid",
        ));
    }
    Ok(Some(clamp_text(url, MAX_URL_CHARS)))
}

fn clamp_text(value: &str, max_chars: usize) -> String {
    match value.char_indices().nth(max_chars) {
        Some((index, _)) => {
            let mut text = value[..index].to_owned();
            text.push('…');
            text
        }
        None => value.to_owned(),
    }
}

fn is_png(bytes: &[u8]) -> bool {
    bytes.len() >= PNG_IHDR_MIN_LENGTH
        && bytes.starts_with(PNG_SIGNATURE)
        && &bytes[8..12] == b"\x00\x00\x00\x0d"
        && &bytes[12..16] == b"IHDR"
        && bytes.ends_with(PNG_IEND)
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Write};
    use std::path::PathBuf;

    use highlite_compiler::{BundleOptions, CompileOptions};
    use serde_json::{Value, json};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipArchive, ZipWriter};

    use super::*;
    use crate::MAX_COMMENTS_BYTES;

    const FIXTURE: &str = include_str!("../../../fixtures/expected-bundle.json");

    struct Parts {
        manifest: Value,
        summary: String,
        report: Value,
        analysis: Option<Value>,
        web_targets: Option<Value>,
        frames: Vec<(String, Vec<u8>)>,
        media: Vec<(String, Vec<u8>)>,
        comments: Option<Vec<u8>>,
        extras: Vec<(String, Vec<u8>)>,
        include_report: bool,
        dirs: bool,
        symlink: Option<String>,
    }

    impl Parts {
        fn browser_realistic() -> Self {
            let fixture: Value = serde_json::from_str(FIXTURE).expect("fixture JSON");
            let mut manifest = fixture["manifest"].clone();
            let mut analysis = fixture["analysis"].clone();

            let count = manifest["keyframes"]
                .as_array()
                .expect("manifest keyframes")
                .len();
            for index in 0..count {
                let path = frame_path(index);
                manifest["keyframes"][index]["imagePath"] = json!(path);
                analysis["keyframes"][index]["imagePath"] = json!(path);
            }

            let frames = (0..count)
                .map(|index| (frame_path(index), png_bytes()))
                .collect();

            Self {
                manifest,
                summary: fixture["summary"].as_str().expect("summary").to_owned(),
                report: fixture["report"].clone(),
                analysis: Some(analysis),
                web_targets: None,
                frames,
                media: Vec::new(),
                comments: None,
                extras: Vec::new(),
                include_report: true,
                dirs: true,
                symlink: None,
            }
        }

        fn archive(&self) -> Vec<u8> {
            let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
            let file_options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            let dir_options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

            if self.dirs {
                // JSZip writes implicit folders as explicit directory entries.
                writer.add_directory("web/", dir_options).unwrap();
                writer.add_directory("frames/", dir_options).unwrap();
            }

            write_zip(
                &mut writer,
                "manifest.json",
                &serde_json::to_vec_pretty(&self.manifest).unwrap(),
                file_options,
            );
            write_zip(
                &mut writer,
                "summary.md",
                self.summary.as_bytes(),
                file_options,
            );
            let interactions = json!(self.manifest["timeline"].clone());
            write_zip(
                &mut writer,
                "web/interactions.json",
                &serde_json::to_vec_pretty(&interactions).unwrap(),
                file_options,
            );
            let targets = self
                .web_targets
                .as_ref()
                .unwrap_or(&self.manifest["targets"]);
            write_zip(
                &mut writer,
                "web/targets.json",
                &serde_json::to_vec_pretty(targets).unwrap(),
                file_options,
            );
            write_zip(
                &mut writer,
                "web/annotations.json",
                &serde_json::to_vec_pretty(&self.manifest["annotations"]).unwrap(),
                file_options,
            );
            if self.include_report {
                write_zip(
                    &mut writer,
                    "report.json",
                    &serde_json::to_vec(&self.report).unwrap(),
                    file_options,
                );
            }
            if let Some(analysis) = self.analysis.as_ref() {
                write_zip(
                    &mut writer,
                    "analysis.json",
                    &serde_json::to_vec(analysis).unwrap(),
                    file_options,
                );
            }
            for (name, bytes) in &self.frames {
                write_zip(&mut writer, name, bytes, file_options);
            }
            for (name, bytes) in &self.media {
                write_zip(&mut writer, name, bytes, file_options);
            }
            if let Some(comments) = self.comments.as_ref() {
                write_zip(&mut writer, COMMENTS_FILE_NAME, comments, file_options);
            }
            for (name, bytes) in &self.extras {
                write_zip(&mut writer, name, bytes, file_options);
            }
            if let Some(name) = self.symlink.as_ref() {
                write_zip(&mut writer, name, b"target", file_options);
            }

            let mut bytes = writer.finish().unwrap().into_inner();
            if let Some(name) = self.symlink.as_ref() {
                mark_entry_as_symlink(&mut bytes, name);
            }
            bytes
        }
    }

    fn write_zip(
        writer: &mut ZipWriter<Cursor<Vec<u8>>>,
        name: &str,
        bytes: &[u8],
        options: SimpleFileOptions,
    ) {
        writer.start_file(name, options).unwrap();
        writer.write_all(bytes).unwrap();
    }

    fn png_bytes() -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(b"\x00\x00\x00\x0dIHDR");
        bytes.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
        bytes.extend_from_slice(b"\x00\x00\x00\x00");
        bytes.extend_from_slice(PNG_IEND);
        bytes
    }

    /// JSZip sets the DOS directory bit; this marks a central-directory entry
    /// as a Unix symbolic link so the validator's type check is exercised.
    fn mark_entry_as_symlink(bytes: &mut [u8], name: &str) {
        let mut offset = 0usize;
        while let Some(found) = find_signature(&bytes[offset..], b"PK\x01\x02") {
            let start = offset + found;
            let name_length = u16::from_le_bytes([bytes[start + 28], bytes[start + 29]]) as usize;
            let extra_length = u16::from_le_bytes([bytes[start + 30], bytes[start + 31]]) as usize;
            let comment_length =
                u16::from_le_bytes([bytes[start + 32], bytes[start + 33]]) as usize;
            let entry_name = &bytes[start + 46..start + 46 + name_length];
            if entry_name == name.as_bytes() {
                // Unix made-by, with 0o120777 in the high external-attribute bits.
                bytes[start + 4] = 0x1e;
                bytes[start + 5] = 0x03;
                bytes[start + 38..start + 42].copy_from_slice(&(0o120777u32 << 16).to_le_bytes());
                return;
            }
            offset = start + 46 + name_length + extra_length + comment_length;
        }
        panic!("central directory entry {name} not found");
    }

    fn find_signature(bytes: &[u8], signature: &[u8; 4]) -> Option<usize> {
        bytes
            .windows(signature.len())
            .position(|window| window == signature)
    }

    fn config() -> RelayConfig {
        RelayConfig {
            bind: "127.0.0.1:0".to_owned(),
            data_dir: PathBuf::from("/tmp/highlite-reviewed-archive-test"),
            config_dir: PathBuf::new(),
            ingest_tokens: vec!["ingest-secret".to_owned()],
            read_tokens: vec!["read-secret".to_owned()],
            allowed_hosts: vec!["relay.test".to_owned()],
            allowed_origins: vec!["https://app.test".to_owned()],
            max_upload_bytes: 16 * 1024 * 1024,
            max_uncompressed_bytes: 64 * 1024 * 1024,
            max_files: 100,
            concurrency: 1,
            transcriber_command: None,
            parakeet: None,
            language: None,
            keep_uploads: false,
            allow_pipelines: false,
            pipelines_file: None,
            pipeline_concurrency: 1,
            compile: CompileOptions::default(),
            bundle: BundleOptions::default(),
            webhook: None,
        }
    }

    fn inspect_parts(parts: &Parts) -> Result<ReviewedArchive, UploadError> {
        inspect(&parts.archive(), &config())
    }

    fn assert_rejected(parts: &Parts) {
        assert!(inspect_parts(parts).is_err(), "archive should be rejected");
    }

    #[test]
    fn accepts_the_browser_compiled_layout_and_frame_reader() {
        let mut parts = Parts::browser_realistic();
        parts.comments = Some(b"Primary action: open the report.\n".to_vec());
        parts.media = vec![("audio.webm".to_owned(), b"audio bytes".to_vec())];
        parts.manifest["artifacts"]["audio"] = json!("audio.webm");
        // Keep the web view and manifest identical after adding the artifact.
        let bytes = parts.archive();

        let reviewed = inspect(&bytes, &config()).expect("reviewed archive");
        assert_eq!(reviewed.session_id, "session-1");
        assert_eq!(reviewed.page_title.as_deref(), Some("Analytics"));
        assert_eq!(
            reviewed.page_url.as_deref(),
            Some("https://app.example.com/analytics")
        );
        assert_eq!(reviewed.duration_ms, 60_000);
        assert!(!reviewed.summary.trim().is_empty());
        assert_eq!(
            reviewed.comments.as_deref(),
            Some("Primary action: open the report.\n")
        );
        assert_eq!(reviewed.frame_count, 4);

        let frame = read_frame(Cursor::new(&bytes), 1).expect("first frame");
        assert_eq!(frame, png_bytes());
        assert!(read_frame(Cursor::new(&bytes), 0).is_err());
        assert!(read_frame(Cursor::new(&bytes), 25).is_err());

        let narration = read_frame_narrations(Cursor::new(&bytes), reviewed.frame_count)
            .expect("frame narration");
        assert_eq!(
            narration,
            vec![
                Some("This is the filter that breaks the chart.".to_owned()),
                Some("And here the retention number drops.".to_owned()),
                Some("I am circling the number that moved.".to_owned()),
                None,
            ],
            "fixture narration stays attached to its keyframe order"
        );
    }

    #[test]
    fn frame_narration_is_optional_and_bounded_plain_text() {
        let mut parts = Parts::browser_realistic();
        let analysis = parts.analysis.as_mut().expect("fixture analysis");
        analysis["keyframes"][0]["said"] = json!("  <b>first</b>\u{0}\n line  ");
        analysis["keyframes"][1]["said"] = json!("x".repeat(MAX_FRAME_NARRATION_CHARS + 50));
        analysis["keyframes"][2]
            .as_object_mut()
            .expect("frame object")
            .remove("said");

        let reviewed = inspect_parts(&parts).expect("bounded narration");
        let narration =
            read_frame_narrations(Cursor::new(parts.archive()), reviewed.frame_count).unwrap();
        assert_eq!(
            narration[0].as_deref(),
            Some("<b>first</b> line"),
            "controls are normalized as plain text, not HTML"
        );
        assert_eq!(
            narration[1].as_ref().unwrap().chars().count(),
            MAX_FRAME_NARRATION_CHARS
        );
        assert_eq!(narration[2], None);
        assert_eq!(narration[3], None);

        let mut without_analysis = Parts::browser_realistic();
        without_analysis.analysis = None;
        let reviewed = inspect_parts(&without_analysis).expect("analysis is optional");
        assert_eq!(
            read_frame_narrations(
                Cursor::new(without_analysis.archive()),
                reviewed.frame_count
            )
            .unwrap(),
            vec![None; reviewed.frame_count]
        );
    }

    #[test]
    fn frame_narration_reads_analysis_larger_than_the_former_detail_cap() {
        const FORMER_DETAIL_CAP: usize = 8 * 1024 * 1024;
        assert_eq!(
            MAX_FRAME_NARRATION_BYTES, MAX_STRUCTURED_BYTES,
            "detail must accept the same analysis.json bound as ingest"
        );

        let mut parts = Parts::browser_realistic();
        // Ingest already accepts and validates this member at the compiled-output
        // bound. A detail-only 8 MiB cap used to reject it after storage.
        parts.analysis.as_mut().expect("fixture analysis")["unmodeledAnalysisMetadata"] =
            json!("a".repeat(FORMER_DETAIL_CAP + 1_024));

        let reviewed = inspect_parts(&parts).expect("ingest accepts the larger analysis");
        let narration =
            read_frame_narrations(Cursor::new(parts.archive()), reviewed.frame_count).unwrap();
        assert_eq!(
            narration[0].as_deref(),
            Some("This is the filter that breaks the chart.")
        );
        assert_eq!(narration[3], None);
    }

    #[test]
    fn accepts_an_archive_without_optional_analysis_comments_or_frames() {
        let mut parts = Parts::browser_realistic();
        parts.analysis = None;
        let reviewed = inspect_parts(&parts).expect("optional analysis");
        assert_eq!(reviewed.comments, None);

        let mut zero_frames = Parts::browser_realistic();
        zero_frames.analysis = None;
        zero_frames.frames.clear();
        zero_frames.manifest["keyframes"] = json!([]);
        zero_frames.report["actions"] = json!([]);
        let reviewed = inspect_parts(&zero_frames).expect("zero-frame archive");
        assert_eq!(reviewed.frame_count, 0);
    }

    #[test]
    fn derives_a_sanitized_url_and_bounds_title_and_summary() {
        let mut parts = Parts::browser_realistic();
        let unsafe_url = "https://user:pass@app.example.com:8443/report?token=secret#frag";
        let long_title = "t".repeat(MAX_TITLE_CHARS + 40);
        parts.manifest["page"]["initialUrl"] = json!(unsafe_url);
        parts.manifest["page"]["title"] = json!(long_title);
        parts.report["page"]["initialUrl"] = json!(unsafe_url);
        parts.report["page"]["title"] = json!(long_title);
        let analysis = parts.analysis.as_mut().unwrap();
        analysis["page"]["initialUrl"] = json!(unsafe_url);
        analysis["page"]["title"] = json!(long_title);
        parts.summary = "s".repeat(MAX_SUMMARY_CHARS + 100);

        let reviewed = inspect_parts(&parts).expect("sanitized metadata");
        assert_eq!(
            reviewed.page_url.as_deref(),
            Some("https://app.example.com:8443/report")
        );
        assert_eq!(
            reviewed.page_title.as_deref().unwrap().chars().count(),
            MAX_TITLE_CHARS + 1
        );
        assert_eq!(reviewed.summary.chars().count(), MAX_SUMMARY_CHARS + 1);
    }

    #[test]
    fn accepts_pretty_printed_members_larger_than_the_compact_input_bound() {
        const FORMER_MANIFEST_CAP: usize = 8 * 1024 * 1024;

        let mut parts = Parts::browser_realistic();
        // The SDK writes the compiled manifest with two-space indentation, so a
        // valid member can exceed the compact compile-input bound the relay
        // used to assume. An unmodeled field inflates only this member; the
        // typed manifest and every cross-file relation ignore it.
        parts.manifest["unmodeledMetadata"] = json!("m".repeat(FORMER_MANIFEST_CAP + 1));
        // The handoff summary is generated from that same capture and can
        // exceed the former 1 MiB read cap before it is clamped for display.
        parts.summary = "s".repeat(2 * 1024 * 1024);

        let reviewed = inspect_parts(&parts).expect("large compiled members");
        assert_eq!(reviewed.summary.chars().count(), MAX_SUMMARY_CHARS + 1);
    }

    #[test]
    fn rejects_v1_outputs_and_arbitrary_files() {
        for name in [
            "bundle.json",
            "scrawl.json",
            "contact-sheet.png",
            "extra.txt",
            "frames/frame-03.png.tmp",
            "web/nested.json",
            "web",
        ] {
            let mut parts = Parts::browser_realistic();
            parts.extras.push((name.to_owned(), b"extra".to_vec()));
            assert!(
                inspect_parts(&parts).is_err(),
                "{name} should not be accepted"
            );
        }
    }

    #[test]
    fn rejects_non_contiguous_or_unknown_frame_names() {
        let mut parts = Parts::browser_realistic();
        parts.frames.remove(1);
        assert_rejected(&parts);

        let mut renamed = Parts::browser_realistic();
        renamed.frames[0].0 = "frames/frame-001.png".to_owned();
        renamed.manifest["keyframes"][0]["imagePath"] = json!("frames/frame-001.png");
        renamed.analysis.as_mut().unwrap()["keyframes"][0]["imagePath"] =
            json!("frames/frame-001.png");
        assert_rejected(&renamed);

        let mut extra = Parts::browser_realistic();
        extra
            .frames
            .push(("frames/frame-25.png".to_owned(), png_bytes()));
        assert_rejected(&extra);
    }

    #[test]
    fn rejects_missing_required_files_and_mismatched_views() {
        let mut missing_report = Parts::browser_realistic();
        missing_report.include_report = false;
        assert_rejected(&missing_report);

        let mut bad_targets = Parts::browser_realistic();
        bad_targets.web_targets = Some(json!([]));
        assert_rejected(&bad_targets);

        // ZIP writers may reject an exact duplicate at write time, so use a
        // case-only variant to exercise the validator's own case-fold check.
        let mut duplicate = Parts::browser_realistic();
        duplicate
            .extras
            .push(("WEB/annotations.json".to_owned(), b"[]".to_vec()));
        assert_rejected(&duplicate);
    }

    #[test]
    fn rejects_report_and_analysis_session_mismatches() {
        let mut report = Parts::browser_realistic();
        report.report["sessionId"] = json!("session-2");
        assert_rejected(&report);

        let mut analysis = Parts::browser_realistic();
        analysis.analysis.as_mut().unwrap()["durationMs"] = json!(1);
        assert_rejected(&analysis);

        let mut schema = Parts::browser_realistic();
        schema.manifest["schemaVersion"] = json!("0.2.0");
        assert_rejected(&schema);
    }

    #[test]
    fn rejects_case_insensitive_duplicates_and_type_ambiguity() {
        let mut duplicate = Parts::browser_realistic();
        duplicate
            .extras
            .push(("Manifest.json".to_owned(), b"{}".to_vec()));
        assert_rejected(&duplicate);

        let mut ambiguous = Parts::browser_realistic();
        ambiguous
            .extras
            .push(("frames".to_owned(), b"not a directory".to_vec()));
        assert_rejected(&ambiguous);

        let mut symlink = Parts::browser_realistic();
        symlink.symlink = Some("link".to_owned());
        let error = inspect_parts(&symlink).unwrap_err();
        assert!(
            error.message.contains("unsupported entry"),
            "a symlink must fail the entry-type check, got {error:?}"
        );
    }

    #[test]
    fn rejects_traversal_absolute_backslash_and_control_names() {
        for name in [
            "../manifest.json",
            "/tmp/manifest.json",
            "frames\\frame-01.png",
        ] {
            let mut parts = Parts::browser_realistic();
            parts.extras.push((name.to_owned(), b"x".to_vec()));
            assert!(
                inspect_parts(&parts).is_err(),
                "{name} should not be accepted"
            );
        }
        assert!(validate_entry_name("a\u{0}b").is_err());
        assert!(validate_entry_name("./a").is_err());
        assert!(validate_entry_name("web//a.json").is_err());
        assert!(validate_entry_name("frames/frame-01.png").is_ok());
    }

    #[test]
    fn enforces_archive_and_comment_limits() {
        let mut parts = Parts::browser_realistic();
        parts.comments = Some(vec![b'a'; MAX_COMMENTS_BYTES + 1]);
        assert_rejected(&parts);

        let mut invalid_utf8 = Parts::browser_realistic();
        invalid_utf8.comments = Some(b"not valid: \xff".to_vec());
        assert_rejected(&invalid_utf8);

        let mut limited = config();
        limited.max_uncompressed_bytes = 128;
        assert!(inspect(&Parts::browser_realistic().archive(), &limited).is_err());

        let mut few_files = config();
        few_files.max_files = 4;
        assert!(inspect(&Parts::browser_realistic().archive(), &few_files).is_err());
    }

    #[test]
    fn rejects_a_frame_that_is_not_png() {
        let mut parts = Parts::browser_realistic();
        parts.frames[0].1 = b"not a png".to_vec();
        assert_rejected(&parts);

        let bytes = Parts::browser_realistic().archive();
        // The archive is intact, but a requested frame cannot be read as an
        // image if another file is substituted later.
        assert!(read_frame(Cursor::new(&bytes), 2).is_ok());
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert!(archive.by_name("frames/frame-02.png").is_ok());
    }

    #[test]
    fn validates_media_artifact_names_and_existence() {
        let mut missing = Parts::browser_realistic();
        missing.manifest["artifacts"]["audio"] = json!("audio.webm");
        assert_rejected(&missing);

        let mut nested = Parts::browser_realistic();
        nested.manifest["artifacts"]["video"] = json!("captures/recording.mp4");
        nested.media = vec![("recording.mp4".to_owned(), b"video".to_vec())];
        assert_rejected(&nested);

        let mut valid = Parts::browser_realistic();
        valid.manifest["artifacts"]["video"] = json!("recording.mp4");
        valid.media = vec![("recording.mp4".to_owned(), b"video".to_vec())];
        assert!(inspect_parts(&valid).is_ok());
    }
}
