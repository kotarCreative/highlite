//! Shared compile pipeline.
//!
//! Both the queued processor and the ephemeral render endpoint extract the same
//! bounded source, transcribe any recorded narration with local ASR, and compile
//! with the canonical `highlite-compiler`. Only the storage/publication step
//! differs: the queue processor publishes a durable artifact directory, while the
//! ephemeral endpoint renders a temporary bundle and discards it.

use std::cell::Cell;
use std::path::{Path, PathBuf};

use highlite_compiler::{
    CompileInput, CompiledBundle, TranscribeError, Transcriber, TranscriptSegment,
    TranscriptionRequest, compile_capture, prepare_narration,
};
use tempfile::TempDir;

use crate::archive::{ArchiveError, ArchiveLimits, extract_capture};
use crate::asr::{AsrError, transcribe_audio};
use crate::config::AsrConfig;
use crate::convex::RetryClass;

/// The canonical compiler clamps selected keyframes to 24.
pub(crate) const MAX_SELECTED_FRAMES: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SourceError {
    Invalid(&'static str),
    Transient {
        class: RetryClass,
        reason: &'static str,
    },
}

impl From<ArchiveError> for SourceError {
    fn from(error: ArchiveError) -> Self {
        match error {
            ArchiveError::Invalid(_) => Self::Invalid("invalid source archive"),
            ArchiveError::Internal(_) => Self::Transient {
                class: RetryClass::Source,
                reason: "source extraction failed",
            },
        }
    }
}

/// Adapts the bounded compiler-CLI subprocess to the compiler's transcriber
/// interface so the pipeline shares narration preparation with the CLI. The
/// adapter records whether the ASR failure is retryable, because the compiler's
/// `TranscribeError` intentionally hides that provider detail.
struct PipelineTranscriber<'a> {
    config: &'a AsrConfig,
    work_directory: &'a Path,
    failure: Cell<Option<AsrFailure>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AsrFailure {
    Transient,
    Invalid,
}

impl AsrFailure {
    fn classify(error: &AsrError) -> Self {
        match error {
            // Environment and resource failures can recover on a later poll.
            AsrError::Spawn | AsrError::Timeout | AsrError::Failed => Self::Transient,
            // A completed command with malformed or oversized output is a
            // terminal input failure; retrying the same audio cannot help.
            AsrError::OutputTooLarge | AsrError::InvalidOutput => Self::Invalid,
        }
    }
}

impl Transcriber for PipelineTranscriber<'_> {
    fn transcribe(
        &self,
        request: &TranscriptionRequest<'_>,
    ) -> Result<Vec<TranscriptSegment>, TranscribeError> {
        transcribe_audio(self.config, request.audio_path, self.work_directory).map_err(|error| {
            self.failure.set(Some(AsrFailure::classify(&error)));
            TranscribeError::new(error.to_string())
        })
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
        let transcriber = PipelineTranscriber {
            config,
            work_directory: &capture_dir,
            failure: Cell::new(None),
        };
        // Empty ASR output means silence, not a reason to invent narration.
        match prepare_narration(job, &audio_path, &transcriber, None) {
            Ok(segments) => manifest.transcript = segments,
            Err(_) => {
                return Err(match transcriber.failure.get() {
                    Some(AsrFailure::Invalid) => {
                        SourceError::Invalid("local transcription output was invalid")
                    }
                    Some(AsrFailure::Transient) | None => SourceError::Transient {
                        class: RetryClass::Asr,
                        reason: "local transcription failed",
                    },
                });
            }
        }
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
