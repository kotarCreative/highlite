//! Relay v2: reviewed browser captures.
//!
//! v2 accepts the exact browser-compiled ZIP from an authenticated ingest token
//! and stores those bytes verbatim in a separate `v2/` namespace. It never
//! compiles, transcodes, re-renders, notifies, or runs a workflow. A session is
//! staged in a private directory and published with one atomic directory rename,
//! so list, detail, bundle, and frame reads never observe a partial session.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::body::{Body, to_bytes};
use axum::extract::{Path as RoutePath, Request, State};
use axum::http::header::{
    CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    AppState, COMMENTS_FILE_NAME, InFlightGuard, MAX_COMMENTS_BYTES, SessionMetadata,
    SessionStatus, UploadError, bearer_is_valid, bearer_token, checked_session_id, error_response,
    now_ms, temp_name, token_matches, unauthorized,
};
use crate::reviewed_archive;

const REVIEWED_SOURCE: &str = "browser-reviewed";
const RECORD_FILE_NAME: &str = "session.json";
const ARCHIVE_FILE_NAME: &str = "bundle.zip";
/// A record is relay-written JSON, so its own read is tightly bounded.
const MAX_RECORD_BYTES: u64 = 256 * 1024;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

/// The persisted v2 record. Comments live in a sibling file so list responses
/// cannot serialize them by accident.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewedRecord {
    session_id: String,
    received_at_ms: u64,
    bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page_url: Option<String>,
    duration_ms: u64,
    summary: String,
    frame_count: usize,
}

/// A v2 list/payload item: the v1 metadata shape plus v2-only fields. It never
/// carries comments, webhook state, bundle links to v1, or workflow links.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewedSessionView {
    #[serde(flatten)]
    session: SessionMetadata,
    source: &'static str,
    frame_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewedSessionDetail {
    #[serde(flatten)]
    session: ReviewedSessionView,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    comments: Option<String>,
    /// Compiler-aligned narration excerpts, only on detail and only for the
    /// frames that actually have spoken text.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    frame_narration: Vec<FrameNarration>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct FrameNarration {
    /// One-based frame number, matching the `/frames/{n}` route.
    frame: usize,
    said: String,
}

impl ReviewedRecord {
    fn view(&self) -> ReviewedSessionView {
        ReviewedSessionView {
            session: SessionMetadata {
                session_id: self.session_id.clone(),
                status: SessionStatus::Ready,
                received_at_ms: self.received_at_ms,
                bytes: self.bytes,
                page_title: self.page_title.clone(),
                page_url: self.page_url.clone(),
                duration_ms: Some(self.duration_ms),
                summary: Some(self.summary.clone()),
                error: None,
                webhook: None,
                status_url: format!("/v2/sessions/{}", self.session_id),
                bundle_url: format!("/v2/sessions/{}/bundle.zip", self.session_id),
            },
            source: REVIEWED_SOURCE,
            frame_count: self.frame_count,
        }
    }
}

enum ReviewedOutcome {
    Created(ReviewedRecord),
    Existing(ReviewedRecord),
}

/// Build the v2 routes. Ingest and reads use separate middleware so a token is
/// never accepted for the other capability.
pub(crate) fn routes(state: AppState) -> Router<AppState> {
    let ingest = Router::new()
        .route("/v2/sessions", post(ingest_session))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_v2_ingest_token,
        ));
    let reads = Router::new()
        .route("/v2/sessions", get(list_sessions))
        .route("/v2/sessions/{id}", get(get_session))
        .route("/v2/sessions/{id}/bundle.zip", get(get_bundle))
        .route("/v2/sessions/{id}/frames/{frame}", get(get_frame))
        .route_layer(middleware::from_fn_with_state(state, require_v2_read_token));
    ingest.merge(reads)
}

/// Remove staging directories left by a process that exited before publishing.
/// Published sessions live under `v2/sessions` and are never touched.
pub(crate) fn recover(data_dir: &Path) -> Result<(), String> {
    let root = staging_root(data_dir);
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("could not read {}: {error}", root.display())),
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                eprintln!("could not read a v2 staging entry: {error}");
                continue;
            }
        };
        let path = entry.path();
        if let Err(error) = fs::remove_dir_all(&path) {
            eprintln!(
                "could not remove stale v2 staging directory {}: {error}",
                path.display()
            );
        }
    }
    Ok(())
}

async fn require_v2_ingest_token(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    if bearer_is_valid(request.headers(), &state.config.ingest_tokens) {
        next.run(request).await
    } else {
        unauthorized()
    }
}

/// v2 reads require a configured read token that is not also an ingest token.
///
/// Legacy v1 keeps its historical behavior for configurations that share one
/// token list between capabilities. v2 is new, so it requires the capabilities
/// to be logically distinct whenever the same value appears in both lists.
async fn require_v2_read_token(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    if state.config.read_tokens.is_empty() {
        return error_response(
            StatusCode::FORBIDDEN,
            "read access is not configured on this relay",
        );
    }
    let is_distinct_read = bearer_token(request.headers()).is_some_and(|token| {
        token_matches(token, &state.config.read_tokens)
            && !token_matches(token, &state.config.ingest_tokens)
    });
    if is_distinct_read {
        next.run(request).await
    } else {
        unauthorized()
    }
}

async fn ingest_session(State(state): State<AppState>, request: Request) -> Response {
    let is_zip = request
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/zip"))
        });
    if !is_zip {
        return error_response(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "content type must be application/zip",
        );
    }

    let body = match to_bytes(request.into_body(), state.config.max_upload_bytes).await {
        Ok(body) => body,
        Err(_) => {
            return error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "the upload exceeds the configured size limit",
            );
        }
    };
    if body.len() < 4 || &body[..2] != b"PK" {
        return error_response(StatusCode::BAD_REQUEST, "the body is not a ZIP archive");
    }

    let Ok(_permit) = state.reviewed_slots.clone().acquire_owned().await else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "the relay is shutting down",
        );
    };

    let task_state = state.clone();
    let result = tokio::task::spawn_blocking(move || process_upload(&task_state, &body)).await;
    match result {
        Ok(Ok(outcome)) => {
            let (status, record) = match outcome {
                ReviewedOutcome::Created(record) => (StatusCode::CREATED, record),
                ReviewedOutcome::Existing(record) => (StatusCode::OK, record),
            };
            if status == StatusCode::CREATED {
                eprintln!(
                    "stored reviewed session {} ({} bytes)",
                    record.session_id, record.bytes
                );
            } else {
                eprintln!("reviewed session {} already exists", record.session_id);
            }
            accepted_response(status, &record)
        }
        Ok(Err(error)) => {
            eprintln!(
                "reviewed upload rejected: {} ({})",
                error.message, error.status
            );
            error_response(error.status, error.message)
        }
        Err(error) => {
            eprintln!("relay worker failed: {error}");
            error_response(StatusCode::INTERNAL_SERVER_ERROR, "the relay worker failed")
        }
    }
}

/// The browser receives only the session identity and readiness. Read links,
/// comments, webhooks, pipeline/recipe state, and summary text stay server-side.
fn accepted_response(status: StatusCode, record: &ReviewedRecord) -> Response {
    (
        status,
        Json(json!({
            "sessionId": record.session_id,
            "status": "ready",
        })),
    )
        .into_response()
}

fn process_upload(state: &AppState, bytes: &[u8]) -> Result<ReviewedOutcome, UploadError> {
    // The archive module owns ZIP path, size, and frame validation. It runs on
    // the blocking pool, never on the async reactor.
    let reviewed = reviewed_archive::inspect(bytes, &state.config)?;
    let session_id = checked_session_id(&reviewed.session_id)
        .ok_or_else(|| UploadError::bad_request("the reviewed archive has an invalid sessionId"))?;

    if let Ok(existing) = read_record(&state.config.data_dir, &session_id) {
        return Ok(ReviewedOutcome::Existing(existing));
    }

    let _in_flight = match InFlightGuard::acquire(&state.in_flight, format!("v2:{session_id}")) {
        Ok(guard) => guard,
        // A concurrent first upload owns this identity. Wait for its atomic
        // publish so the duplicate still answers with the first session.
        Err(error) if error.status == StatusCode::CONFLICT => {
            return wait_for_published_record(&state.config.data_dir, &session_id)
                .map(ReviewedOutcome::Existing)
                .ok_or(error);
        }
        Err(error) => return Err(error),
    };

    // A concurrent first upload may have published while this one waited.
    if let Ok(existing) = read_record(&state.config.data_dir, &session_id) {
        return Ok(ReviewedOutcome::Existing(existing));
    }

    let comments = normalize_comments(reviewed.comments)?;
    let record = ReviewedRecord {
        session_id: session_id.clone(),
        received_at_ms: now_ms(),
        bytes: bytes.len() as u64,
        page_title: reviewed.page_title,
        page_url: reviewed.page_url,
        duration_ms: reviewed.duration_ms,
        summary: reviewed.summary,
        frame_count: reviewed.frame_count,
    };

    let mut staging = StagingDir::create(&state.config.data_dir)?;
    write_synced(&staging.path.join(ARCHIVE_FILE_NAME), bytes)?;
    if let Some(comments) = comments.as_deref() {
        write_synced(&staging.path.join(COMMENTS_FILE_NAME), comments.as_bytes())?;
    }
    let record_json = serde_json::to_vec_pretty(&record).map_err(|error| {
        UploadError::internal(format!("could not serialize the record: {error}"))
    })?;
    write_synced(&staging.path.join(RECORD_FILE_NAME), &record_json)?;
    sync_directory(&staging.path);

    let destination = session_dir(&state.config.data_dir, &session_id);
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            UploadError::internal(format!(
                "could not create the v2 session directory: {error}"
            ))
        })?;
    }
    match fs::rename(&staging.path, &destination) {
        Ok(()) => {
            staging.disarm();
            sync_directory(destination.parent().unwrap_or(&state.config.data_dir));
            Ok(ReviewedOutcome::Created(record))
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            // Another writer won the publish race. Its complete record is the
            // first successful upload, so return it without touching its bytes.
            if let Ok(existing) = read_record(&state.config.data_dir, &session_id) {
                Ok(ReviewedOutcome::Existing(existing))
            } else {
                Err(UploadError::internal(
                    "the v2 session directory exists without a valid record",
                ))
            }
        }
        Err(error) => Err(UploadError::internal(format!(
            "could not publish the reviewed session: {error}"
        ))),
    }
}

/// Wait for the in-flight first upload to publish. The bounded wait keeps a
/// duplicate request from reporting conflict while its predecessor is merely
/// writing and fsyncing the archive.
fn wait_for_published_record(data_dir: &Path, id: &str) -> Option<ReviewedRecord> {
    for _ in 0..200 {
        if let Ok(record) = read_record(data_dir, id) {
            return Some(record);
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    None
}

fn normalize_comments(comments: Option<String>) -> Result<Option<String>, UploadError> {
    match comments {
        Some(comments) if comments.len() > MAX_COMMENTS_BYTES => Err(UploadError::unprocessable(
            format!("comments must be at most {MAX_COMMENTS_BYTES} bytes"),
        )),
        Some(comments) if comments.trim().is_empty() => Ok(None),
        other => Ok(other),
    }
}

async fn list_sessions(State(state): State<AppState>) -> Response {
    let data_dir = state.config.data_dir.clone();
    match tokio::task::spawn_blocking(move || collect_sessions(&data_dir)).await {
        Ok(Ok(sessions)) => (StatusCode::OK, Json(json!({ "sessions": sessions }))).into_response(),
        Ok(Err(message)) => error_response(StatusCode::INTERNAL_SERVER_ERROR, message),
        Err(error) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not list reviewed sessions: {error}"),
        ),
    }
}

fn collect_sessions(data_dir: &Path) -> Result<Vec<ReviewedSessionView>, String> {
    let directory = sessions_root(data_dir);
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("could not read {}: {error}", directory.display()))?;
    let mut sessions = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("could not read a v2 session: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("could not inspect a v2 session: {error}"))?;
        if !file_type.is_dir() || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Some(id) = entry.file_name().to_str().and_then(checked_session_id) else {
            continue;
        };
        match read_record(data_dir, &id) {
            Ok(record) => sessions.push(record.view()),
            Err(error) => eprintln!("could not read reviewed session {id}: {}", error.message),
        }
    }
    sessions.sort_by_key(|session| std::cmp::Reverse(session.session.received_at_ms));
    Ok(sessions)
}

async fn get_session(State(state): State<AppState>, RoutePath(id): RoutePath<String>) -> Response {
    let Some(id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    let data_dir = state.config.data_dir.clone();
    let result = tokio::task::spawn_blocking(move || {
        let record = read_record(&data_dir, &id)?;
        let comments = read_comments(&data_dir, &id);
        let frame_narration = read_frame_narration(&data_dir, &id, record.frame_count);
        Ok::<_, UploadError>((record, comments, frame_narration))
    })
    .await;
    match result {
        Ok(Ok((record, comments, frame_narration))) => (
            StatusCode::OK,
            Json(ReviewedSessionDetail {
                session: record.view(),
                comments,
                frame_narration,
            }),
        )
            .into_response(),
        Ok(Err(error)) if error.status == StatusCode::NOT_FOUND => {
            error_response(StatusCode::NOT_FOUND, "session not found")
        }
        Ok(Err(error)) => error_response(error.status, error.message),
        Err(error) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not read the reviewed session: {error}"),
        ),
    }
}

async fn get_bundle(State(state): State<AppState>, RoutePath(id): RoutePath<String>) -> Response {
    let Some(id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    let data_dir = state.config.data_dir.clone();
    let archive_id = id.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, UploadError> {
        read_record(&data_dir, &archive_id)?;
        fs::read(session_dir(&data_dir, &archive_id).join(ARCHIVE_FILE_NAME)).map_err(|error| {
            UploadError::internal(format!("could not read the reviewed archive: {error}"))
        })
    })
    .await;
    let bytes = match result {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) if error.status == StatusCode::NOT_FOUND => {
            return error_response(StatusCode::NOT_FOUND, "session not found");
        }
        Ok(Err(error)) => return error_response(error.status, error.message),
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("could not read the reviewed archive: {error}"),
            );
        }
    };
    let mut response = Body::from(bytes).into_response();
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
    if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"highlite-{id}.zip\""))
    {
        response.headers_mut().insert(CONTENT_DISPOSITION, value);
    }
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
        .headers_mut()
        .insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

async fn get_frame(
    State(state): State<AppState>,
    RoutePath((id, frame)): RoutePath<(String, String)>,
) -> Response {
    let Some(id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    if frame.is_empty() || frame.len() > 20 || !frame.bytes().all(|byte| byte.is_ascii_digit()) {
        return error_response(StatusCode::NOT_FOUND, "frame not found");
    }
    let Ok(frame_number) = frame.parse::<usize>() else {
        return error_response(StatusCode::NOT_FOUND, "frame not found");
    };
    if frame_number == 0 {
        return error_response(StatusCode::NOT_FOUND, "frame not found");
    }

    let data_dir = state.config.data_dir.clone();
    let lookup_dir = data_dir.clone();
    let lookup_id = id.clone();
    let record =
        match tokio::task::spawn_blocking(move || read_record(&lookup_dir, &lookup_id)).await {
            Ok(Ok(record)) => record,
            Ok(Err(error)) if error.status == StatusCode::NOT_FOUND => {
                return error_response(StatusCode::NOT_FOUND, "session not found");
            }
            Ok(Err(error)) => return error_response(error.status, error.message),
            Err(error) => {
                return error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("could not read the reviewed session: {error}"),
                );
            }
        };
    if frame_number > record.frame_count {
        return error_response(StatusCode::NOT_FOUND, "frame not found");
    }

    let read_id = id.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, UploadError> {
        let file = fs::File::open(session_dir(&data_dir, &read_id).join(ARCHIVE_FILE_NAME))
            .map_err(|error| {
                UploadError::internal(format!("could not open the reviewed archive: {error}"))
            })?;
        reviewed_archive::read_frame(file, frame_number)
    })
    .await;
    let bytes = match result {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(error)) => return error_response(error.status, error.message),
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("could not read the reviewed frame: {error}"),
            );
        }
    };
    if !bytes.starts_with(&PNG_SIGNATURE) {
        return error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "the stored frame is not a PNG image",
        );
    }
    let mut response = Body::from(bytes).into_response();
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("image/png"));
    response
        .headers_mut()
        .insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn read_record(data_dir: &Path, id: &str) -> Result<ReviewedRecord, UploadError> {
    let record = read_record_file(&session_dir(data_dir, id).join(RECORD_FILE_NAME))?;
    if record.session_id != id {
        return Err(UploadError::internal(
            "the stored reviewed session record does not match its directory",
        ));
    }
    Ok(record)
}

fn read_record_file(path: &Path) -> Result<ReviewedRecord, UploadError> {
    let metadata = fs::metadata(path)
        .map_err(|_| UploadError::new(StatusCode::NOT_FOUND, "session not found"))?;
    if !metadata.is_file() || metadata.len() > MAX_RECORD_BYTES {
        return Err(UploadError::internal(
            "the stored reviewed session record is invalid",
        ));
    }
    let bytes = fs::read(path)
        .map_err(|error| UploadError::internal(format!("could not read the record: {error}")))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| UploadError::internal(format!("invalid stored record: {error}")))
}

/// Comments are a relay-written file, read with the same strict bound as v1 and
/// never taken from the stored archive itself.
fn read_comments(data_dir: &Path, id: &str) -> Option<String> {
    let mut file = fs::File::open(session_dir(data_dir, id).join(COMMENTS_FILE_NAME)).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_COMMENTS_BYTES as u64 {
        return None;
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    (&mut file)
        .take(MAX_COMMENTS_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > MAX_COMMENTS_BYTES {
        return None;
    }
    let comments = String::from_utf8(bytes).ok()?;
    if comments.trim().is_empty() {
        None
    } else {
        Some(comments)
    }
}

/// Read display-only per-frame narration from the stored archive on detail.
///
/// This deliberately does not persist an index or a second artifact: the
/// uploaded ZIP remains the only source, and records written before this field
/// existed keep working because the lookup degrades to no excerpts.
fn read_frame_narration(data_dir: &Path, id: &str, frame_count: usize) -> Vec<FrameNarration> {
    let Ok(file) = fs::File::open(session_dir(data_dir, id).join(ARCHIVE_FILE_NAME)) else {
        return Vec::new();
    };
    match reviewed_archive::read_frame_narrations(file, frame_count) {
        Ok(narrations) => narrations
            .into_iter()
            .enumerate()
            .filter_map(|(index, said)| {
                said.map(|said| FrameNarration {
                    frame: index + 1,
                    said,
                })
            })
            .collect(),
        Err(error) => {
            // Narration is optional context; a corrupt optional member must not
            // turn an otherwise readable session into a failed detail request.
            eprintln!(
                "could not read reviewed frame narration for {id}: {}",
                error.message
            );
            Vec::new()
        }
    }
}

fn sessions_root(data_dir: &Path) -> PathBuf {
    data_dir.join("v2").join("sessions")
}

fn session_dir(data_dir: &Path, id: &str) -> PathBuf {
    sessions_root(data_dir).join(id)
}

fn staging_root(data_dir: &Path) -> PathBuf {
    data_dir.join("v2").join("staging")
}

struct StagingDir {
    path: PathBuf,
    armed: bool,
}

impl StagingDir {
    fn create(data_dir: &Path) -> Result<Self, UploadError> {
        let root = staging_root(data_dir);
        fs::create_dir_all(&root).map_err(|error| {
            UploadError::internal(format!("could not create v2 staging: {error}"))
        })?;
        let path = root.join(temp_name("reviewed"));
        fs::create_dir(&path).map_err(|error| {
            UploadError::internal(format!("could not create a v2 staging directory: {error}"))
        })?;
        Ok(Self { path, armed: true })
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

fn write_synced(path: &Path, bytes: &[u8]) -> Result<(), UploadError> {
    let mut file = fs::File::create(path)
        .map_err(|error| UploadError::internal(format!("could not stage a file: {error}")))?;
    file.write_all(bytes)
        .map_err(|error| UploadError::internal(format!("could not stage a file: {error}")))?;
    file.sync_all()
        .map_err(|error| UploadError::internal(format!("could not stage a file: {error}")))?;
    Ok(())
}

fn sync_directory(path: &Path) {
    #[cfg(unix)]
    {
        if let Ok(directory) = fs::File::open(path) {
            let _ = directory.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{capture_zip, read_request, request, test_app, test_config, upload_capture};
    use axum::body::Body;
    use axum::http::{Method, Request, header};
    use http_body_util::BodyExt;
    use serde_json::{Value, json};
    use std::io::{Cursor, Write};
    use tempfile::TempDir;
    use tower::ServiceExt;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    const FIXTURE: &str = include_str!("../../../fixtures/expected-bundle.json");

    /// A real 1x1 PNG so an archive validator may decode the frame.
    const PNG_1X1: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    /// Build the closed browser-compiled layout the archive validator accepts:
    /// the fixture's consistent manifest/report/analysis with reviewed frame names.
    fn reviewed_zip(session_id: &str, summary: &str, comments: Option<&str>) -> Vec<u8> {
        reviewed_zip_with_analysis(session_id, summary, comments, true, |_| {})
    }

    fn reviewed_zip_without_analysis(
        session_id: &str,
        summary: &str,
        comments: Option<&str>,
    ) -> Vec<u8> {
        reviewed_zip_with_analysis(session_id, summary, comments, false, |_| {})
    }

    fn reviewed_zip_with_analysis<F>(
        session_id: &str,
        summary: &str,
        comments: Option<&str>,
        include_analysis: bool,
        adjust_analysis: F,
    ) -> Vec<u8>
    where
        F: FnOnce(&mut Value),
    {
        let fixture: Value = serde_json::from_str(FIXTURE).expect("fixture JSON");
        let mut manifest = fixture["manifest"].clone();
        manifest["sessionId"] = json!(session_id);
        let mut report = fixture["report"].clone();
        report["sessionId"] = json!(session_id);
        let mut analysis = fixture["analysis"].clone();
        analysis["sessionId"] = json!(session_id);

        let frame_count = manifest["keyframes"]
            .as_array()
            .expect("fixture keyframes")
            .len();
        for index in 0..frame_count {
            let path = format!("frames/frame-{:02}.png", index + 1);
            manifest["keyframes"][index]["imagePath"] = json!(path);
            analysis["keyframes"][index]["imagePath"] = json!(path);
        }
        adjust_analysis(&mut analysis);

        let mut files: Vec<(String, Vec<u8>)> = vec![
            (
                "manifest.json".to_owned(),
                serde_json::to_vec_pretty(&manifest).unwrap(),
            ),
            ("summary.md".to_owned(), summary.as_bytes().to_vec()),
            (
                "web/interactions.json".to_owned(),
                serde_json::to_vec(&manifest["timeline"]).unwrap(),
            ),
            (
                "web/targets.json".to_owned(),
                serde_json::to_vec(&manifest["targets"]).unwrap(),
            ),
            (
                "web/annotations.json".to_owned(),
                serde_json::to_vec(&manifest["annotations"]).unwrap(),
            ),
            (
                "report.json".to_owned(),
                serde_json::to_vec(&report).unwrap(),
            ),
        ];
        if include_analysis {
            files.push((
                "analysis.json".to_owned(),
                serde_json::to_vec(&analysis).unwrap(),
            ));
        }
        for index in 0..frame_count {
            files.push((
                format!("frames/frame-{:02}.png", index + 1),
                PNG_1X1.to_vec(),
            ));
        }
        if let Some(comments) = comments {
            files.push(("comments.txt".to_owned(), comments.as_bytes().to_vec()));
        }

        let mut bytes = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut bytes);
            let file_options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer
                .add_directory("web/", SimpleFileOptions::default())
                .unwrap();
            writer
                .add_directory("frames/", SimpleFileOptions::default())
                .unwrap();
            for (name, contents) in files {
                writer.start_file(name, file_options).unwrap();
                writer.write_all(&contents).unwrap();
            }
            writer.finish().unwrap();
        }
        bytes.into_inner()
    }

    fn v2_upload(zip: Vec<u8>, token: &str) -> Request<Body> {
        let mut request = request(Method::POST, "/v2/sessions", Body::from(zip));
        request.headers_mut().insert(
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
        request.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/zip"),
        );
        request
    }

    fn token_request(method: Method, uri: &str, token: &str) -> Request<Body> {
        let mut request = request(method, uri, Body::empty());
        request.headers_mut().insert(
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
        request
    }

    async fn body_json(response: Response) -> Value {
        let body = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn ingest_requires_the_ingest_token_and_returns_only_session_and_status() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let zip = reviewed_zip("reviewed-auth", "summary", Some("notes"));

        let response = app
            .clone()
            .oneshot(request(
                Method::POST,
                "/v2/sessions",
                Body::from(zip.clone()),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let response = app
            .clone()
            .oneshot(v2_upload(zip.clone(), "read-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

        let response = app
            .clone()
            .oneshot(v2_upload(zip, "ingest-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(
            response
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "https://app.test"
        );
        assert!(
            response.headers().get(header::LOCATION).is_none(),
            "v2 must not return a read link to the browser"
        );
        let body = body_json(response).await;
        assert_eq!(body["sessionId"], "reviewed-auth");
        assert_eq!(body["status"], "ready");
        assert_eq!(
            body.as_object().unwrap().len(),
            2,
            "the browser response must contain only sessionId and status"
        );

        let session_dir = config.data_dir.join("v2/sessions/reviewed-auth");
        assert!(session_dir.join("bundle.zip").exists());
        assert!(session_dir.join("session.json").exists());
        assert!(session_dir.join("comments.txt").exists());
        assert!(
            !config.data_dir.join("bundles/reviewed-auth").exists(),
            "v2 must not compile a v1 bundle"
        );
        assert!(
            !config.data_dir.join("sessions/reviewed-auth.json").exists(),
            "v2 must not publish a v1 record"
        );
        assert!(
            !config.data_dir.join("downloads/reviewed-auth.zip").exists(),
            "v2 must not create a compiled download"
        );
    }

    #[tokio::test]
    async fn duplicate_ingest_is_200_and_keeps_the_first_session() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let first = reviewed_zip("reviewed-duplicate", "first summary", Some("first notes"));
        let second = reviewed_zip("reviewed-duplicate", "second summary", Some("second notes"));

        let response = app
            .clone()
            .oneshot(v2_upload(first.clone(), "ingest-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let response = app
            .clone()
            .oneshot(v2_upload(second, "ingest-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = body_json(response).await;
        assert_eq!(body["sessionId"], "reviewed-duplicate");
        assert_eq!(body["status"], "ready");

        let response = app
            .clone()
            .oneshot(token_request(
                Method::GET,
                "/v2/sessions/reviewed-duplicate",
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let detail = body_json(response).await;
        assert_eq!(detail["summary"], "first summary");
        assert_eq!(detail["comments"], "first notes");
        assert_eq!(detail["frameCount"], 4);

        let response = app
            .oneshot(token_request(
                Method::GET,
                "/v2/sessions/reviewed-duplicate/bundle.zip",
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            body.as_ref(),
            first.as_slice(),
            "a duplicate must not replace the stored original bytes"
        );
        assert!(
            config
                .data_dir
                .join("v2/sessions/reviewed-duplicate")
                .exists()
        );
    }

    #[tokio::test]
    async fn detail_returns_the_compiler_aligned_narration_for_matching_frames_only() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let response = app
            .clone()
            .oneshot(v2_upload(
                reviewed_zip("reviewed-narration", "summary", None),
                "ingest-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let detail = body_json(
            app.clone()
                .oneshot(token_request(
                    Method::GET,
                    "/v2/sessions/reviewed-narration",
                    "read-secret",
                ))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            detail["frameNarration"],
            json!([
                {
                    "frame": 1,
                    "said": "This is the filter that breaks the chart."
                },
                {
                    "frame": 2,
                    "said": "And here the retention number drops."
                },
                {
                    "frame": 3,
                    "said": "I am circling the number that moved."
                }
            ])
        );
        assert_eq!(detail["frameCount"], 4);

        let list = body_json(
            app.oneshot(token_request(Method::GET, "/v2/sessions", "read-secret"))
                .await
                .unwrap(),
        )
        .await;
        assert!(
            list["sessions"][0].get("frameNarration").is_none(),
            "per-frame narration is detail-only"
        );
    }

    #[tokio::test]
    async fn detail_keeps_old_records_without_analysis_or_aligned_text_readable() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);

        for (id, zip) in [
            (
                "reviewed-old-no-analysis",
                reviewed_zip_without_analysis("reviewed-old-no-analysis", "summary", None),
            ),
            (
                "reviewed-old-no-said",
                reviewed_zip_with_analysis(
                    "reviewed-old-no-said",
                    "summary",
                    None,
                    true,
                    |analysis| {
                        for frame in analysis["keyframes"]
                            .as_array_mut()
                            .expect("fixture analysis keyframes")
                        {
                            frame.as_object_mut().expect("frame object").remove("said");
                        }
                    },
                ),
            ),
        ] {
            let response = app
                .clone()
                .oneshot(v2_upload(zip, "ingest-secret"))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::CREATED, "{id}");

            let response = app
                .clone()
                .oneshot(token_request(
                    Method::GET,
                    &format!("/v2/sessions/{id}"),
                    "read-secret",
                ))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{id}");
            let detail = body_json(response).await;
            assert_eq!(detail["frameCount"], 4);
            assert!(
                detail.get("frameNarration").is_none(),
                "{id} must still open without narration"
            );
        }
    }

    #[tokio::test]
    async fn concurrent_duplicate_uploads_answer_with_the_first_session() {
        let temp = TempDir::new().unwrap();
        let mut config = test_config(&temp);
        config.concurrency = 2;
        let app = crate::build_app(config).expect("app should build");
        let zip = reviewed_zip("reviewed-concurrent", "summary", Some("notes"));

        let (first, second) = tokio::join!(
            app.clone().oneshot(v2_upload(zip.clone(), "ingest-secret")),
            app.clone().oneshot(v2_upload(zip, "ingest-secret")),
        );
        let mut statuses = [first.unwrap().status(), second.unwrap().status()];
        statuses.sort();
        assert_eq!(statuses, [StatusCode::OK, StatusCode::CREATED]);

        let response = app
            .oneshot(token_request(
                Method::GET,
                "/v2/sessions/reviewed-concurrent",
                "read-secret",
            ))
            .await
            .unwrap();
        let detail = body_json(response).await;
        assert_eq!(detail["frameCount"], 4);
        assert_eq!(detail["comments"], "notes");
    }

    #[tokio::test]
    async fn reads_require_a_distinct_read_token() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        assert_eq!(
            app.clone()
                .oneshot(request(Method::GET, "/v2/sessions", Body::empty()))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            app.clone()
                .oneshot(token_request(Method::GET, "/v2/sessions", "ingest-secret"))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            app.oneshot(token_request(Method::GET, "/v2/sessions", "read-secret"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn shared_tokens_stay_valid_for_v1_but_not_for_v2_reads() {
        let temp = TempDir::new().unwrap();
        let mut config = test_config(&temp);
        config.read_tokens = config.ingest_tokens.clone();
        let app = crate::build_app(config).expect("app should build");

        let response = app
            .clone()
            .oneshot(v2_upload(
                reviewed_zip("reviewed-shared-token", "summary", None),
                "ingest-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(
            app.clone()
                .oneshot(token_request(Method::GET, "/v2/sessions", "ingest-secret"))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        // The legacy v1 behavior for a shared token list is unchanged.
        assert_eq!(
            app.oneshot(token_request(Method::GET, "/v1/sessions", "ingest-secret"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn v2_list_and_detail_are_isolated_from_v1_for_the_same_id() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let id = "shared-session-id";

        let response = upload_capture(app.clone(), capture_zip(id)).await;
        assert_eq!(response.status(), StatusCode::CREATED);
        let response = app
            .clone()
            .oneshot(v2_upload(
                reviewed_zip(id, "reviewed summary", Some("reviewed notes")),
                "ingest-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let v1 = body_json(
            app.clone()
                .oneshot(read_request("/v1/sessions"))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(v1["sessions"].as_array().unwrap().len(), 1);
        assert!(v1["sessions"][0].get("source").is_none());

        let response = app
            .clone()
            .oneshot(token_request(Method::GET, "/v2/sessions", "read-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let v2 = body_json(response).await;
        let sessions = v2["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["sessionId"], id);
        assert_eq!(sessions[0]["source"], "browser-reviewed");
        assert_eq!(sessions[0]["frameCount"], 4);
        assert_eq!(sessions[0]["status"], "ready");
        assert_eq!(sessions[0]["pageTitle"], "Analytics");
        assert_eq!(sessions[0]["durationMs"], 60_000);
        assert_eq!(sessions[0]["statusUrl"], "/v2/sessions/shared-session-id");
        assert_eq!(
            sessions[0]["bundleUrl"],
            "/v2/sessions/shared-session-id/bundle.zip"
        );
        assert!(sessions[0].get("comments").is_none());
        assert!(sessions[0].get("webhook").is_none());
        assert!(sessions[0].get("error").is_none());

        let detail = body_json(
            app.clone()
                .oneshot(token_request(
                    Method::GET,
                    "/v2/sessions/shared-session-id",
                    "read-secret",
                ))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(detail["comments"], "reviewed notes");
        assert_eq!(detail["source"], "browser-reviewed");
        assert_eq!(detail["frameCount"], 4);

        // v1 never sees the v2 record's summary/comments, and v2 never serves
        // the v1 compiled bundle for the same id.
        let v1_detail = body_json(
            app.clone()
                .oneshot(read_request("/v1/sessions/shared-session-id"))
                .await
                .unwrap(),
        )
        .await;
        assert_ne!(v1_detail["summary"], "reviewed summary");
        assert!(v1_detail.get("comments").is_none());
        assert_eq!(
            app.clone()
                .oneshot(token_request(
                    Method::GET,
                    "/v2/sessions/shared-session-id/runs",
                    "read-secret",
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            app.oneshot(token_request(
                Method::GET,
                "/v1/sessions/shared-session-id/bundle.zip",
                "read-secret",
            ))
            .await
            .unwrap()
            .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn bundle_download_serves_exact_original_bytes_and_requires_read_auth() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let zip = reviewed_zip("reviewed-bytes", "summary", None);
        let response = app
            .clone()
            .oneshot(v2_upload(zip.clone(), "ingest-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        for token in ["", "ingest-secret"] {
            let mut request = request(
                Method::GET,
                "/v2/sessions/reviewed-bytes/bundle.zip",
                Body::empty(),
            );
            if !token.is_empty() {
                request.headers_mut().insert(
                    header::AUTHORIZATION,
                    HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
                );
            }
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }

        let response = app
            .oneshot(token_request(
                Method::GET,
                "/v2/sessions/reviewed-bytes/bundle.zip",
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/zip"
        );
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        assert_eq!(
            response
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .unwrap(),
            "nosniff"
        );
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(body.as_ref(), zip.as_slice());
    }

    #[tokio::test]
    async fn frames_are_one_indexed_bounded_and_served_as_verified_png() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let response = app
            .clone()
            .oneshot(v2_upload(
                reviewed_zip("reviewed-frames", "summary", None),
                "ingest-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let response = app
            .clone()
            .oneshot(token_request(
                Method::GET,
                "/v2/sessions/reviewed-frames/frames/1",
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/png"
        );
        assert_eq!(
            response
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .unwrap(),
            "nosniff"
        );
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(body.as_ref(), PNG_1X1);

        for frame in [
            "0",
            "5",
            "abc",
            "1.0",
            "-1",
            "01",
            "999999999999999999999999",
        ] {
            let response = app
                .clone()
                .oneshot(token_request(
                    Method::GET,
                    &format!("/v2/sessions/reviewed-frames/frames/{frame}"),
                    "read-secret",
                ))
                .await
                .unwrap();
            let expected = if frame == "01" {
                StatusCode::OK
            } else {
                StatusCode::NOT_FOUND
            };
            assert_eq!(response.status(), expected, "frame {frame}");
        }

        assert_eq!(
            app.clone()
                .oneshot(token_request(
                    Method::GET,
                    "/v2/sessions/reviewed-frames/frames/1",
                    "ingest-secret",
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            app.oneshot(token_request(
                Method::GET,
                "/v2/sessions/missing-session/frames/1",
                "read-secret",
            ))
            .await
            .unwrap()
            .status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn rejects_wrong_content_type_and_malformed_archives_without_publishing() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let mut request = request(Method::POST, "/v2/sessions", Body::from("not a zip"));
        request.headers_mut().insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        request
            .headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
        assert_eq!(
            app.clone().oneshot(request).await.unwrap().status(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );

        let response = app
            .clone()
            .oneshot(v2_upload(b"NOTAZIP".to_vec(), "ingest-secret"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        let response = app
            .oneshot(v2_upload(b"PK\x03\x04broken".to_vec(), "ingest-secret"))
            .await
            .unwrap();
        assert!(
            response.status().is_client_error(),
            "malformed archives must fail before publishing, got {}",
            response.status()
        );
        assert_eq!(
            fs::read_dir(config.data_dir.join("v2/sessions"))
                .unwrap()
                .count(),
            0
        );
        assert_eq!(
            fs::read_dir(config.data_dir.join("v2/staging"))
                .unwrap()
                .count(),
            0,
            "failed uploads must clean their staging directory"
        );
    }

    #[tokio::test]
    async fn host_origin_and_preflight_rules_match_the_existing_relay() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let zip = reviewed_zip("reviewed-cors", "summary", None);

        let mut origin_request = v2_upload(zip.clone(), "ingest-secret");
        origin_request.headers_mut().insert(
            header::ORIGIN,
            HeaderValue::from_static("https://evil.test"),
        );
        assert_eq!(
            app.clone().oneshot(origin_request).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );

        let mut host_request = v2_upload(zip, "ingest-secret");
        host_request
            .headers_mut()
            .insert(header::HOST, HeaderValue::from_static("evil.test"));
        assert_eq!(
            app.clone().oneshot(host_request).await.unwrap().status(),
            StatusCode::MISDIRECTED_REQUEST
        );

        let response = app
            .oneshot(request(Method::OPTIONS, "/v2/sessions", Body::empty()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            response
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "https://app.test"
        );
    }

    #[tokio::test]
    async fn blank_comments_are_omitted_and_never_listed() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let response = app
            .clone()
            .oneshot(v2_upload(
                reviewed_zip("reviewed-blank-comments", "summary", Some("  \n\t")),
                "ingest-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        assert!(
            !temp
                .path()
                .join("v2/sessions/reviewed-blank-comments/comments.txt")
                .exists()
        );

        let detail = body_json(
            app.oneshot(token_request(
                Method::GET,
                "/v2/sessions/reviewed-blank-comments",
                "read-secret",
            ))
            .await
            .unwrap(),
        )
        .await;
        assert!(detail.get("comments").is_none());
    }
}
