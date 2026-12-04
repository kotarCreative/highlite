//! Narration preparation shared by every caller that compiles a capture.
//!
//! Transcription itself needs I/O, so it lives outside [`crate::compile_capture`].
//! This module owns the part every caller must agree on: when narration is still
//! needed, which audio offset applies, and how ASR timings move onto the session
//! clock. It deliberately returns empty narration unchanged: the CLI treats
//! silence as a failure, while the hosted processor keeps the capture without
//! narration. Compile stays pure and each caller keeps its own failure policy.

use std::error::Error;
use std::fmt;
use std::path::{Path, PathBuf};

use crate::bundle::resolve_capture_path;
use crate::model::{HighliteManifest, TranscriptSegment};
use crate::transcribe::{TranscribeError, Transcriber, TranscriptionRequest, shift_transcript};

/// Narration audio that cannot be read from the capture directory.
///
/// The caller owns the message and retry policy; this error only records that
/// resolution or the file requirement failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NarrationAudioError;

impl fmt::Display for NarrationAudioError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("manifest audio is unavailable")
    }
}

impl Error for NarrationAudioError {}

/// Narration a manifest still needs from ASR.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NarrationJob<'a> {
    /// Manifest-relative audio path.
    pub audio: &'a str,
    /// Where the audio file starts on the session clock.
    pub offset_ms: u64,
    /// Capture duration used to clip shifted narration.
    pub duration_ms: u64,
}

impl HighliteManifest {
    /// Narration still to transcribe, or `None` when the manifest already has a
    /// transcript or recorded no audio.
    pub fn narration_job(&self) -> Option<NarrationJob<'_>> {
        if !self.transcript.is_empty() {
            return None;
        }
        let audio = self.artifacts.audio.as_deref()?;
        Some(NarrationJob {
            audio,
            offset_ms: self.audio_offset_ms.unwrap_or(0),
            duration_ms: self.duration_ms,
        })
    }
}

impl NarrationJob<'_> {
    /// Resolve the manifest-relative audio inside the capture directory and
    /// require an existing file.
    pub fn audio_path(&self, capture_directory: &Path) -> Result<PathBuf, NarrationAudioError> {
        let path =
            resolve_capture_path(capture_directory, self.audio).map_err(|_| NarrationAudioError)?;
        if !path.is_file() {
            return Err(NarrationAudioError);
        }
        Ok(path)
    }
}

/// Transcribe a narration job and move its timings onto the session clock.
///
/// An empty result means the audio was silent. That is not an error here: the
/// caller decides whether silence is fatal. A transcriber failure is returned
/// unchanged so callers can classify it for their own retry policy.
pub fn prepare_narration(
    job: NarrationJob<'_>,
    audio_path: &Path,
    transcriber: &dyn Transcriber,
    language: Option<&str>,
) -> Result<Vec<TranscriptSegment>, TranscribeError> {
    let segments = transcriber.transcribe(&TranscriptionRequest {
        audio_path,
        language,
    })?;
    Ok(shift_transcript(segments, job.offset_ms, job.duration_ms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Artifacts, Page, WordTiming};
    use std::fs;

    struct FixtureTranscriber {
        segments: Vec<TranscriptSegment>,
    }

    impl Transcriber for FixtureTranscriber {
        fn transcribe(
            &self,
            _request: &TranscriptionRequest<'_>,
        ) -> Result<Vec<TranscriptSegment>, TranscribeError> {
            Ok(self.segments.clone())
        }
    }

    fn manifest(audio: Option<&str>, offset_ms: Option<u64>) -> HighliteManifest {
        HighliteManifest {
            schema_version: "0.1.0".to_owned(),
            session_id: "session".to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
            page: Page {
                initial_url: "https://example.com/".to_owned(),
                title: "Example".to_owned(),
            },
            viewport: None,
            duration_ms: 2_000,
            timeline: Vec::new(),
            targets: Vec::new(),
            annotations: Vec::new(),
            transcript: Vec::new(),
            keyframes: Vec::new(),
            artifacts: Artifacts {
                audio: audio.map(str::to_owned),
                ..Artifacts::default()
            },
            audio_offset_ms: offset_ms,
            video_offset_ms: None,
            capture_warnings: Vec::new(),
        }
    }

    fn segment(start_ms: u64, end_ms: u64) -> TranscriptSegment {
        TranscriptSegment {
            id: None,
            start_ms,
            end_ms,
            text: "Look here".to_owned(),
            word_timings: vec![WordTiming {
                start_ms,
                end_ms,
                text: "Look".to_owned(),
            }],
        }
    }

    #[test]
    fn reports_a_job_only_when_narration_is_missing() {
        let mut present = manifest(Some("audio.webm"), Some(500));
        present.transcript.push(segment(0, 100));
        assert!(present.narration_job().is_none());

        assert!(manifest(None, Some(500)).narration_job().is_none());

        let manifest = manifest(Some("audio.webm"), Some(500));
        let job = manifest.narration_job().expect("missing narration");
        assert_eq!(
            job,
            NarrationJob {
                audio: "audio.webm",
                offset_ms: 500,
                duration_ms: 2_000,
            }
        );
    }

    #[test]
    fn resolves_existing_audio_and_rejects_a_missing_file() {
        let capture = tempfile::tempdir().expect("capture directory");
        fs::write(capture.path().join("audio.webm"), b"audio").expect("audio");

        let present = manifest(Some("audio.webm"), None);
        let job = present.narration_job().expect("missing narration");
        let resolved = job.audio_path(capture.path()).expect("existing audio");
        assert_eq!(
            resolved,
            capture
                .path()
                .canonicalize()
                .expect("canonical capture")
                .join("audio.webm")
        );

        let missing = manifest(Some("missing.webm"), None);
        let job = missing.narration_job().expect("missing narration");
        assert_eq!(job.audio_path(capture.path()), Err(NarrationAudioError));
    }

    #[test]
    fn shifts_narration_onto_the_session_clock_and_clips_it() {
        let manifest = manifest(Some("audio.webm"), Some(500));
        let job = manifest.narration_job().expect("missing narration");
        let transcriber = FixtureTranscriber {
            segments: vec![segment(0, 900), segment(1_200, 1_900)],
        };

        let prepared = prepare_narration(
            job,
            Path::new("/capture/audio.webm"),
            &transcriber,
            Some("en"),
        )
        .expect("prepared narration");

        assert_eq!(prepared.len(), 2);
        assert_eq!(prepared[0].start_ms, 500);
        assert_eq!(prepared[0].end_ms, 1_400);
        assert_eq!(prepared[0].word_timings[0].start_ms, 500);
        assert_eq!(prepared[1].start_ms, 1_700);
        assert_eq!(prepared[1].end_ms, 2_000);
    }

    #[test]
    fn keeps_silence_as_an_empty_result() {
        let manifest = manifest(Some("audio.webm"), None);
        let job = manifest.narration_job().expect("missing narration");
        let prepared = prepare_narration(
            job,
            Path::new("/capture/audio.webm"),
            &FixtureTranscriber {
                segments: Vec::new(),
            },
            None,
        )
        .expect("silence is not an error here");

        assert!(prepared.is_empty());
    }
}
