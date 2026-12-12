//! Sequential job orchestration.
//!
//! Each cycle claims one job atomically, so a second processor cannot process
//! the same row. A job is acknowledged as processed only after a complete
//! artifact directory is durably renamed into place; a previously published
//! directory is reused and re-acknowledged if the original outcome write was
//! lost. Invalid archives and invalid ASR output are terminal. Source, ASR
//! environment, and artifact I/O failures are reported as retryable so Convex
//! persists a bounded exponential backoff while leaving the source intact.

use std::fmt;
use std::sync::Arc;

use crate::artifacts::{ArtifactError, ArtifactStore, PublishOutcome, now_ms};
use crate::config::Config;
use crate::convex::{ApiError, Job, Outcome, OutcomeAck, ProcessorApi, RetryClass};
use crate::pipeline::{SourceError, compile_source};

const MAX_JOBS_PER_CYCLE: usize = 100;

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

    /// Claim and process currently eligible jobs once, sequentially.
    pub async fn run_once(&self) -> Result<CycleStats, RunError> {
        let mut stats = CycleStats::default();
        while stats.seen < MAX_JOBS_PER_CYCLE {
            let job = match self.api.claim().await {
                Ok(Some(job)) => job,
                Ok(None) => break,
                Err(ApiError::Auth) => {
                    return Err(RunError::Fatal(
                        "the Convex processor credentials were rejected",
                    ));
                }
                Err(error) => {
                    log_deferred("queue", queue_reason(&error));
                    break;
                }
            };
            stats.seen += 1;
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
        // A durable local publication may outlive a lost outcome write. Reuse it
        // under the new claim instead of downloading and compiling again.
        if self.store.has_valid(&job.session_id, current) {
            return self.ack(job, Outcome::Processed).await;
        }

        let source = match self.api.source(job).await {
            Ok(source) => source,
            Err(ApiError::Auth) => {
                return Err(RunError::Fatal(
                    "the Convex processor credentials were rejected",
                ));
            }
            Err(ApiError::Gone) => {
                // A server-side gone/stale response is not proof that a valid
                // local publication expired. Keep it for the reaper or a later
                // claim instead of deleting bytes another read may still need.
                return Ok(JobResult::Gone);
            }
            Err(ApiError::Stale) => {
                log_deferred(&job.session_id, "claim is no longer current");
                return Ok(JobResult::Deferred);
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
            Ok(Err(ProcessSourceError::Invalid)) => self.ack(job, Outcome::Failed).await,
            Ok(Err(ProcessSourceError::Transient(class))) => {
                self.ack(job, Outcome::Retry(class)).await
            }
            Err(_) => self.ack(job, Outcome::Retry(RetryClass::Internal)).await,
        }
    }

    async fn ack(&self, job: &Job, outcome: Outcome) -> Result<JobResult, RunError> {
        match self.api.outcome(job, outcome).await {
            Ok(OutcomeAck::Recorded) => Ok(match outcome {
                Outcome::Processed => JobResult::Processed,
                Outcome::Failed => JobResult::Failed,
                Outcome::Retry(_) => JobResult::Deferred,
            }),
            Ok(OutcomeAck::Gone) => {
                // Never delete a locally valid publication from a stale or
                // gone server answer. Expiry reaping owns removal.
                Ok(JobResult::Gone)
            }
            Ok(OutcomeAck::Stale) => {
                log_deferred(&job.session_id, "outcome claim is no longer current");
                // Keep any local artifact: a newer claim may still be working,
                // and the next successful claim can re-acknowledge it.
                Ok(JobResult::Deferred)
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
    Invalid,
    Transient(RetryClass),
}

impl From<ArtifactError> for ProcessSourceError {
    fn from(error: ArtifactError) -> Self {
        match error {
            ArtifactError::Invalid(_) => Self::Invalid,
            ArtifactError::Internal(_) => Self::Transient(RetryClass::Artifact),
        }
    }
}

impl From<SourceError> for ProcessSourceError {
    fn from(error: SourceError) -> Self {
        match error {
            SourceError::Invalid(_) => Self::Invalid,
            SourceError::Transient { class, .. } => Self::Transient(class),
        }
    }
}

fn process_source(
    store: &ArtifactStore,
    config: &Config,
    session_id: &str,
    expires_at: u64,
    source: &[u8],
) -> Result<PublishOutcome, ProcessSourceError> {
    let mut compiled = compile_source(&config.asr, &config.limits, store.root(), source)?;
    store
        .publish_bundle(
            session_id,
            expires_at,
            &compiled.capture_dir,
            &mut compiled.compiled,
        )
        .map_err(Into::into)
}

fn queue_reason(error: &ApiError) -> &'static str {
    match error {
        ApiError::TooLarge => "source exceeded the download bound",
        ApiError::InvalidResponse => "queue response was invalid",
        ApiError::Gone => "queue was not found",
        ApiError::Stale => "queue claim was no longer current",
        ApiError::Auth => "processor credentials rejected",
        ApiError::Transient(_) => "queue request failed",
    }
}

fn source_reason(error: &ApiError) -> &'static str {
    match error {
        ApiError::TooLarge => "source exceeded the download bound",
        ApiError::InvalidResponse => "source response was invalid",
        ApiError::Gone => "source expired",
        ApiError::Stale => "claim is no longer current",
        ApiError::Auth => "processor credentials rejected",
        ApiError::Transient(_) => "source download failed",
    }
}

fn ack_reason(error: &ApiError) -> &'static str {
    match error {
        ApiError::TooLarge => "outcome response was too large",
        ApiError::InvalidResponse => "outcome response was invalid",
        ApiError::Gone => "outcome row expired",
        ApiError::Stale => "outcome claim is no longer current",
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
    use std::collections::VecDeque;
    use std::net::SocketAddr;
    use std::path::Path;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::Duration;

    const SESSION: &str = "cap_0123456789abcdefghijABCD";

    struct FakeApi {
        source: Vec<u8>,
        outcomes: Mutex<Vec<(String, Outcome)>>,
        sources: Mutex<usize>,
        claims: Mutex<VecDeque<Job>>,
        claim_error: Option<ApiError>,
        outcome_failures: AtomicUsize,
        stale_outcome: AtomicBool,
        gone_outcome: AtomicBool,
        lease_counter: AtomicUsize,
    }

    impl FakeApi {
        fn new(source: Vec<u8>) -> Self {
            let api = Self {
                source,
                outcomes: Mutex::new(Vec::new()),
                sources: Mutex::new(0),
                claims: Mutex::new(VecDeque::new()),
                claim_error: None,
                outcome_failures: AtomicUsize::new(0),
                stale_outcome: AtomicBool::new(false),
                gone_outcome: AtomicBool::new(false),
                lease_counter: AtomicUsize::new(0),
            };
            api.enqueue();
            api
        }

        fn enqueue(&self) {
            let lease = self.lease_counter.fetch_add(1, Ordering::SeqCst) + 1;
            self.claims.lock().unwrap().push_back(Job {
                session_id: SESSION.to_owned(),
                expires_at: now_ms() + 60_000,
                lease_token: format!("clm_{lease:032}"),
                attempt: lease as u64,
            });
        }
    }

    fn clone_error(error: &ApiError) -> ApiError {
        match error {
            ApiError::Auth => ApiError::Auth,
            ApiError::Gone => ApiError::Gone,
            ApiError::Stale => ApiError::Stale,
            ApiError::TooLarge => ApiError::TooLarge,
            ApiError::InvalidResponse => ApiError::InvalidResponse,
            ApiError::Transient(message) => ApiError::Transient(message.clone()),
        }
    }

    #[async_trait]
    impl ProcessorApi for FakeApi {
        async fn claim(&self) -> Result<Option<Job>, ApiError> {
            if let Some(error) = &self.claim_error {
                return Err(clone_error(error));
            }
            Ok(self.claims.lock().unwrap().pop_front())
        }

        async fn source(&self, _job: &Job) -> Result<Vec<u8>, ApiError> {
            *self.sources.lock().unwrap() += 1;
            Ok(self.source.clone())
        }

        async fn outcome(&self, job: &Job, status: Outcome) -> Result<OutcomeAck, ApiError> {
            if self
                .outcome_failures
                .try_update(Ordering::SeqCst, Ordering::SeqCst, |remaining| {
                    remaining.checked_sub(1)
                })
                .is_ok()
            {
                return Err(ApiError::Transient("offline".to_owned()));
            }
            self.outcomes
                .lock()
                .unwrap()
                .push((job.session_id.clone(), status));
            if self.stale_outcome.load(Ordering::SeqCst) {
                return Ok(OutcomeAck::Stale);
            }
            if self.gone_outcome.load(Ordering::SeqCst) {
                return Ok(OutcomeAck::Gone);
            }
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

        // A second claim must not download or recompile.
        api.enqueue();
        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.processed, 1);
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert_eq!(api.outcomes.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn recovers_a_durable_publication_after_a_lost_outcome_write() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(capture_zip(false, false)));
        api.outcome_failures.store(1, Ordering::SeqCst);
        let processor = Processor::new(api.clone(), store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.deferred, 1);
        assert!(store.has_valid(SESSION, now_ms()));
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert!(api.outcomes.lock().unwrap().is_empty());

        // The abandoned claim is recovered and the already-published artifact
        // is acknowledged without a second download or compile.
        api.enqueue();
        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.processed, 1);
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert_eq!(
            api.outcomes.lock().unwrap().as_slice(),
            &[(SESSION.to_owned(), Outcome::Processed)]
        );
    }

    #[tokio::test]
    async fn keeps_a_durable_publication_when_the_outcome_is_stale() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(capture_zip(false, false)));
        api.stale_outcome.store(true, Ordering::SeqCst);
        let processor = Processor::new(api.clone(), store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.deferred, 1);
        assert!(store.has_valid(SESSION, now_ms()));
        assert_eq!(*api.sources.lock().unwrap(), 1);

        api.stale_outcome.store(false, Ordering::SeqCst);
        api.enqueue();
        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.processed, 1);
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert_eq!(api.outcomes.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn keeps_a_published_artifact_when_the_server_answers_gone() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(capture_zip(false, false)));
        api.gone_outcome.store(true, Ordering::SeqCst);
        let processor = Processor::new(api.clone(), store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.gone, 1);
        assert!(store.has_valid(SESSION, now_ms()));

        api.gone_outcome.store(false, Ordering::SeqCst);
        api.enqueue();
        assert_eq!(processor.run_once().await.unwrap().processed, 1);
        assert_eq!(*api.sources.lock().unwrap(), 1);
        assert!(store.has_valid(SESSION, now_ms()));
    }

    #[tokio::test]
    async fn reports_asr_environment_failures_as_retryable() {
        let root = tempfile::tempdir().unwrap();
        let store = store(root.path());
        // The fixture compiler path does not exist, so spawning ASR fails.
        let api = Arc::new(FakeApi::new(capture_zip(false, true)));
        let processor = Processor::new(api.clone(), store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.deferred, 1);
        assert!(!store.has_valid(SESSION, now_ms()));
        assert_eq!(
            api.outcomes.lock().unwrap().as_slice(),
            &[(SESSION.to_owned(), Outcome::Retry(RetryClass::Asr))]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn treats_invalid_asr_output_as_terminal() {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        let compiler = root.path().join("fake-compiler");
        std::fs::write(
            &compiler,
            "#!/bin/sh\n[ \"$1\" = transcribe ] || exit 1\nprintf 'not-json\\n'\n",
        )
        .unwrap();
        std::fs::set_permissions(&compiler, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut config = config(root.path());
        Arc::get_mut(&mut config).unwrap().asr.compiler_bin = compiler;
        let store = store(root.path());
        let api = Arc::new(FakeApi::new(capture_zip(false, true)));
        let processor = Processor::new(api.clone(), store.clone(), config);

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats.failed, 1);
        assert!(!store.has_valid(SESSION, now_ms()));
        assert_eq!(
            api.outcomes.lock().unwrap().as_slice(),
            &[(SESSION.to_owned(), Outcome::Failed)]
        );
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
        api.claim_error = Some(ApiError::Transient("offline".to_owned()));
        let api = Arc::new(api);
        let processor = Processor::new(api, store.clone(), config(root.path()));

        let stats = processor.run_once().await.unwrap();
        assert_eq!(stats, CycleStats::default());
        assert!(!store.has_valid(SESSION, now_ms()));
    }
}
