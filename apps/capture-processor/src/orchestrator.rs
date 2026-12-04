//! Sequential job orchestration.
//!
//! A job is acknowledged as processed only after a complete artifact directory
//! is durably renamed into place. Invalid archives are the only terminal
//! failure. Network, disk, ASR, and compiler I/O failures leave the job queued
//! so the next poll can retry.

use std::fmt;
use std::path::Path;
use std::sync::Arc;

use highlite_compiler::{
    CompileInput, TranscribeError, Transcriber, TranscriptSegment, TranscriptionRequest,
    compile_capture, prepare_narration,
};

use crate::archive::{ArchiveError, extract_capture};
use crate::artifacts::{ArtifactError, ArtifactStore, PublishOutcome, now_ms};
use crate::asr::{AsrError, transcribe_audio};
use crate::config::{AsrConfig, Config};
use crate::convex::{ApiError, Job, Outcome, OutcomeAck, ProcessorApi};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CycleStats {
    pub seen: usize,
    pub processed: usize,
    pub failed: usize,
    pub deferred: usize,
    pub gone: usize,
}

#[derive(Debug)]
pub enum RunError {
    Fatal(&'static str),
}

impl fmt::Display for RunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Fatal(reason) => formatter.write_str(reason),
        }
    }
}

impl std::error::Error for RunError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JobResult {
    Processed,
    Failed,
    Deferred,
    Gone,
}

pub struct Processor {
    api: Arc<dyn ProcessorApi>,
    store: ArtifactStore,
    config: Arc<Config>,
}

impl Processor {
    pub fn new(api: Arc<dyn ProcessorApi>, store: ArtifactStore, config: Arc<Config>) -> Self {
        Self { api, store, config }
    }

    pub fn store(&self) -> &ArtifactStore {
        &self.store
    }

    /// Process every currently queued job once, sequentially.
    pub async fn run_once(&self) -> Result<CycleStats, RunError> {
        let jobs = match self.api.work().await {
            Ok(jobs) => jobs,
            Err(ApiError::Auth) => {
                return Err(RunError::Fatal(
                    "the Convex processor credentials were rejected",
                ));
            }
            Err(error) => {
                log_deferred("queue", queue_reason(&error));
                return Ok(CycleStats::default());
            }
        };

        let mut stats = CycleStats {
            seen: jobs.len(),
            ..CycleStats::default()
        };
        for job in jobs {
            match self.run_job(&job).await? {
                JobResult::Processed => stats.processed += 1,
                JobResult::Failed => stats.failed += 1,
                JobResult::Deferred => stats.deferred += 1,
                JobResult::Gone => stats.gone += 1,
            }
        }
        Ok(stats)
    }

    pub async fn run_forever(&self) -> Result<(), RunError> {
        loop {
            self.run_once().await?;
            tokio::time::sleep(self.config.poll_interval).await;
        }
    }

    async fn run_job(&self, job: &Job) -> Result<JobResult, RunError> {
        let current = now_ms();
        if job.expires_at <= current {
            let _ = self.store.remove(&job.session_id);
            return Ok(JobResult::Gone);
        }
        if self.store.has_valid(&job.session_id, current) {
            return self.ack(job, Outcome::Processed).await;
        }

        let source = match self.api.source(&job.session_id).await {
            Ok(source) => source,
            Err(ApiError::Auth) => {
                return Err(RunError::Fatal(
                    "the Convex processor credentials were rejected",
                ));
            }
            Err(ApiError::Gone) => {
                let _ = self.store.remove(&job.session_id);
                return Ok(JobResult::Gone);
            }
            Err(error) => {
                log_deferred(&job.session_id, source_reason(&error));
                return Ok(JobResult::Deferred);
            }
        };

        let store = self.store.clone();
        let config = self.config.clone();
        let session_id = job.session_id.clone();
        let expires_at = job.expires_at;
        let processed = tokio::task::spawn_blocking(move || {
            process_source(&store, &config, &session_id, expires_at, &source)
        })
        .await;

        match processed {
            Ok(Ok(PublishOutcome::Published | PublishOutcome::Existing)) => {
                self.ack(job, Outcome::Processed).await
            }
            Ok(Err(ProcessSourceError::Invalid(_))) => self.ack(job, Outcome::Failed).await,
            Ok(Err(error)) => {
                log_deferred(&job.session_id, error.reason());
                Ok(JobResult::Deferred)
            }
            Err(_) => {
                log_deferred(&job.session_id, "processing task failed");
                Ok(JobResult::Deferred)
            }
        }
    }

    async fn ack(&self, job: &Job, outcome: Outcome) -> Result<JobResult, RunError> {
        match self.api.outcome(&job.session_id, outcome).await {
            Ok(OutcomeAck::Recorded) => Ok(match outcome {
                Outcome::Processed => JobResult::Processed,
                Outcome::Failed => JobResult::Failed,
            }),
            Ok(OutcomeAck::Gone) => {
                let _ = self.store.remove(&job.session_id);
                Ok(JobResult::Gone)
            }
            Err(ApiError::Auth) => Err(RunError::Fatal(
                "the Convex processor credentials were rejected",
            )),
            Err(error) => {
                log_deferred(&job.session_id, ack_reason(&error));
                // The artifact stays published. A later poll sees it and only
                // repeats the acknowledgement.
                Ok(JobResult::Deferred)
            }
        }
    }
}

#[derive(Debug)]
enum ProcessSourceError {
    Invalid(&'static str),
    Transient(&'static str),
}

impl ProcessSourceError {
    fn reason(&self) -> &'static str {
        match self {
            Self::Invalid(reason) | Self::Transient(reason) => reason,
        }
    }
}

impl From<ArchiveError> for ProcessSourceError {
    fn from(error: ArchiveError) -> Self {
        match error {
            ArchiveError::Invalid(_) => Self::Invalid("invalid source archive"),
            ArchiveError::Internal(_) => Self::Transient("source extraction failed"),
        }
    }
}

impl From<ArtifactError> for ProcessSourceError {
    fn from(error: ArtifactError) -> Self {
        match error {
            ArtifactError::Invalid(_) => Self::Invalid("invalid artifact"),
            ArtifactError::Internal(_) => Self::Transient("artifact publication failed"),
        }
    }
}

impl From<AsrError> for ProcessSourceError {
    fn from(_: AsrError) -> Self {
        Self::Transient("local transcription failed")
    }
}

/// Adapts the bounded compiler-CLI subprocess to the compiler's transcriber
/// interface so the processor shares narration preparation with the CLI.
struct ProcessorTranscriber<'a> {
    config: &'a AsrConfig,
    work_directory: &'a Path,
}

impl Transcriber for ProcessorTranscriber<'_> {
    fn transcribe(
        &self,
        request: &TranscriptionRequest<'_>,
    ) -> Result<Vec<TranscriptSegment>, TranscribeError> {
        transcribe_audio(self.config, request.audio_path, self.work_directory)
            .map_err(|error| TranscribeError::new(error.to_string()))
    }
}

fn process_source(
    store: &ArtifactStore,
    config: &Config,
    session_id: &str,
    expires_at: u64,
    source: &[u8],
) -> Result<PublishOutcome, ProcessSourceError> {
    let extracted = extract_capture(source, store.root(), &config.limits)?;
    let mut manifest = extracted.manifest;

    if let Some(job) = manifest.narration_job() {
        let audio_path = job
            .audio_path(&extracted.capture_dir)
            .map_err(|_| ProcessSourceError::Invalid("manifest audio is unavailable"))?;
        // Empty ASR output means silence, not a reason to invent narration.
        manifest.transcript = prepare_narration(
            job,
            &audio_path,
            &ProcessorTranscriber {
                config: &config.asr,
                work_directory: &extracted.capture_dir,
            },
            None,
        )
        .map_err(|_| ProcessSourceError::Transient("local transcription failed"))?;
    }

    let mut compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });
    store
        .publish_bundle(
            session_id,
            expires_at,
            &extracted.capture_dir,
            &mut compiled,
        )
        .map_err(Into::into)
}

fn queue_reason(error: &ApiError) -> &'static str {
    match error {
        ApiError::TooLarge => "source exceeded the download bound",
        ApiError::InvalidResponse => "queue response was invalid",
        ApiError::Gone => "queue was not found",
        ApiError::Auth => "processor credentials rejected",
        ApiError::Transient(_) => "queue request failed",
    }
}

fn source_reason(error: &ApiError) -> &'static str {
    match error {
        ApiError::TooLarge => "source exceeded the download bound",
        ApiError::InvalidResponse => "source response was invalid",
        ApiError::Gone => "source expired",
        ApiError::Auth => "processor credentials rejected",
        ApiError::Transient(_) => "source download failed",
    }
}

fn ack_reason(error: &ApiError) -> &'static str {
    match error {
        ApiError::TooLarge => "outcome response was too large",
        ApiError::InvalidResponse => "outcome response was invalid",
        ApiError::Gone => "outcome row expired",
        ApiError::Auth => "processor credentials rejected",
        ApiError::Transient(_) => "outcome request failed",
    }
}

fn log_deferred(session_id: &str, reason: &str) {
    // Deliberately no error text, URL, token, title, transcript, or path.
    eprintln!("capture processor: session {session_id}: deferred ({reason})");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::ArchiveLimits;
    use crate::config::AsrConfig;
    use async_trait::async_trait;
    use std::net::SocketAddr;
    use std::path::Path;
    use std::sync::Mutex;
    use std::time::Duration;

    const SESSION: &str = "cap_0123456789abcdefghijABCD";

    struct FakeApi {
        source: Vec<u8>,
        outcomes: Mutex<Vec<(String, Outcome)>>,
        sources: Mutex<usize>,
        work_error: Option<ApiError>,
    }

    impl FakeApi {
        fn new(source: Vec<u8>) -> Self {
            Self {
                source,
                outcomes: Mutex::new(Vec::new()),
                sources: Mutex::new(0),
                work_error: None,
            }
        }
    }

    #[async_trait]
    impl ProcessorApi for FakeApi {
        async fn work(&self) -> Result<Vec<Job>, ApiError> {
            if let Some(error) = &self.work_error {
                return Err(match error {
                    ApiError::Auth => ApiError::Auth,
                    ApiError::Gone => ApiError::Gone,
                    ApiError::TooLarge => ApiError::TooLarge,
                    ApiError::InvalidResponse => ApiError::InvalidResponse,
                    ApiError::Transient(message) => ApiError::Transient(message.clone()),
                });
            }
            Ok(vec![Job {
                session_id: SESSION.to_owned(),
                expires_at: now_ms() + 60_000,
            }])
        }

        async fn source(&self, _session_id: &str) -> Result<Vec<u8>, ApiError> {
            *self.sources.lock().unwrap() += 1;
            Ok(self.source.clone())
        }

        async fn outcome(&self, session_id: &str, status: Outcome) -> Result<OutcomeAck, ApiError> {
            self.outcomes
                .lock()
                .unwrap()
                .push((session_id.to_owned(), status));
            Ok(OutcomeAck::Recorded)
        }
    }

    fn config(root: &Path) -> Arc<Config> {
        Arc::new(Config {
            convex_site: reqwest::Url::parse("https://example.convex.site").unwrap(),
            processor_token: "p".repeat(32),
            artifact_token: "a".repeat(32),
            artifact_dir: root.to_path_buf(),
            bind: "127.0.0.1:8789".parse::<SocketAddr>().unwrap(),
            poll_interval: Duration::from_secs(1),
            reap_interval: Duration::from_secs(60),
            asr: AsrConfig::fixture(),
            limits: ArchiveLimits::default(),
        })
    }

    fn store(root: &Path) -> ArtifactStore {
        ArtifactStore::open(root.to_path_buf()).unwrap()
    }

    fn capture_zip(with_narration: bool, with_audio: bool) -> Vec<u8> {
        use std::io::Write;
        use zip::ZipWriter;
        use zip::write::SimpleFileOptions;

        let frame = image::RgbaImage::from_pixel(200, 150, image::Rgba([20, 30, 40, 255]));
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(frame)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let png = png.into_inner();

        let (transcript, keyframe_transcript) = if with_narration {
            (
                serde_json::json!([{ "startMs": 900, "endMs": 1900, "text": "Look here" }]),
                serde_json::json!([]),
            )
        } else {
            (serde_json::json!([]), serde_json::json!([]))
        };
        let manifest = serde_json::json!({
            "schemaVersion": "0.1.0",
            "sessionId": "browser-session",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "page": { "initialUrl": "https://example.com", "title": "Example" },
            "viewport": { "x": 0, "y": 0, "width": 200, "height": 150 },
            "durationMs": 5000,
            "timeline": [{
                "id": "e1", "seq": 0, "atMs": 1000, "kind": "mark",
                "payload": { "label": "Note" }
            }],
            "targets": [],
            "annotations": [],
            "transcript": transcript,
            "keyframes": [{
                "id": "f1", "atMs": 1000, "imagePath": "frames/0001.png",
                "targetIds": [], "annotationIds": [],
                "transcriptSegmentIds": keyframe_transcript,
                "reason": "mark", "eventIds": ["e1"]
            }],
            "artifacts": if with_audio { serde_json::json!({ "audio": "audio.webm" }) } else { serde_json::json!({}) },
            "captureWarnings": []
        });

        let mut writer = ZipWriter::new(std::io::Cursor::new(Vec::new()));
        writer
            .start_file("manifest.json", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(manifest.to_string().as_bytes()).unwrap();
        writer
            .start_file("frames/0001.png", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(&png).unwrap();
        if with_audio {
            writer
                .start_file("audio.webm", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"synthetic audio").unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[tokio::test]
    async fn publishes_then_acknowledges_and_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(capture_zip(false, false)));
        let processor = Processor::new(api.clone(), store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.processed, 1);
        assert!(store.has_valid(SESSION, now_ms()));
        let recording = store.load_public(SESSION, now_ms()).unwrap();
        assert!(!recording.transcript_available);
        assert_eq!(recording.frames.len(), 1);
        assert_eq!(recording.frames[0].transcript, "");
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert_eq!(
            api.outcomes.lock().unwrap().as_slice(),
            &[(SESSION.to_owned(), Outcome::Processed)]
        );
        assert!(store.read_frame(SESSION, 1, now_ms()).is_some());

        // A second pass must not download or recompile.
        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.processed, 1);
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert_eq!(api.outcomes.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn keeps_narration_when_the_source_already_has_it() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        // Even with audio present, an existing transcript must not invoke ASR.
        let api = Arc::new(FakeApi::new(capture_zip(true, true)));
        let processor = Processor::new(api, store.clone(), config(root.path()));

        processor.run_once().await.unwrap();
        let recording = store.load_public(SESSION, now_ms()).unwrap();
        assert!(recording.transcript_available);
        assert_eq!(recording.frames[0].transcript, "Look here");
        assert!(!recording.frames[0].caption.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn transcribes_uploaded_audio_with_parakeet() {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        let compiler = root.path().join("fake-compiler");
        std::fs::write(
            &compiler,
            concat!(
                "#!/bin/sh\n",
                "[ \"$1\" = transcribe ] && [ -s \"$2\" ] && ",
                "[ \"$3\" = --transcribe ] && [ \"$4\" = parakeet ] || exit 1\n",
                "printf '%s\\n' '[{\"startMs\":900,\"endMs\":1900,\"text\":\"Look here\"}]'\n",
            ),
        )
        .unwrap();
        std::fs::set_permissions(&compiler, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut config = config(root.path());
        Arc::get_mut(&mut config).unwrap().asr.compiler_bin = compiler;
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(capture_zip(false, true)));
        let processor = Processor::new(api, store.clone(), config);

        assert_eq!(processor.run_once().await.unwrap().processed, 1);
        let recording = store.load_public(SESSION, now_ms()).unwrap();
        assert!(recording.transcript_available);
        assert_eq!(recording.frames[0].transcript, "Look here");
    }

    #[tokio::test]
    async fn marks_a_definitively_invalid_archive_failed() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(b"not a zip".to_vec()));
        let processor = Processor::new(api.clone(), store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.failed, 1);
        assert!(!store.has_valid(SESSION, now_ms()));
        assert_eq!(
            api.outcomes.lock().unwrap().as_slice(),
            &[(SESSION.to_owned(), Outcome::Failed)]
        );
    }

    #[tokio::test]
    async fn leaves_transient_source_failures_queued() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let mut api = FakeApi::new(Vec::new());
        api.work_error = Some(ApiError::Transient("offline".to_owned()));
        let api = Arc::new(api);
        let processor = Processor::new(api, store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats, CycleStats::default());
        assert!(!store.has_valid(SESSION, now_ms()));
    }
}
