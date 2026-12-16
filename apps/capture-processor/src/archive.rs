//! Bounded, no-follow extraction for an uploaded raw capture ZIP.
//!
//! The archive is untrusted browser output. Extraction is intentionally
//! closed: only regular files and directories, relative ASCII paths, no
//! duplicates, no encryption, and hard limits on entry count and decompressed
//! bytes. The compiler later revalidates every manifest-referenced media path.

use std::collections::HashSet;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};

use highlite_compiler::HighliteManifest;
use highlite_compiler::bundle::resolve_capture_path;
use tempfile::TempDir;
use zip::read::ZipFile;
use zip::{CompressionMethod, ZipArchive};

/// The Convex source route bounds the stored ZIP to 50 MiB.
pub const MAX_COMPRESSED_BYTES: u64 = 50 * 1024 * 1024;
/// Selected frames, a few raw candidates, narration, and JSON stay well below
/// this. It is a decompression-bomb ceiling, not a product target.
pub const MAX_UNCOMPRESSED_BYTES: u64 = 256 * 1024 * 1024;
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_FILES: usize = 2_048;
pub const MAX_ENTRIES: usize = 4_096;
pub const MAX_ENTRY_NAME_BYTES: usize = 512;
pub const MAX_PATH_COMPONENTS: usize = 8;
pub const MAX_MANIFEST_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_MANIFEST_KEYFRAMES: usize = 2_000;

const MANIFEST_SCHEMA_VERSION: &str = "0.1.0";
const ZIP_LOCAL_HEADER: &[u8; 4] = b"PK\x03\x04";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveLimits {
    pub max_compressed_bytes: u64,
    pub max_uncompressed_bytes: u64,
    pub max_file_bytes: u64,
    pub max_files: usize,
    pub max_entries: usize,
    pub max_manifest_bytes: u64,
    pub max_manifest_keyframes: usize,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_compressed_bytes: MAX_COMPRESSED_BYTES,
            max_uncompressed_bytes: MAX_UNCOMPRESSED_BYTES,
            max_file_bytes: MAX_FILE_BYTES,
            max_files: MAX_FILES,
            max_entries: MAX_ENTRIES,
            max_manifest_bytes: MAX_MANIFEST_BYTES,
            max_manifest_keyframes: MAX_MANIFEST_KEYFRAMES,
        }
    }
}

/// Invalid input is terminal for the upload. Internal failures (disk, tempdir)
/// leave the job queued for a later poll.
#[derive(Debug)]
pub enum ArchiveError {
    Invalid(&'static str),
    Internal(String),
}

impl ArchiveError {
    pub fn is_invalid(&self) -> bool {
        matches!(self, Self::Invalid(_))
    }
}

impl fmt::Display for ArchiveError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(reason) => write!(formatter, "invalid source archive: {reason}"),
            Self::Internal(_) => formatter.write_str("source archive could not be processed"),
        }
    }
}

impl std::error::Error for ArchiveError {}

#[derive(Debug)]
pub struct ExtractedCapture {
    pub capture_dir: PathBuf,
    pub manifest: HighliteManifest,
    _work: TempDir,
}

impl ExtractedCapture {
    /// Release the owned temporary directory alongside the extracted paths so a
    /// caller can keep the tree alive while compiling and drop it afterwards.
    pub(crate) fn into_parts(self) -> (TempDir, PathBuf, HighliteManifest) {
        (self._work, self.capture_dir, self.manifest)
    }
}

pub fn extract_capture(
    bytes: &[u8],
    work_parent: &Path,
    limits: &ArchiveLimits,
) -> Result<ExtractedCapture, ArchiveError> {
    if bytes.len() as u64 > limits.max_compressed_bytes {
        return Err(ArchiveError::Invalid("compressed source is too large"));
    }
    if !bytes.starts_with(ZIP_LOCAL_HEADER) {
        return Err(ArchiveError::Invalid("source is not a ZIP archive"));
    }

    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| ArchiveError::Invalid("source is not a readable ZIP archive"))?;
    if archive.offset() != 0 {
        return Err(ArchiveError::Invalid(
            "source has data before its ZIP header",
        ));
    }
    if archive.len() > limits.max_entries {
        return Err(ArchiveError::Invalid("source has too many entries"));
    }
    archive
        .validate_header_consistency()
        .map_err(|_| ArchiveError::Invalid("source ZIP structure is inconsistent"))?;

    let work = tempfile::Builder::new()
        .prefix(".work-")
        .tempdir_in(work_parent)
        .map_err(|error| {
            ArchiveError::Internal(format!("could not create work directory: {error}"))
        })?;
    let capture_dir = work.path().join("capture");
    fs::create_dir(&capture_dir).map_err(|error| {
        ArchiveError::Internal(format!("could not create extraction directory: {error}"))
    })?;

    let mut seen = HashSet::new();
    let mut files = 0usize;
    let mut extracted = 0u64;

    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| ArchiveError::Invalid("source contains an invalid entry"))?;
        let name = entry
            .name()
            .map_err(|_| ArchiveError::Invalid("source contains an invalid name"))?
            .as_ref()
            .to_owned();
        let relative = safe_entry_path(&name)?;
        validate_entry_type(&entry)?;

        let lowered = name.to_ascii_lowercase();
        if !seen.insert(lowered) {
            return Err(ArchiveError::Invalid("source contains duplicate entries"));
        }

        if entry.is_dir() {
            if entry.size() != 0 || entry.compressed_size() != 0 {
                return Err(ArchiveError::Invalid(
                    "source contains a directory with data",
                ));
            }
            continue;
        }

        files = files.saturating_add(1);
        if files > limits.max_files {
            return Err(ArchiveError::Invalid("source has too many files"));
        }
        let declared = entry.size();
        if declared > limits.max_file_bytes {
            return Err(ArchiveError::Invalid(
                "a source file exceeds the per-file limit",
            ));
        }
        if extracted.saturating_add(declared) > limits.max_uncompressed_bytes {
            return Err(ArchiveError::Invalid(
                "source exceeds the decompressed size limit",
            ));
        }

        let destination = capture_dir.join(&relative);
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                ArchiveError::Internal(format!("could not create extraction directory: {error}"))
            })?;
        }
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|error| {
                ArchiveError::Internal(format!("could not create extracted file: {error}"))
            })?;
        let remaining = limits
            .max_uncompressed_bytes
            .saturating_sub(extracted)
            .saturating_add(1);
        let copied = std::io::copy(&mut (&mut entry).take(remaining), &mut output)
            .map_err(|_| ArchiveError::Invalid("a compressed file is corrupt"))?;
        if copied != declared {
            return Err(ArchiveError::Invalid(
                "a compressed file does not match its declared size",
            ));
        }
        extracted = extracted.saturating_add(copied);
        if extracted > limits.max_uncompressed_bytes {
            return Err(ArchiveError::Invalid(
                "source exceeds the decompressed size limit",
            ));
        }
    }

    ensure_regular_tree(&capture_dir)?;

    let manifest_path = capture_dir.join("manifest.json");
    let manifest = read_manifest(&manifest_path, limits)?;
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
        return Err(ArchiveError::Invalid("unsupported manifest schema version"));
    }
    if manifest.keyframes.len() > limits.max_manifest_keyframes {
        return Err(ArchiveError::Invalid("manifest has too many keyframes"));
    }
    for keyframe in &manifest.keyframes {
        resolve_capture_path(&capture_dir, &keyframe.image_path)
            .map_err(|_| ArchiveError::Invalid("manifest references an unavailable frame"))?;
    }
    for media in [&manifest.artifacts.audio, &manifest.artifacts.video]
        .into_iter()
        .flatten()
    {
        resolve_capture_path(&capture_dir, media)
            .map_err(|_| ArchiveError::Invalid("manifest references unavailable media"))?;
    }

    Ok(ExtractedCapture {
        capture_dir,
        manifest,
        _work: work,
    })
}

fn safe_entry_path(name: &str) -> Result<PathBuf, ArchiveError> {
    if name.is_empty()
        || name.len() > MAX_ENTRY_NAME_BYTES
        || !name.is_ascii()
        || name.starts_with('/')
        || name.contains('\\')
        || name.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
    {
        return Err(ArchiveError::Invalid("source contains an unsafe file name"));
    }

    let body = name.strip_suffix('/').unwrap_or(name);
    if body.is_empty() {
        return Err(ArchiveError::Invalid("source contains an unsafe path"));
    }
    let mut relative = PathBuf::new();
    let mut components = 0usize;
    for segment in body.split('/') {
        components += 1;
        if components > MAX_PATH_COMPONENTS
            || segment.is_empty()
            || segment == "."
            || segment == ".."
        {
            return Err(ArchiveError::Invalid("source contains an unsafe path"));
        }
        relative.push(segment);
    }
    let mut check = relative.components();
    match (check.next(), check.next()) {
        (Some(Component::Normal(_)), None) | (Some(Component::Normal(_)), Some(_)) => Ok(relative),
        _ => Err(ArchiveError::Invalid("source contains an unsafe path")),
    }
}

fn validate_entry_type(entry: &ZipFile<'_, Cursor<&[u8]>>) -> Result<(), ArchiveError> {
    if entry.encrypted() || entry.is_symlink() {
        return Err(ArchiveError::Invalid(
            "source contains an unsupported entry type",
        ));
    }
    if !matches!(
        entry.compression(),
        CompressionMethod::Stored | CompressionMethod::Deflated
    ) {
        return Err(ArchiveError::Invalid(
            "source contains an unsupported compression method",
        ));
    }
    if let Some(mode) = entry.unix_mode() {
        let file_type = mode & 0o170000;
        // Some writers use 0 for "unspecified". Anything else must be an
        // ordinary file or directory; symlinks, devices, and sockets fail.
        if file_type != 0 && file_type != 0o100000 && file_type != 0o040000 {
            return Err(ArchiveError::Invalid(
                "source contains an ambiguous entry type",
            ));
        }
    }
    Ok(())
}

fn ensure_regular_tree(root: &Path) -> Result<(), ArchiveError> {
    fn walk(path: &Path, depth: usize) -> Result<(), ArchiveError> {
        if depth > MAX_PATH_COMPONENTS {
            return Err(ArchiveError::Invalid("source directory is too deep"));
        }
        let metadata = fs::symlink_metadata(path).map_err(|error| {
            ArchiveError::Internal(format!("could not inspect extracted tree: {error}"))
        })?;
        if metadata.file_type().is_symlink() {
            return Err(ArchiveError::Invalid("source contains a symbolic link"));
        }
        if metadata.is_dir() {
            for entry in fs::read_dir(path).map_err(|error| {
                ArchiveError::Internal(format!("could not read extracted tree: {error}"))
            })? {
                let entry = entry.map_err(|error| {
                    ArchiveError::Internal(format!("could not read extracted entry: {error}"))
                })?;
                walk(&entry.path(), depth + 1)?;
            }
        } else if !metadata.is_file() {
            return Err(ArchiveError::Invalid(
                "source contains an unsupported file type",
            ));
        }
        Ok(())
    }
    walk(root, 0)
}

fn read_manifest(path: &Path, limits: &ArchiveLimits) -> Result<HighliteManifest, ArchiveError> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| ArchiveError::Invalid("source has no manifest.json at its root"))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(ArchiveError::Invalid(
            "source has no regular manifest.json at its root",
        ));
    }
    if metadata.len() > limits.max_manifest_bytes {
        return Err(ArchiveError::Invalid("manifest.json is too large"));
    }
    let mut file = File::open(path)
        .map_err(|error| ArchiveError::Internal(format!("could not open manifest: {error}")))?;
    let mut bytes = Vec::new();
    (&mut file)
        .take(limits.max_manifest_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|error| ArchiveError::Internal(format!("could not read manifest: {error}")))?;
    if bytes.len() as u64 > limits.max_manifest_bytes {
        return Err(ArchiveError::Invalid("manifest.json is too large"));
    }
    serde_json::from_slice(&bytes).map_err(|_| ArchiveError::Invalid("manifest.json is invalid"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::ZipWriter;
    use zip::write::SimpleFileOptions;

    fn zip_entries(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn minimal_manifest() -> serde_json::Value {
        serde_json::json!({
            "schemaVersion": "0.1.0",
            "sessionId": "session-1",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "page": { "initialUrl": "https://example.com", "title": "Example" },
            "durationMs": 1000,
            "timeline": [],
            "targets": [],
            "annotations": [],
            "transcript": [],
            "keyframes": [],
            "artifacts": {},
            "captureWarnings": []
        })
    }

    fn work_root() -> TempDir {
        let root = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        root
    }

    #[test]
    fn extracts_a_minimal_capture() {
        let manifest = minimal_manifest().to_string();
        let bytes = zip_entries(&[("manifest.json", manifest.as_bytes())]);
        let root = work_root();
        let extracted = extract_capture(&bytes, root.path(), &ArchiveLimits::default()).unwrap();
        assert!(extracted.capture_dir.join("manifest.json").is_file());
    }

    #[test]
    fn rejects_traversal_absolute_and_duplicate_names() {
        for entries in [
            vec![("../evil", b"x".as_slice())],
            vec![("/etc/passwd", b"x".as_slice())],
            vec![("dir\\evil", b"x".as_slice())],
            vec![("a/./b", b"x".as_slice())],
            vec![("A", b"x".as_slice()), ("a", b"y".as_slice())],
        ] {
            let bytes = zip_entries(&entries);
            let root = work_root();
            let error =
                extract_capture(&bytes, root.path(), &ArchiveLimits::default()).unwrap_err();
            assert!(error.is_invalid(), "{error}");
        }
    }

    #[test]
    fn rejects_symlink_entries() {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().unix_permissions(0o120777);
        writer.start_file("link", options).unwrap();
        writer.write_all(b"target").unwrap();
        let bytes = writer.finish().unwrap().into_inner();
        let root = work_root();
        let error = extract_capture(&bytes, root.path(), &ArchiveLimits::default()).unwrap_err();
        assert!(error.is_invalid(), "{error}");
    }

    #[test]
    fn enforces_compressed_and_decompressed_bounds() {
        let payload = vec![b'a'; 1024];
        let bytes = zip_entries(&[("manifest.json", &payload)]);
        let root = work_root();
        let limits = ArchiveLimits {
            max_compressed_bytes: 8,
            ..ArchiveLimits::default()
        };
        assert!(extract_capture(&bytes, root.path(), &limits).is_err());

        let limits = ArchiveLimits {
            max_uncompressed_bytes: 100,
            ..ArchiveLimits::default()
        };
        assert!(extract_capture(&bytes, root.path(), &limits).is_err());
    }

    #[test]
    fn requires_a_manifest_and_known_schema() {
        let root = work_root();
        let bytes = zip_entries(&[("frames/0001.png", b"png")]);
        assert!(extract_capture(&bytes, root.path(), &ArchiveLimits::default()).is_err());

        let mut manifest = minimal_manifest();
        manifest["schemaVersion"] = serde_json::json!("9.0.0");
        let bytes = zip_entries(&[("manifest.json", manifest.to_string().as_bytes())]);
        assert!(extract_capture(&bytes, root.path(), &ArchiveLimits::default()).is_err());
    }

    #[test]
    fn verifies_manifest_media_inside_the_capture() {
        let mut manifest = minimal_manifest();
        manifest["artifacts"]["audio"] = serde_json::json!("audio.webm");
        let bytes = zip_entries(&[("manifest.json", manifest.to_string().as_bytes())]);
        let root = work_root();
        assert!(extract_capture(&bytes, root.path(), &ArchiveLimits::default()).is_err());

        let bytes = zip_entries(&[
            ("manifest.json", manifest.to_string().as_bytes()),
            ("audio.webm", b"audio"),
        ]);
        assert!(extract_capture(&bytes, root.path(), &ArchiveLimits::default()).is_ok());
    }
}
