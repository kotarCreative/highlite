//! Durable, atomic artifact storage.
//!
//! A published recording directory contains selected frame PNGs,
//! `processor.json`, and bounded sanitized `context.json`. The directory is
//! assembled under a hidden temporary name, hardened, synced, then renamed into
//! place. Readers only see complete directories, and an expired directory is
//! never served.

use std::collections::HashSet;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use highlite_compiler::{BundleOptions, CompiledBundle, keyframe_caption, write_bundle};
use serde::{Deserialize, Serialize};

use crate::ids::is_capture_session_id;
use crate::session_context::{SessionContext, build_session_context};

pub const RECORDING_FILE: &str = "processor.json";
pub const CONTEXT_FILE: &str = "context.json";
const MAX_RECORDING_BYTES: u64 = 2 * 1024 * 1024;
const MAX_CONTEXT_BYTES: u64 = 2 * 1024 * 1024;
/// The canonical compiler clamps selected keyframes to 24 and the portal
/// rejects any processor artifact with more. Publishing or reusing more would
/// make the whole recording unreadable, so the producer enforces the same cap.
const MAX_ARTIFACT_FRAMES: usize = 24;
const MAX_FRAME_BYTES: u64 = 64 * 1024 * 1024;
const TEMP_MAX_AGE_MS: u64 = 24 * 60 * 60 * 1000;
const ORPHAN_MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug)]
pub enum ArtifactError {
    Invalid(&'static str),
    Internal(String),
}

impl ArtifactError {
    pub fn is_invalid(&self) -> bool {
        matches!(self, Self::Invalid(_))
    }
}

impl fmt::Display for ArtifactError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(reason) => write!(formatter, "artifact rejected: {reason}"),
            Self::Internal(_) => formatter.write_str("artifact storage failed"),
        }
    }
}

impl std::error::Error for ArtifactError {}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredFrame {
    pub index: usize,
    pub timestamp_ms: u64,
    pub caption: String,
    pub transcript: String,
    /// Relative to the recording directory, always under `frames/`.
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecordingFile {
    pub session_id: String,
    /// The source's original seven-day deadline, in epoch milliseconds.
    pub expires_at: u64,
    pub transcript_available: bool,
    pub frames: Vec<StoredFrame>,
}

impl RecordingFile {
    /// Validate the shared producer/consumer contract before writing or
    /// reusing a published directory. A recording that fails here would be
    /// rejected as a whole by the portal reader, so it must never be published
    /// and an existing malformed directory must not count as reusable.
    fn validate(&self, expected_session_id: &str) -> Result<(), &'static str> {
        if self.session_id != expected_session_id {
            return Err("artifact session does not match");
        }
        if self.expires_at == 0 {
            return Err("artifact expiry is invalid");
        }
        if self.frames.len() > MAX_ARTIFACT_FRAMES {
            return Err("artifact exceeds the selected-frame cap");
        }
        let mut indices = HashSet::new();
        let mut paths = HashSet::new();
        for frame in &self.frames {
            if !is_artifact_frame_index(frame.index) {
                return Err("artifact frame index is out of range");
            }
            if !indices.insert(frame.index) {
                return Err("artifact frame index is duplicated");
            }
            if !safe_relative_frame(&frame.path) {
                return Err("artifact frame path is unsafe");
            }
            if !paths.insert(frame.path.as_str()) {
                return Err("artifact frame path is duplicated");
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicFrame {
    pub index: usize,
    pub timestamp_ms: u64,
    pub caption: String,
    pub transcript: String,
}

/// Exact public detail DTO. Internal paths and expiry are never serialized.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicRecording {
    pub frames: Vec<PublicFrame>,
    pub transcript_available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PublishOutcome {
    Published,
    Existing,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReapStats {
    pub removed_expired: usize,
    pub removed_temp: usize,
    pub removed_orphan: usize,
}

#[derive(Clone)]
pub struct ArtifactStore {
    root: Arc<PathBuf>,
}

impl ArtifactStore {
    pub fn open(root: PathBuf) -> Result<Self, ArtifactError> {
        fs::create_dir_all(&root).map_err(|error| {
            ArtifactError::Internal(format!("could not create artifact directory: {error}"))
        })?;
        let metadata = fs::symlink_metadata(&root).map_err(|error| {
            ArtifactError::Internal(format!("could not inspect artifact directory: {error}"))
        })?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(ArtifactError::Internal(
                "artifact directory must be a regular directory".to_owned(),
            ));
        }
        let root = root.canonicalize().map_err(|error| {
            ArtifactError::Internal(format!("could not resolve artifact directory: {error}"))
        })?;
        Ok(Self {
            root: Arc::new(root),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// True only for a complete, unexpired recording.
    pub fn has_valid(&self, session_id: &str, now_ms: u64) -> bool {
        match self.load(session_id) {
            Some(recording) => {
                recording.expires_at > now_ms && self.frames_exist(&recording).is_ok()
            }
            None => false,
        }
    }

    /// Compile output is written under a hidden temporary directory, reduced to
    /// `frames/` plus `processor.json`, hardened, and renamed into place.
    pub fn publish_bundle(
        &self,
        session_id: &str,
        expires_at: u64,
        capture_dir: &Path,
        compiled: &mut CompiledBundle,
    ) -> Result<PublishOutcome, ArtifactError> {
        if !is_capture_session_id(session_id) {
            return Err(ArtifactError::Invalid("invalid session identifier"));
        }
        if expires_at == 0 {
            return Err(ArtifactError::Invalid("invalid artifact expiry"));
        }
        validate_compiled(compiled)?;

        let destination = self.root.join(session_id);
        if self.has_valid(session_id, now_ms()) {
            return Ok(PublishOutcome::Existing);
        }

        let temp = tempfile::Builder::new()
            .prefix(".publish-")
            .tempdir_in(self.root.as_ref())
            .map_err(|error| {
                ArtifactError::Internal(format!("could not create publish directory: {error}"))
            })?;
        let written = write_bundle(
            compiled,
            capture_dir,
            temp.path(),
            &BundleOptions {
                annotations: true,
                contact_sheet: false,
                contact_sheet_width: 1600,
            },
        )
        .map_err(|error| ArtifactError::Internal(format!("could not write bundle: {error}")))?;

        if compiled.keyframes.len() != written.keyframe_paths.len() {
            return Err(ArtifactError::Internal(
                "compiled frame paths are inconsistent".to_owned(),
            ));
        }
        let mut frames = Vec::with_capacity(compiled.keyframes.len());
        for (position, keyframe) in compiled.keyframes.iter().enumerate() {
            frames.push(StoredFrame {
                index: keyframe.index,
                timestamp_ms: keyframe.at_ms,
                caption: keyframe_caption(keyframe),
                transcript: keyframe.said.clone().unwrap_or_default(),
                path: written.keyframe_paths[position].clone(),
            });
        }
        let public_frames = frames
            .iter()
            .map(|frame| PublicFrame {
                index: frame.index,
                timestamp_ms: frame.timestamp_ms,
                caption: frame.caption.clone(),
                transcript: frame.transcript.clone(),
            })
            .collect();
        let context = build_session_context(compiled, public_frames);
        let recording = RecordingFile {
            session_id: session_id.to_owned(),
            expires_at,
            transcript_available: !compiled.manifest.transcript.is_empty(),
            frames,
        };
        recording
            .validate(session_id)
            .map_err(ArtifactError::Invalid)?;

        remove_non_frame_outputs(temp.path())?;
        write_recording(temp.path(), &recording)?;
        write_context(temp.path(), &context)?;
        harden_tree(temp.path())?;

        let temp_path = temp.keep();
        // The directory may have appeared while this job was compiling.
        if destination.exists() {
            if self.has_valid(session_id, now_ms()) {
                let _ = fs::remove_dir_all(&temp_path);
                return Ok(PublishOutcome::Existing);
            }
            fs::remove_dir_all(&destination).map_err(|error| {
                ArtifactError::Internal(format!("could not replace expired artifacts: {error}"))
            })?;
        }
        fs::rename(&temp_path, &destination).map_err(|error| {
            let _ = fs::remove_dir_all(&temp_path);
            ArtifactError::Internal(format!("could not publish artifacts: {error}"))
        })?;
        fsync_directory(self.root.as_ref())?;
        Ok(PublishOutcome::Published)
    }

    pub fn load_public(&self, session_id: &str, now_ms: u64) -> Option<PublicRecording> {
        let recording = self.load(session_id)?;
        if recording.expires_at <= now_ms {
            let _ = self.remove(session_id);
            return None;
        }
        if self.frames_exist(&recording).is_err() {
            return None;
        }
        Some(PublicRecording {
            frames: recording
                .frames
                .into_iter()
                .map(|frame| PublicFrame {
                    index: frame.index,
                    timestamp_ms: frame.timestamp_ms,
                    caption: frame.caption,
                    transcript: frame.transcript,
                })
                .collect(),
            transcript_available: recording.transcript_available,
        })
    }

    pub fn load_public_context(&self, session_id: &str, now_ms: u64) -> Option<SessionContext> {
        let recording = self.load(session_id)?;
        if recording.expires_at <= now_ms {
            let _ = self.remove(session_id);
            return None;
        }
        if self.frames_exist(&recording).is_err() {
            return None;
        }
        let directory = self.root.join(session_id);
        let path = directory.join(CONTEXT_FILE);
        let metadata = fs::symlink_metadata(&path).ok()?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return None;
        }
        if metadata.len() > MAX_CONTEXT_BYTES {
            return None;
        }
        let bytes = fs::read(path).ok()?;
        if bytes.len() as u64 > MAX_CONTEXT_BYTES {
            return None;
        }
        let context: SessionContext = serde_json::from_slice(&bytes).ok()?;
        (context.schema_version == crate::session_context::SESSION_CONTEXT_SCHEMA_VERSION)
            .then_some(context)
    }

    pub fn read_frame(&self, session_id: &str, index: usize, now_ms: u64) -> Option<Vec<u8>> {
        let recording = self.load(session_id)?;
        if recording.expires_at <= now_ms {
            let _ = self.remove(session_id);
            return None;
        }
        let frame = recording.frames.iter().find(|frame| frame.index == index)?;
        let path = self.frame_path(session_id, &frame.path)?;
        let metadata = fs::metadata(&path).ok()?;
        if !metadata.is_file() || metadata.len() > MAX_FRAME_BYTES {
            return None;
        }
        fs::read(path).ok()
    }

    pub fn remove(&self, session_id: &str) -> io::Result<()> {
        if !is_capture_session_id(session_id) {
            return Ok(());
        }
        let path = self.root.join(session_id);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
                fs::remove_dir_all(path)
            }
            _ => Ok(()),
        }
    }

    pub fn reap(&self, now_ms: u64) -> ReapStats {
        let mut stats = ReapStats::default();
        let Ok(entries) = fs::read_dir(self.root.as_ref()) else {
            return stats;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                continue;
            }
            let age = now_ms.saturating_sub(modified_ms(&metadata));
            if name.starts_with('.') {
                if age > TEMP_MAX_AGE_MS && fs::remove_dir_all(entry.path()).is_ok() {
                    stats.removed_temp += 1;
                }
                continue;
            }
            if !is_capture_session_id(name) {
                continue;
            }
            match self.load(name) {
                Some(recording) if recording.expires_at > now_ms => {}
                Some(_) => {
                    if fs::remove_dir_all(entry.path()).is_ok() {
                        stats.removed_expired += 1;
                    }
                }
                None => {
                    if age > ORPHAN_MAX_AGE_MS && fs::remove_dir_all(entry.path()).is_ok() {
                        stats.removed_orphan += 1;
                    }
                }
            }
        }
        stats
    }

    fn load(&self, session_id: &str) -> Option<RecordingFile> {
        if !is_capture_session_id(session_id) {
            return None;
        }
        let directory = self.root.join(session_id);
        let metadata = fs::symlink_metadata(&directory).ok()?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return None;
        }
        let path = directory.join(RECORDING_FILE);
        let metadata = fs::symlink_metadata(&path).ok()?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return None;
        }
        if metadata.len() > MAX_RECORDING_BYTES {
            return None;
        }
        let bytes = fs::read(path).ok()?;
        if bytes.len() as u64 > MAX_RECORDING_BYTES {
            return None;
        }
        let recording: RecordingFile = serde_json::from_slice(&bytes).ok()?;
        recording.validate(session_id).ok()?;
        Some(recording)
    }

    fn frames_exist(&self, recording: &RecordingFile) -> Result<(), ()> {
        for frame in &recording.frames {
            let path = self
                .frame_path(&recording.session_id, &frame.path)
                .ok_or(())?;
            let metadata = fs::metadata(path).map_err(|_| ())?;
            if !metadata.is_file() || metadata.len() > MAX_FRAME_BYTES {
                return Err(());
            }
        }
        Ok(())
    }

    fn frame_path(&self, session_id: &str, relative: &str) -> Option<PathBuf> {
        if !is_capture_session_id(session_id) || !safe_relative_frame(relative) {
            return None;
        }
        let directory = self.root.join(session_id);
        let canonical_directory = directory.canonicalize().ok()?;
        let canonical = directory.join(relative).canonicalize().ok()?;
        canonical
            .starts_with(&canonical_directory)
            .then_some(canonical)
    }
}

/// Check the compiler output before any bundle files are written, so a
/// contract violation never produces a partially published directory.
fn validate_compiled(compiled: &CompiledBundle) -> Result<(), ArtifactError> {
    if compiled.keyframes.len() > MAX_ARTIFACT_FRAMES {
        return Err(ArtifactError::Invalid(
            "compiled output exceeds the selected-frame cap",
        ));
    }
    let mut indices = HashSet::new();
    for keyframe in &compiled.keyframes {
        if !is_artifact_frame_index(keyframe.index) || !indices.insert(keyframe.index) {
            return Err(ArtifactError::Invalid(
                "compiled output has an invalid frame index",
            ));
        }
    }
    Ok(())
}

fn is_artifact_frame_index(index: usize) -> bool {
    (1..=MAX_ARTIFACT_FRAMES).contains(&index)
}

fn safe_relative_frame(path: &str) -> bool {
    if path.is_empty() || path.len() > 512 || !path.is_ascii() || path.contains('\\') {
        return false;
    }
    let mut components = Path::new(path).components();
    let Some(Component::Normal(first)) = components.next() else {
        return false;
    };
    if first != "frames" {
        return false;
    }
    let mut rest = 0usize;
    for component in components {
        if !matches!(component, Component::Normal(_)) {
            return false;
        }
        rest += 1;
    }
    rest > 0
}

fn remove_non_frame_outputs(directory: &Path) -> Result<(), ArtifactError> {
    for entry in fs::read_dir(directory).map_err(|error| {
        ArtifactError::Internal(format!("could not inspect bundle output: {error}"))
    })? {
        let entry = entry.map_err(|error| {
            ArtifactError::Internal(format!("could not inspect bundle output: {error}"))
        })?;
        if entry.file_name() == "frames" {
            continue;
        }
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|error| {
            ArtifactError::Internal(format!("could not inspect bundle output: {error}"))
        })?;
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            fs::remove_dir_all(&path).map_err(|error| {
                ArtifactError::Internal(format!("could not trim bundle output: {error}"))
            })?;
        } else {
            fs::remove_file(&path).map_err(|error| {
                ArtifactError::Internal(format!("could not trim bundle output: {error}"))
            })?;
        }
    }
    Ok(())
}

fn write_recording(directory: &Path, recording: &RecordingFile) -> Result<(), ArtifactError> {
    let bytes = serde_json::to_vec_pretty(recording).map_err(|error| {
        ArtifactError::Internal(format!("could not serialize artifact: {error}"))
    })?;
    let path = directory.join(RECORDING_FILE);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| {
            ArtifactError::Internal(format!("could not create artifact metadata: {error}"))
        })?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|error| {
            ArtifactError::Internal(format!("could not write artifact metadata: {error}"))
        })
}

fn write_context(directory: &Path, context: &SessionContext) -> Result<(), ArtifactError> {
    let bytes = serde_json::to_vec(context).map_err(|error| {
        ArtifactError::Internal(format!("could not serialize session context: {error}"))
    })?;
    if bytes.len() as u64 > MAX_CONTEXT_BYTES {
        return Err(ArtifactError::Invalid(
            "session context exceeds the artifact cap",
        ));
    }
    let path = directory.join(CONTEXT_FILE);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| {
            ArtifactError::Internal(format!("could not create session context: {error}"))
        })?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|error| {
            ArtifactError::Internal(format!("could not write session context: {error}"))
        })
}

fn harden_tree(root: &Path) -> Result<(), ArtifactError> {
    fn walk(path: &Path, depth: usize) -> Result<(), ArtifactError> {
        if depth > 16 {
            return Err(ArtifactError::Internal(
                "artifact directory is too deep".to_owned(),
            ));
        }
        let metadata = fs::symlink_metadata(path).map_err(|error| {
            ArtifactError::Internal(format!("could not inspect artifact tree: {error}"))
        })?;
        if metadata.file_type().is_symlink() {
            return Err(ArtifactError::Internal(
                "artifact tree contains a symbolic link".to_owned(),
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if metadata.is_dir() { 0o700 } else { 0o600 };
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|error| {
                ArtifactError::Internal(format!("could not set artifact permissions: {error}"))
            })?;
        }
        if metadata.is_dir() {
            for entry in fs::read_dir(path).map_err(|error| {
                ArtifactError::Internal(format!("could not read artifact tree: {error}"))
            })? {
                let entry = entry.map_err(|error| {
                    ArtifactError::Internal(format!("could not read artifact entry: {error}"))
                })?;
                walk(&entry.path(), depth + 1)?;
            }
            fsync_directory(path)?;
        } else if metadata.is_file() {
            File::open(path)
                .and_then(|file| file.sync_all())
                .map_err(|error| {
                    ArtifactError::Internal(format!("could not sync artifact file: {error}"))
                })?;
        } else {
            return Err(ArtifactError::Internal(
                "artifact tree contains an unsupported file type".to_owned(),
            ));
        }
        Ok(())
    }
    walk(root, 0)
}

fn fsync_directory(path: &Path) -> Result<(), ArtifactError> {
    #[cfg(unix)]
    {
        File::open(path)
            .and_then(|file| file.sync_all())
            .map_err(|error| {
                ArtifactError::Internal(format!("could not sync artifact directory: {error}"))
            })?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

fn modified_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, ArtifactStore) {
        let root = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        let store = ArtifactStore::open(root.path().to_path_buf()).unwrap();
        (root, store)
    }

    fn write_artifact(store: &ArtifactStore, session: &str, expires_at: u64) {
        let directory = store.root().join(session);
        fs::create_dir_all(directory.join("frames")).unwrap();
        fs::write(directory.join("frames/frame-01.png"), b"\x89PNG").unwrap();
        let recording = RecordingFile {
            session_id: session.to_owned(),
            expires_at,
            transcript_available: false,
            frames: vec![StoredFrame {
                index: 1,
                timestamp_ms: 10,
                caption: "interaction".to_owned(),
                transcript: String::new(),
                path: "frames/frame-01.png".to_owned(),
            }],
        };
        write_recording(&directory, &recording).unwrap();
    }

    const SESSION: &str = "cap_0123456789abcdefghijABCD";

    /// Versioned shared producer/consumer artifact contract. Producer cases are
    /// validated here; consumer-only cases are exercised by the portal parser.
    const ARTIFACT_SUITE: &str = include_str!("../../../fixtures/contracts/v1/artifact-read.json");

    #[derive(serde::Deserialize)]
    struct ArtifactSuite {
        contract: String,
        version: u32,
        valid: Vec<ArtifactValidCase>,
        invalid: Vec<ArtifactInvalidCase>,
    }

    #[derive(serde::Deserialize)]
    struct ArtifactValidCase {
        name: String,
        recording: RecordingFile,
        public: serde_json::Value,
    }

    #[derive(serde::Deserialize)]
    struct ArtifactInvalidCase {
        name: String,
        boundary: String,
        recording: Option<RecordingFile>,
        #[serde(rename = "expectedSessionId")]
        expected_session_id: Option<String>,
    }

    fn materialize(store: &ArtifactStore, recording: &RecordingFile) {
        let directory = store.root().join(&recording.session_id);
        fs::create_dir_all(directory.join("frames")).unwrap();
        for frame in &recording.frames {
            fs::write(directory.join(&frame.path), b"\x89PNG").unwrap();
        }
        write_recording(&directory, recording).unwrap();
    }

    fn public_from(recording: &RecordingFile) -> PublicRecording {
        PublicRecording {
            frames: recording
                .frames
                .iter()
                .map(|frame| PublicFrame {
                    index: frame.index,
                    timestamp_ms: frame.timestamp_ms,
                    caption: frame.caption.clone(),
                    transcript: frame.transcript.clone(),
                })
                .collect(),
            transcript_available: recording.transcript_available,
        }
    }

    #[test]
    fn shared_artifact_fixture_matches_the_producer_contract() {
        let suite: ArtifactSuite = serde_json::from_str(ARTIFACT_SUITE).unwrap();
        assert_eq!(suite.contract, "artifact-read");
        assert_eq!(suite.version, 1);

        for case in suite.valid {
            let recording = case.recording;
            recording
                .validate(&recording.session_id)
                .unwrap_or_else(|error| panic!("{}: {error}", case.name));
            assert_eq!(
                serde_json::to_value(public_from(&recording)).unwrap(),
                case.public,
                "{}",
                case.name
            );

            let (_root, store) = store();
            materialize(&store, &recording);
            assert!(
                store.has_valid(&recording.session_id, now_ms()),
                "{}",
                case.name
            );
            let public = store
                .load_public(&recording.session_id, now_ms())
                .unwrap_or_else(|| panic!("{} must load", case.name));
            assert_eq!(
                serde_json::to_value(public).unwrap(),
                case.public,
                "{}",
                case.name
            );
        }

        for case in suite.invalid {
            if case.boundary == "consumer" {
                continue;
            }
            let recording = case
                .recording
                .unwrap_or_else(|| panic!("{} has no recording", case.name));
            let expected = case
                .expected_session_id
                .as_deref()
                .unwrap_or(&recording.session_id);
            assert!(
                recording.validate(expected).is_err(),
                "{} must be rejected by the producer",
                case.name
            );
        }
    }

    #[test]
    fn serves_only_unexpired_complete_artifacts() {
        let (_root, store) = store();
        write_artifact(&store, SESSION, now_ms() + 60_000);
        let recording = store.load_public(SESSION, now_ms()).unwrap();
        assert_eq!(recording.frames.len(), 1);
        assert_eq!(recording.frames[0].index, 1);
        assert_eq!(
            store.read_frame(SESSION, 1, now_ms()).as_deref(),
            Some(b"\x89PNG".as_slice())
        );
        assert!(store.read_frame(SESSION, 2, now_ms()).is_none());

        let after_expiry = now_ms() + 120_000;
        assert!(store.load_public(SESSION, after_expiry).is_none());
        assert!(!store.root().join(SESSION).exists());
    }

    #[test]
    fn rejects_paths_outside_frames() {
        let (_root, store) = store();
        let directory = store.root().join(SESSION);
        fs::create_dir_all(directory.join("frames")).unwrap();
        let recording = RecordingFile {
            session_id: SESSION.to_owned(),
            expires_at: now_ms() + 60_000,
            transcript_available: false,
            frames: vec![StoredFrame {
                index: 1,
                timestamp_ms: 0,
                caption: String::new(),
                transcript: String::new(),
                path: "../escape.png".to_owned(),
            }],
        };
        write_recording(&directory, &recording).unwrap();
        assert!(store.load_public(SESSION, now_ms()).is_none());
    }

    #[test]
    fn reaps_expired_and_old_temporary_directories() {
        let (_root, store) = store();
        write_artifact(&store, SESSION, now_ms() - 1);
        let temp = store.root().join(".publish-old");
        fs::create_dir(&temp).unwrap();
        let stats = store.reap(now_ms());
        assert_eq!(stats.removed_expired, 1);
        assert_eq!(stats.removed_temp, 0);
    }

    #[test]
    fn public_dto_has_only_the_documented_fields() {
        let public = PublicRecording {
            frames: vec![PublicFrame {
                index: 1,
                timestamp_ms: 10,
                caption: "interaction".to_owned(),
                transcript: String::new(),
            }],
            transcript_available: false,
        };
        let value = serde_json::to_value(public).unwrap();
        assert_eq!(value["frames"][0]["index"], 1);
        assert_eq!(value["frames"][0]["timestampMs"], 10);
        assert_eq!(value["frames"][0]["caption"], "interaction");
        assert_eq!(value["frames"][0]["transcript"], "");
        assert_eq!(value["transcriptAvailable"], false);
        assert!(value.get("expiresAt").is_none());
    }
}
