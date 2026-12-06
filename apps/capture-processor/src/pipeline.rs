//! Shared compile pipeline.
//!
//! Both the queued processor and the ephemeral render endpoint extract the same
//! bounded source, transcribe any recorded narration with local ASR, and compile
//! with the canonical `highlite-compiler`. Only the storage/publication step
//! differs: the queue processor publishes a durable artifact directory, while the
//! ephemeral endpoint renders a temporary bundle and discards it.

use std::path::{Path, PathBuf};

use highlite_compiler::{
    CompileInput, CompiledBundle, TranscribeError, Transcriber, TranscriptSegment,
    TranscriptionRequest, compile_capture, prepare_narration,
};
use tempfile::TempDir;

use crate::archive::{ArchiveError, ArchiveLimits, extract_capture};
use crate::asr::transcribe_audio;
use crate::config::AsrConfig;

/// The canonical compiler clamps selected keyframes to 24.
pub(crate) const MAX_SELECTED_FRAMES: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SourceError {
    Invalid(&'static str),
    Transient(&'static str),
}

impl From<ArchiveError> for SourceError {
    fn from(error: ArchiveError) -> Self {
        match error {
            ArchiveError::Invalid(_) => Self::Invalid("invalid source archive"),
            ArchiveError::Internal(_) => Self::Transient("source extraction failed"),
        }
    }
}

/// Adapts the bounded compiler-CLI subprocess to the compiler's transcriber
/// interface so the pipeline shares narration preparation with the CLI.
struct PipelineTranscriber<'a> {
    config: &'a AsrConfig,
    work_directory: &'a Path,
}

impl Transcriber for PipelineTranscriber<'_> {
    fn transcribe(
        &self,
        request: &TranscriptionRequest<'_>,
    ) -> Result<Vec<TranscriptSegment>, TranscribeError> {
        transcribe_audio(self.config, request.audio_path, self.work_directory)
            .map_err(|error| TranscribeError::new(error.to_string()))
    }
}

pub(crate) struct CompiledSource {
    pub(crate) capture_dir: PathBuf,
    pub(crate) compiled: CompiledBundle,
    /// Keeps the extracted capture tree alive for as long as `capture_dir` is used.
    _work: TempDir,
}

pub(crate) fn compile_source(
    config: &AsrConfig,
    limits: &ArchiveLimits,
    work_parent: &Path,
    source: &[u8],
) -> Result<CompiledSource, SourceError> {
    let extracted = extract_capture(source, work_parent, limits)?;
    let (work, capture_dir, mut manifest) = extracted.into_parts();

    if let Some(job) = manifest.narration_job() {
        let audio_path = job
            .audio_path(&capture_dir)
            .map_err(|_| SourceError::Invalid("manifest audio is unavailable"))?;
        // Empty ASR output means silence, not a reason to invent narration.
        manifest.transcript = prepare_narration(
            job,
            &audio_path,
            &PipelineTranscriber {
                config,
                work_directory: &capture_dir,
            },
            None,
        )
        .map_err(|_| SourceError::Transient("local transcription failed"))?;
    }

    let compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });

    Ok(CompiledSource {
        capture_dir,
        compiled,
        _work: work,
    })
}
