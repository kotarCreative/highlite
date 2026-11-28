//! Authenticated relay for Highlite capture bundles.
//!
//! The relay accepts a ZIP produced by the SDK (or an equivalent capture directory),
//! extracts it with strict path and size limits, and runs the canonical compiler.
//! It is intentionally small: the HTTP layer only routes and authenticates, while
//! all bundle work happens in blocking tasks.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Cursor, Read};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::{Body, to_bytes};
use axum::extract::{Path as RoutePath, Request, State};
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    ACCESS_CONTROL_EXPOSE_HEADERS, ACCESS_CONTROL_MAX_AGE, AUTHORIZATION, CACHE_CONTROL,
    CONTENT_DISPOSITION, CONTENT_TYPE, HOST, LOCATION, ORIGIN, VARY, WWW_AUTHENTICATE,
    X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::Bytes;
use highlite_compiler::bundle::resolve_capture_path;
use highlite_compiler::{
    BundleOptions, CommandTranscriber, CompileInput, CompileOptions, HighliteManifest,
    ParakeetCliTranscriber, Transcriber, TranscriptionRequest, compile_capture, shift_transcript,
    write_bundle,
};
use hmac::{Hmac, KeyInit, Mac};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;
use subtle::ConstantTimeEq;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::Semaphore;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

mod activity;
mod ai;
mod attachments;
mod jira;
mod opencode;
mod opencode_http;
mod opencode_recipe;
#[cfg(test)]
mod opencode_tests;
mod private_config;
pub mod providers;
mod recipe_http;
#[cfg(test)]
mod recipe_tests;
mod recipes;
mod reviewed_archive;
mod reviewed_sessions;

const MANIFEST_SCHEMA_VERSION: &str = "0.1.0";
const MAX_PATH_COMPONENTS: usize = 16;
const MAX_RUN_OUTPUT_BYTES: usize = 64 * 1024;
const DEFAULT_PIPELINE_TIMEOUT_SECONDS: u64 = 300;
/// A capture may include one optional root `comments.txt` for the session owner.
/// The relay preserves it verbatim inside the compiled bundle.
const COMMENTS_FILE_NAME: &str = "comments.txt";
const MAX_COMMENTS_BYTES: usize = 8 * 1024;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Runtime settings for the relay. Build it from CLI flags with `config_from_args`.
#[derive(Clone, Debug)]
pub struct RelayConfig {
    pub bind: String,
    pub data_dir: PathBuf,
    pub config_dir: PathBuf,
    pub ingest_tokens: Vec<String>,
    pub read_tokens: Vec<String>,
    pub allowed_hosts: Vec<String>,
    pub allowed_origins: Vec<String>,
    pub max_upload_bytes: usize,
    pub max_uncompressed_bytes: u64,
    pub max_files: usize,
    pub concurrency: usize,
    pub transcriber_command: Option<String>,
    pub parakeet: Option<NativeParakeetConfig>,
    pub language: Option<String>,
    pub keep_uploads: bool,
    pub allow_pipelines: bool,
    pub pipelines_file: Option<PathBuf>,
    pub pipeline_concurrency: usize,
    pub compile: CompileOptions,
    pub bundle: BundleOptions,
    pub webhook: Option<WebhookConfig>,
}

#[derive(Clone, Debug)]
pub struct WebhookConfig {
    pub url: String,
    pub secret: String,
    pub timeout_ms: u64,
    pub max_attempts: u32,
}

/// App-managed Parakeet install: an explicit binary, GGUF, and ffmpeg decoder.
///
/// The relay runs these paths directly through the linked compiler instead of
/// building a command string, so spaces in any path are safe. Each path is
/// optional so a partially written install cannot prevent relay startup; an
/// incomplete install records a warning on narration captures instead.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NativeParakeetConfig {
    pub binary: Option<PathBuf>,
    pub model: Option<PathBuf>,
    pub ffmpeg: Option<PathBuf>,
}

impl NativeParakeetConfig {
    fn missing_keys(&self) -> Vec<&'static str> {
        let mut missing = Vec::new();
        if self.binary.is_none() {
            missing.push("HIGHLITE_RELAY_PARAKEET_BIN");
        }
        if self.model.is_none() {
            missing.push("HIGHLITE_RELAY_PARAKEET_MODEL");
        }
        if self.ffmpeg.is_none() {
            missing.push("HIGHLITE_RELAY_FFMPEG");
        }
        missing
    }
}

impl RelayConfig {
    fn validate(&self) -> Result<(), String> {
        if self.ingest_tokens.is_empty() || self.ingest_tokens.iter().any(|token| token.is_empty())
        {
            return Err(
                "at least one non-empty HIGHLITE_RELAY_INGEST_TOKEN is required".to_owned(),
            );
        }
        if self.concurrency == 0 {
            return Err("HIGHLITE_RELAY_CONCURRENCY must be at least 1".to_owned());
        }
        if self.max_upload_bytes == 0 {
            return Err("HIGHLITE_RELAY_MAX_UPLOAD_MB must be at least 1".to_owned());
        }
        if self.max_uncompressed_bytes == 0 {
            return Err("HIGHLITE_RELAY_MAX_UNCOMPRESSED_MB must be at least 1".to_owned());
        }
        if self.max_files == 0 {
            return Err("HIGHLITE_RELAY_MAX_FILES must be at least 1".to_owned());
        }
        if self.pipeline_concurrency == 0 {
            return Err("HIGHLITE_RELAY_PIPELINE_CONCURRENCY must be at least 1".to_owned());
        }
        if self.allow_pipelines && !bind_is_loopback(&self.bind) {
            return Err(
                "HIGHLITE_RELAY_ALLOW_PIPELINES requires a loopback HIGHLITE_RELAY_BIND".to_owned(),
            );
        }
        if self.compile.max_keyframes == Some(0) {
            return Err("HIGHLITE_RELAY_MAX_KEYFRAMES must be at least 1".to_owned());
        }
        if let Some(padding) = self.compile.crop_padding_px
            && (!padding.is_finite() || padding < 0.0)
        {
            return Err("HIGHLITE_RELAY_CROP_PADDING_PX must be a non-negative number".to_owned());
        }
        if self.bundle.contact_sheet_width == 0 {
            return Err("HIGHLITE_RELAY_CONTACT_SHEET_WIDTH must be at least 1".to_owned());
        }
        if let Some(webhook) = &self.webhook {
            if webhook.secret.len() < 16 {
                return Err(
                    "HIGHLITE_RELAY_WEBHOOK_SECRET must be at least 16 characters".to_owned(),
                );
            }
            if webhook.timeout_ms == 0 {
                return Err("HIGHLITE_RELAY_WEBHOOK_TIMEOUT_SECONDS must be at least 1".to_owned());
            }
            if webhook.max_attempts == 0 {
                return Err("HIGHLITE_RELAY_WEBHOOK_ATTEMPTS must be at least 1".to_owned());
            }
            let url = reqwest::Url::parse(&webhook.url)
                .map_err(|error| format!("invalid webhook URL: {error}"))?;
            match url.scheme() {
                "https" => {}
                "http" if is_loopback_host(url.host_str().unwrap_or_default()) => {}
                "http" => {
                    return Err(
                        "webhook URLs must use https unless they target localhost".to_owned()
                    );
                }
                scheme => return Err(format!("unsupported webhook URL scheme: {scheme}")),
            }
        }
        Ok(())
    }
}

#[derive(Clone)]
struct AppState {
    config: Arc<RelayConfig>,
    compile_slots: Arc<Semaphore>,
    reviewed_slots: Arc<Semaphore>,
    run_slots: Arc<Semaphore>,
    pipelines: Arc<Vec<Pipeline>>,
    in_flight: Arc<Mutex<std::collections::HashSet<String>>>,
}

/// A trusted local command that can be run against a compiled session.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pipeline {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<PathBuf>,
    #[serde(default = "default_pipeline_timeout_seconds")]
    pub timeout_seconds: u64,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

fn default_pipeline_timeout_seconds() -> u64 {
    DEFAULT_PIPELINE_TIMEOUT_SECONDS
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PipelinesFile {
    #[serde(default)]
    pipelines: Vec<Pipeline>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PipelineRunStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineRun {
    pub run_id: String,
    pub session_id: String,
    pub pipeline: String,
    pub status: PipelineRunStatus,
    pub created_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMetadata {
    pub session_id: String,
    pub status: SessionStatus,
    pub received_at_ms: u64,
    pub bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webhook: Option<WebhookDelivery>,
    pub status_url: String,
    pub bundle_url: String,
}

/// Authenticated session detail. It flattens the stored metadata used by the
/// list and webhook payloads, then adds the optional owner-supplied comments
/// that are read from the compiled bundle.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    #[serde(flatten)]
    pub session: SessionMetadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comments: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebhookDelivery {
    pub delivery_id: String,
    pub status: WebhookStatus,
    pub attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebhookStatus {
    Pending,
    Delivered,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Ready,
    Failed,
}

#[derive(Debug)]
enum UploadOutcome {
    Created(SessionMetadata),
    Existing(SessionMetadata),
    Failed {
        metadata: SessionMetadata,
        status: StatusCode,
        message: String,
    },
}

#[derive(Debug)]
struct UploadError {
    status: StatusCode,
    message: String,
}

impl UploadError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    fn unprocessable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, message)
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

struct InFlightGuard {
    set: Arc<Mutex<std::collections::HashSet<String>>>,
    id: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = self.set.lock() {
            set.remove(&self.id);
        }
    }
}

impl InFlightGuard {
    /// Claim a namespaced identity. v1 and v2 share the same set but never the
    /// same key, so the same session id can be processed by both paths.
    fn acquire(
        set: &Arc<Mutex<std::collections::HashSet<String>>>,
        id: String,
    ) -> Result<Self, UploadError> {
        let mut guard = set
            .lock()
            .map_err(|_| UploadError::internal("the relay could not track the upload"))?;
        if !guard.insert(id.clone()) {
            return Err(UploadError::new(
                StatusCode::CONFLICT,
                "this session is already being processed",
            ));
        }
        drop(guard);
        Ok(Self {
            set: set.clone(),
            id,
        })
    }
}

struct TempCapture {
    path: PathBuf,
}

impl Drop for TempCapture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// Build the HTTP application. The returned router is fully configured and stateless
/// apart from the shared in-flight set, compile semaphore, and pipeline runs.
pub fn build_app(config: RelayConfig) -> Result<Router, String> {
    config.validate()?;
    create_data_dirs(&config.data_dir)?;
    recipes::RunStore::new(&config.data_dir).recover()?;
    opencode_recipe::OpenCodeRunStore::recover(&config.data_dir);
    let pipelines = load_pipelines(&config)?;
    if config.allow_pipelines {
        eprintln!(
            "pipelines enabled with {} configured pipeline(s)",
            pipelines.len()
        );
    }
    let state = AppState {
        compile_slots: Arc::new(Semaphore::new(config.concurrency)),
        reviewed_slots: Arc::new(Semaphore::new(config.concurrency)),
        run_slots: Arc::new(Semaphore::new(config.pipeline_concurrency)),
        pipelines: Arc::new(pipelines),
        in_flight: Arc::new(Mutex::new(std::collections::HashSet::new())),
        config: Arc::new(config),
    };
    reviewed_sessions::recover(&state.config.data_dir)?;

    let api = Router::new()
        .merge(recipe_http::routes())
        .merge(opencode_http::routes())
        .merge(activity::routes())
        .route("/v1/providers", get(list_providers))
        .route("/v1/providers/{id}", post(connect_provider))
        .route("/v1/providers/{id}/default", post(default_provider))
        .route("/v1/providers/{id}/disconnect", post(disconnect_provider))
        .route("/v1/sessions", get(list_sessions).post(ingest_session))
        .route("/v1/sessions/{id}", get(get_session))
        .route("/v1/sessions/{id}/bundle.zip", get(get_bundle))
        .route("/v1/sessions/{id}/runs", get(list_session_runs))
        .route("/v1/sessions/{id}/pipelines/{name}", post(start_pipeline))
        .route("/v1/pipelines", get(list_pipelines))
        .route("/v1/runs/{id}", get(get_run))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            require_api_token,
        ));

    let app = Router::new().route("/healthz", get(health));

    Ok(app
        .merge(api)
        .merge(reviewed_sessions::routes(state.clone()))
        .layer(middleware::from_fn_with_state(state.clone(), guard_request))
        .with_state(state))
}

fn create_data_dirs(root: &Path) -> Result<(), String> {
    for child in [
        "inbox",
        "sessions",
        "bundles",
        "downloads",
        "uploads",
        "runs",
        "v2/sessions",
        "v2/staging",
    ] {
        fs::create_dir_all(root.join(child))
            .map_err(|error| format!("could not create {}: {error}", root.join(child).display()))?;
    }
    Ok(())
}

async fn health() -> impl IntoResponse {
    Json(json!({
        "status": "ok",
        "compiler": highlite_compiler::COMPILER_NAME,
        "version": highlite_compiler::COMPILER_VERSION,
    }))
}

async fn list_providers(State(state): State<AppState>) -> Response {
    let enabled = bind_is_loopback(&state.config.bind);
    if !enabled {
        return Json(json!({ "enabled": false, "providers": [], "defaultProvider": null }))
            .into_response();
    }
    let store = providers::ProviderStore::new(state.config.config_dir.clone());
    match tokio::task::spawn_blocking(move || store.list()).await {
        Ok(Ok(list)) => Json(json!({
            "enabled": true,
            "providers": list.providers,
            "defaultProvider": list.default_provider,
        }))
        .into_response(),
        Ok(Err(error)) => error_response(StatusCode::INTERNAL_SERVER_ERROR, error),
        _ => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not load provider configuration",
        ),
    }
}

async fn connect_provider(
    State(state): State<AppState>,
    RoutePath(id): RoutePath<String>,
    request: Request,
) -> Response {
    if !bind_is_loopback(&state.config.bind) {
        return error_response(
            StatusCode::FORBIDDEN,
            "provider management requires a loopback bind",
        );
    }
    if !request
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"))
        })
    {
        return error_response(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "content type must be application/json",
        );
    }
    let bytes = match to_bytes(request.into_body(), 64 * 1024).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "provider configuration is too large",
            );
        }
    };
    let input = match serde_json::from_slice::<providers::ConnectProvider>(&bytes) {
        Ok(input) => input,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid provider configuration"),
    };
    provider_change(state, move |store| store.connect(&id, input)).await
}

async fn default_provider(
    State(state): State<AppState>,
    RoutePath(id): RoutePath<String>,
) -> Response {
    provider_change(state, move |store| store.set_default(&id)).await
}

async fn disconnect_provider(
    State(state): State<AppState>,
    RoutePath(id): RoutePath<String>,
) -> Response {
    provider_change(state, move |store| store.disconnect(&id)).await
}

async fn provider_change(
    state: AppState,
    operation: impl FnOnce(providers::ProviderStore) -> Result<providers::ProviderList, String>
    + Send
    + 'static,
) -> Response {
    if !bind_is_loopback(&state.config.bind) {
        return error_response(
            StatusCode::FORBIDDEN,
            "provider management requires a loopback bind",
        );
    }
    let store = providers::ProviderStore::new(state.config.config_dir.clone());
    match tokio::task::spawn_blocking(move || operation(store)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(error)) => error_response(StatusCode::BAD_REQUEST, error),
        Err(_) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not update provider configuration",
        ),
    }
}

async fn guard_request(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let origin = request
        .headers()
        .get(ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let host = request
        .headers()
        .get(HOST)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
        .or_else(|| {
            request
                .uri()
                .authority()
                .map(|authority| authority.as_str().to_owned())
        });
    let origin_allowed = origin
        .as_deref()
        .is_some_and(|origin| origin_is_allowed(origin, &state.config.allowed_origins));

    if origin.is_some() && !origin_allowed {
        return error_response(StatusCode::FORBIDDEN, "origin is not allowed");
    }

    if !host_is_allowed(host.as_deref(), &state.config.allowed_hosts) {
        return error_response(StatusCode::MISDIRECTED_REQUEST, "host is not allowed");
    }

    if request.method() == Method::OPTIONS {
        let mut response = StatusCode::NO_CONTENT.into_response();
        apply_cors(response.headers_mut(), origin.as_deref(), origin_allowed);
        return response;
    }

    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
        .headers_mut()
        .insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    apply_cors(response.headers_mut(), origin.as_deref(), origin_allowed);
    response
}

fn origin_is_allowed(origin: &str, allowed: &[String]) -> bool {
    allowed
        .iter()
        .any(|candidate| candidate.trim_end_matches('/').eq_ignore_ascii_case(origin))
}

fn host_is_allowed(host: Option<&str>, allowed: &[String]) -> bool {
    if allowed.is_empty() {
        return true;
    }
    let Some(host) = host else {
        return false;
    };
    allowed
        .iter()
        .any(|candidate| candidate.trim().eq_ignore_ascii_case(host.trim()))
}

fn apply_cors(headers: &mut HeaderMap, origin: Option<&str>, allowed: bool) {
    let Some(origin) = origin.filter(|_| allowed) else {
        return;
    };
    if let Ok(value) = HeaderValue::from_str(origin) {
        headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, value);
    }
    headers.insert(VARY, HeaderValue::from_static("Origin"));
    headers.insert(
        ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type"),
    );
    headers.insert(
        ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Disposition, Location"),
    );
    headers.insert(ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
}

async fn require_api_token(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let is_ingest = request.method() == Method::POST && request.uri().path() == "/v1/sessions";
    if is_ingest {
        return if bearer_is_valid(request.headers(), &state.config.ingest_tokens) {
            next.run(request).await
        } else {
            unauthorized()
        };
    }
    if state.config.read_tokens.is_empty() {
        return error_response(
            StatusCode::FORBIDDEN,
            "read access is not configured on this relay",
        );
    }
    if bearer_is_valid(request.headers(), &state.config.read_tokens) {
        next.run(request).await
    } else {
        unauthorized()
    }
}

fn bearer_is_valid(headers: &HeaderMap, tokens: &[String]) -> bool {
    bearer_token(headers).is_some_and(|token| token_matches(token, tokens))
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())?;
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("Bearer") || token.is_empty() {
        return None;
    }
    Some(token)
}

fn token_matches(token: &str, tokens: &[String]) -> bool {
    tokens.iter().fold(false, |matched, candidate| {
        matched | bool::from(token.as_bytes().ct_eq(candidate.as_bytes()))
    })
}

fn unauthorized() -> Response {
    let mut response = error_response(StatusCode::UNAUTHORIZED, "a valid bearer token is required");
    response
        .headers_mut()
        .insert(WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    response
}

fn error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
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

    let Ok(_permit) = state.compile_slots.clone().acquire_owned().await else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "the relay is shutting down",
        );
    };

    let task_state = state.clone();
    let result = tokio::task::spawn_blocking(move || process_upload(&task_state, body)).await;
    match result {
        Ok(Ok(UploadOutcome::Created(metadata))) => {
            eprintln!(
                "compiled session {} ({} bytes)",
                metadata.session_id, metadata.bytes
            );
            spawn_session_webhook(state.config.clone(), &metadata);
            if let Err(error) =
                recipes::start(state.clone(), metadata.session_id.clone(), true).await
            {
                eprintln!("could not queue automatic Jira draft: {error}");
            }
            if let Err(error) =
                opencode_recipe::start(state.clone(), metadata.session_id.clone(), true).await
            {
                eprintln!("could not queue automatic OpenCode suggestion: {error}");
            }
            let location = metadata.status_url.clone();
            let mut response = (StatusCode::CREATED, Json(metadata)).into_response();
            if let Ok(value) = HeaderValue::from_str(&location) {
                response.headers_mut().insert(LOCATION, value);
            }
            response
        }
        Ok(Ok(UploadOutcome::Existing(metadata))) => {
            eprintln!("session {} was already compiled", metadata.session_id);
            spawn_session_webhook(state.config.clone(), &metadata);
            (StatusCode::OK, Json(metadata)).into_response()
        }
        Ok(Ok(UploadOutcome::Failed {
            metadata,
            status,
            message,
        })) => {
            spawn_session_webhook(state.config.clone(), &metadata);
            eprintln!("upload rejected: {message} ({status})");
            error_response(status, message)
        }
        Ok(Err(error)) => {
            eprintln!("upload rejected: {} ({})", error.message, error.status);
            error_response(error.status, error.message)
        }
        Err(error) => {
            eprintln!("relay worker failed: {error}");
            error_response(StatusCode::INTERNAL_SERVER_ERROR, "the relay worker failed")
        }
    }
}

fn spawn_session_webhook(config: Arc<RelayConfig>, metadata: &SessionMetadata) {
    let Some(delivery) = metadata.webhook.as_ref() else {
        return;
    };
    if delivery.status != WebhookStatus::Pending || config.webhook.is_none() {
        return;
    }
    let event = match metadata.status {
        SessionStatus::Ready => "session.ready",
        SessionStatus::Failed => "session.failed",
    };
    let metadata = metadata.clone();
    tokio::spawn(async move {
        deliver_webhook(config, metadata, event).await;
    });
}

async fn list_sessions(State(state): State<AppState>) -> Response {
    let data_dir = state.config.data_dir.clone();
    match tokio::task::spawn_blocking(move || collect_sessions(&data_dir)).await {
        Ok(Ok(sessions)) => (StatusCode::OK, Json(json!({ "sessions": sessions }))).into_response(),
        Ok(Err(message)) => error_response(StatusCode::INTERNAL_SERVER_ERROR, message),
        Err(error) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not list sessions: {error}"),
        ),
    }
}

fn collect_sessions(data_dir: &Path) -> Result<Vec<SessionMetadata>, String> {
    let directory = data_dir.join("sessions");
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("could not read {}: {error}", directory.display()))?;
    let mut sessions = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("could not read a session record: {error}"))?;
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json")
            || path
                .file_name()
                .and_then(|value| value.to_str())
                .is_some_and(|name| name.starts_with('.'))
        {
            continue;
        }
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) => {
                eprintln!("could not read {}: {error}", path.display());
                continue;
            }
        };
        let mut metadata: SessionMetadata = match serde_json::from_slice(&bytes) {
            Ok(metadata) => metadata,
            Err(error) => {
                eprintln!("could not parse {}: {error}", path.display());
                continue;
            }
        };
        fill_session_details(data_dir, &mut metadata);
        sessions.push(metadata);
    }
    sessions.sort_by_key(|session| std::cmp::Reverse(session.received_at_ms));
    Ok(sessions)
}

/// Older records predate the page and duration fields; recover them from the bundle.
fn fill_session_details(data_dir: &Path, metadata: &mut SessionMetadata) {
    if metadata.page_title.is_some()
        && metadata.page_url.is_some()
        && metadata.duration_ms.is_some()
    {
        return;
    }
    let path = data_dir
        .join("bundles")
        .join(&metadata.session_id)
        .join("manifest.json");
    let Ok(bytes) = fs::read(&path) else {
        return;
    };
    let Ok(manifest) = serde_json::from_slice::<Value>(&bytes) else {
        return;
    };
    if metadata.page_title.is_none() {
        metadata.page_title = manifest["page"]["title"].as_str().map(str::to_owned);
    }
    if metadata.page_url.is_none() {
        metadata.page_url = manifest["page"]["initialUrl"].as_str().map(str::to_owned);
    }
    if metadata.duration_ms.is_none() {
        metadata.duration_ms = manifest["durationMs"].as_u64();
    }
}

async fn get_session(State(state): State<AppState>, RoutePath(id): RoutePath<String>) -> Response {
    let Some(id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    match read_metadata(&state.config.data_dir, &id) {
        Ok(metadata) => {
            let comments = if metadata.status == SessionStatus::Ready {
                read_bundle_comments(&state.config.data_dir, &id)
            } else {
                None
            };
            (
                StatusCode::OK,
                Json(SessionDetail {
                    session: metadata,
                    comments,
                }),
            )
                .into_response()
        }
        Err(_) => error_response(StatusCode::NOT_FOUND, "session not found"),
    }
}

/// Read owner comments only when they are a relay-written bundle file.
///
/// A historical capture may have referenced a media artifact whose basename is
/// `comments.txt`. That media is not owner comments, so the compiled manifest is
/// checked first and the file is read with the same bound used at ingest.
fn read_bundle_comments(data_dir: &Path, session_id: &str) -> Option<String> {
    let bundle_dir = data_dir.join("bundles").join(session_id);
    match bundle_manifest_uses_comments_name(&bundle_dir) {
        Some(false) => {}
        // A missing or unparseable compiled manifest is not provenance for a
        // relay-written comments file, so never expose it.
        Some(true) | None => return None,
    }
    let path = bundle_dir.join(COMMENTS_FILE_NAME);
    let mut file = fs::File::open(path).ok()?;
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

/// Detect historical media that the compiler copied into the bundle root under
/// the reserved comments name. Only manifest-referenced artifacts and keyframes
/// are considered; other bundle text cannot shadow the owner comments.
///
/// `None` means the compiled manifest is unavailable or unreadable, which is
/// also not provenance for a comments file. `Some(true)` means historical media
/// owns the reserved name.
fn bundle_manifest_uses_comments_name(bundle_dir: &Path) -> Option<bool> {
    const MAX_INSPECTED_MANIFEST_BYTES: u64 = 8 * 1024 * 1024;
    let mut file = fs::File::open(bundle_dir.join("manifest.json")).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_INSPECTED_MANIFEST_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    (&mut file)
        .take(MAX_INSPECTED_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_INSPECTED_MANIFEST_BYTES {
        return None;
    }
    let manifest = serde_json::from_slice::<Value>(&bytes).ok()?;
    let media_names = manifest["artifacts"]
        .as_object()
        .into_iter()
        .flat_map(|artifacts| artifacts.values())
        .chain(
            manifest["keyframes"]
                .as_array()
                .into_iter()
                .flat_map(|keyframes| keyframes.iter())
                .map(|keyframe| &keyframe["imagePath"]),
        );
    Some(
        media_names
            .filter_map(Value::as_str)
            .filter_map(|path| Path::new(path).file_name())
            .any(|name| name.eq_ignore_ascii_case(COMMENTS_FILE_NAME)),
    )
}

async fn get_bundle(State(state): State<AppState>, RoutePath(id): RoutePath<String>) -> Response {
    let Some(id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    let path = state
        .config
        .data_dir
        .join("downloads")
        .join(format!("{id}.zip"));
    let bytes = match tokio::fs::read(&path).await {
        Ok(bytes) => bytes,
        Err(_) => return error_response(StatusCode::NOT_FOUND, "bundle not found"),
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
}

async fn list_pipelines(State(state): State<AppState>) -> Response {
    let pipelines: Vec<Value> = state
        .pipelines
        .iter()
        .map(|pipeline| {
            json!({
                "name": pipeline.name,
                "description": pipeline.description,
                "timeoutSeconds": pipeline.timeout_seconds,
            })
        })
        .collect();
    Json(json!({
        "enabled": state.config.allow_pipelines,
        "pipelines": pipelines,
    }))
    .into_response()
}

async fn start_pipeline(
    State(state): State<AppState>,
    RoutePath((id, name)): RoutePath<(String, String)>,
) -> Response {
    let Some(session_id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    let metadata = match read_metadata(&state.config.data_dir, &session_id) {
        Ok(metadata) => metadata,
        Err(_) => return error_response(StatusCode::NOT_FOUND, "session not found"),
    };
    if metadata.status != SessionStatus::Ready {
        return error_response(StatusCode::CONFLICT, "session is not ready");
    }
    let Some(pipeline) = state
        .pipelines
        .iter()
        .find(|pipeline| pipeline.name == name)
        .cloned()
    else {
        return error_response(StatusCode::NOT_FOUND, "pipeline not found");
    };
    let bundle_dir = state.config.data_dir.join("bundles").join(&session_id);
    if !bundle_dir.is_dir() {
        return error_response(StatusCode::CONFLICT, "the session bundle is missing");
    }

    let run = PipelineRun {
        run_id: temp_name("run"),
        session_id: session_id.clone(),
        pipeline: pipeline.name.clone(),
        status: PipelineRunStatus::Queued,
        created_at_ms: now_ms(),
        finished_at_ms: None,
        exit_code: None,
        stdout: None,
        stderr: None,
        error: None,
    };
    if let Err(error) = write_run(&state.config.data_dir, &run) {
        return error_response(error.status, error.message);
    }

    let location = format!("/v1/runs/{}", run.run_id);
    let task_state = state.clone();
    let task_run = run.clone();
    tokio::spawn(async move {
        execute_run(task_state, task_run, pipeline).await;
    });

    let mut response = (StatusCode::ACCEPTED, Json(run)).into_response();
    if let Ok(value) = HeaderValue::from_str(&location) {
        response.headers_mut().insert(LOCATION, value);
    }
    response
}

async fn get_run(State(state): State<AppState>, RoutePath(id): RoutePath<String>) -> Response {
    let Some(id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "run not found");
    };
    match read_run(&state.config.data_dir, &id) {
        Ok(run) => (StatusCode::OK, Json(run)).into_response(),
        Err(_) => error_response(StatusCode::NOT_FOUND, "run not found"),
    }
}

async fn list_session_runs(
    State(state): State<AppState>,
    RoutePath(id): RoutePath<String>,
) -> Response {
    let Some(session_id) = checked_session_id(&id) else {
        return error_response(StatusCode::NOT_FOUND, "session not found");
    };
    let data_dir = state.config.data_dir.clone();
    match tokio::task::spawn_blocking(move || collect_runs(&data_dir, Some(&session_id))).await {
        Ok(runs) => (StatusCode::OK, Json(json!({ "runs": runs }))).into_response(),
        Err(error) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not list runs: {error}"),
        ),
    }
}

async fn execute_run(state: AppState, mut run: PipelineRun, pipeline: Pipeline) {
    let Ok(_permit) = state.run_slots.clone().acquire_owned().await else {
        run.status = PipelineRunStatus::Failed;
        run.finished_at_ms = Some(now_ms());
        run.error = Some("the relay is shutting down".to_owned());
        persist_run(&state.config.data_dir, &run);
        return;
    };

    run.status = PipelineRunStatus::Running;
    persist_run(&state.config.data_dir, &run);

    let outcome = run_command(&state, &pipeline, &run).await;
    run.status = outcome.status;
    run.finished_at_ms = Some(now_ms());
    run.exit_code = outcome.exit_code;
    run.stdout = Some(outcome.stdout);
    run.stderr = Some(outcome.stderr);
    run.error = outcome.error;
    persist_run(&state.config.data_dir, &run);
}

fn persist_run(data_dir: &Path, run: &PipelineRun) {
    if let Err(error) = write_run(data_dir, run) {
        eprintln!("could not persist run {}: {}", run.run_id, error.message);
    }
}

struct CommandOutcome {
    status: PipelineRunStatus,
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
    error: Option<String>,
}

async fn run_command(state: &AppState, pipeline: &Pipeline, run: &PipelineRun) -> CommandOutcome {
    let data_dir = absolute_path(&state.config.data_dir);
    let bundle_dir = data_dir.join("bundles").join(&run.session_id);
    let cwd = pipeline
        .cwd
        .as_ref()
        .map(|cwd| absolute_path(cwd))
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."));

    let mut command = shell_command(&pipeline.command);
    command
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("HIGHLITE_SESSION_ID", &run.session_id)
        .env("HIGHLITE_RUN_ID", &run.run_id)
        .env("HIGHLITE_BUNDLE_DIR", &bundle_dir)
        .env(
            "HIGHLITE_BUNDLE_ZIP",
            data_dir
                .join("downloads")
                .join(format!("{}.zip", run.session_id)),
        )
        .env("HIGHLITE_SUMMARY_PATH", bundle_dir.join("summary.md"))
        .env("HIGHLITE_MANIFEST_PATH", bundle_dir.join("manifest.json"))
        .env("HIGHLITE_BUNDLE_JSON", bundle_dir.join("bundle.json"))
        .env("HIGHLITE_REPORT_JSON", bundle_dir.join("report.json"))
        .env("HIGHLITE_SCRAWL_JSON", bundle_dir.join("scrawl.json"))
        .env("HIGHLITE_ANALYSIS_JSON", bundle_dir.join("analysis.json"));
    for (name, value) in &pipeline.env {
        command.env(name, value);
    }
    for name in [
        "HIGHLITE_RELAY_INGEST_TOKEN",
        "HIGHLITE_RELAY_READ_TOKEN",
        "HIGHLITE_RELAY_WEBHOOK_SECRET",
    ] {
        command.env_remove(name);
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return CommandOutcome {
                status: PipelineRunStatus::Failed,
                exit_code: None,
                stdout: String::new(),
                stderr: String::new(),
                error: Some(format!("could not start the pipeline command: {error}")),
            };
        }
    };
    let stdout_task = tokio::spawn(read_stream(child.stdout.take()));
    let stderr_task = tokio::spawn(read_stream(child.stderr.take()));

    let mut error = None;
    let exit_status =
        match tokio::time::timeout(Duration::from_secs(pipeline.timeout_seconds), child.wait())
            .await
        {
            Ok(Ok(status)) => Some(status),
            Ok(Err(wait_error)) => {
                error = Some(format!(
                    "could not wait for the pipeline command: {wait_error}"
                ));
                None
            }
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                error = Some(format!(
                    "pipeline timed out after {} second(s)",
                    pipeline.timeout_seconds
                ));
                None
            }
        };

    let stdout = truncate_output(stdout_task.await.unwrap_or_default());
    let stderr = truncate_output(stderr_task.await.unwrap_or_default());
    let exit_code = exit_status.and_then(|status| status.code());
    let succeeded = error.is_none() && exit_status.is_some_and(|status| status.success());

    CommandOutcome {
        status: if succeeded {
            PipelineRunStatus::Succeeded
        } else {
            PipelineRunStatus::Failed
        },
        exit_code,
        stdout,
        stderr,
        error,
    }
}

async fn read_stream<R>(reader: Option<R>) -> Vec<u8>
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut bytes = Vec::new();
    if let Some(mut reader) = reader {
        let _ = reader.read_to_end(&mut bytes).await;
    }
    bytes
}

fn truncate_output(bytes: Vec<u8>) -> String {
    if bytes.len() <= MAX_RUN_OUTPUT_BYTES {
        return String::from_utf8_lossy(&bytes).into_owned();
    }
    let mut output = String::from_utf8_lossy(&bytes[..MAX_RUN_OUTPUT_BYTES]).into_owned();
    output.push_str("\n… output truncated");
    output
}

fn shell_command(script: &str) -> Command {
    #[cfg(windows)]
    {
        let mut command = Command::new("cmd");
        command.arg("/C").arg(script);
        command
    }
    #[cfg(not(windows))]
    {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(script);
        command
    }
}

fn absolute_path(path: &Path) -> PathBuf {
    if path.is_absolute() {
        return path.to_owned();
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(path))
        .unwrap_or_else(|_| path.to_owned())
}

fn write_run(data_dir: &Path, run: &PipelineRun) -> Result<(), UploadError> {
    let directory = data_dir.join("runs");
    let path = directory.join(format!("{}.json", run.run_id));
    let temporary = directory.join(format!(".{}.json.tmp", run.run_id));
    let json = serde_json::to_vec_pretty(run)
        .map_err(|error| UploadError::internal(format!("could not serialize the run: {error}")))?;
    fs::write(&temporary, json)
        .map_err(|error| UploadError::internal(format!("could not write the run: {error}")))?;
    fs::rename(&temporary, &path)
        .map_err(|error| UploadError::internal(format!("could not store the run: {error}")))?;
    Ok(())
}

fn read_run(data_dir: &Path, id: &str) -> Result<PipelineRun, UploadError> {
    let path = data_dir.join("runs").join(format!("{id}.json"));
    let bytes =
        fs::read(&path).map_err(|_| UploadError::new(StatusCode::NOT_FOUND, "run not found"))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| UploadError::internal(format!("invalid stored run: {error}")))
}

fn collect_runs(data_dir: &Path, session_id: Option<&str>) -> Vec<PipelineRun> {
    let directory = data_dir.join("runs");
    let Ok(entries) = fs::read_dir(&directory) else {
        return Vec::new();
    };
    let mut runs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json")
            || path
                .file_name()
                .and_then(|value| value.to_str())
                .is_some_and(|name| name.starts_with('.'))
        {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Ok(run) = serde_json::from_slice::<PipelineRun>(&bytes) else {
            continue;
        };
        if session_id.is_none_or(|id| run.session_id == id) {
            runs.push(run);
        }
    }
    runs.sort_by_key(|run| std::cmp::Reverse(run.created_at_ms));
    runs
}

fn process_upload(state: &AppState, bytes: Bytes) -> Result<UploadOutcome, UploadError> {
    let (capture, manifest, comments) = extract_capture(&state.config, &bytes)?;
    let session_id = manifest.session_id.clone();

    if let Ok(existing) = read_metadata(&state.config.data_dir, &session_id)
        && existing.status == SessionStatus::Ready
    {
        return Ok(UploadOutcome::Existing(existing));
    }

    let _in_flight = match state.in_flight.lock() {
        Ok(mut set) => {
            if !set.insert(session_id.clone()) {
                return Err(UploadError::new(
                    StatusCode::CONFLICT,
                    "this session is already being processed",
                ));
            }
            InFlightGuard {
                set: state.in_flight.clone(),
                id: session_id.clone(),
            }
        }
        Err(_) => {
            return Err(UploadError::internal(
                "the relay could not track the upload",
            ));
        }
    };

    if state.config.keep_uploads {
        let raw_path = state
            .config
            .data_dir
            .join("uploads")
            .join(format!("{session_id}.zip"));
        fs::write(&raw_path, &bytes).map_err(|error| {
            UploadError::internal(format!("could not retain the uploaded archive: {error}"))
        })?;
    }

    let received_at_ms = now_ms();
    let bundle_dir = state.config.data_dir.join("bundles").join(&session_id);
    let download_path = state
        .config
        .data_dir
        .join("downloads")
        .join(format!("{session_id}.zip"));
    let _ = fs::remove_dir_all(&bundle_dir);
    let _ = fs::remove_file(&download_path);

    match compile_upload(
        state,
        &manifest,
        &capture.path,
        &bundle_dir,
        &download_path,
        comments.as_deref(),
    ) {
        Ok(summary) => {
            let metadata = SessionMetadata {
                session_id: session_id.clone(),
                status: SessionStatus::Ready,
                received_at_ms,
                bytes: bytes.len() as u64,
                page_title: Some(manifest.page.title.clone()),
                page_url: Some(manifest.page.initial_url.clone()),
                duration_ms: Some(manifest.duration_ms),
                summary: Some(summary),
                error: None,
                webhook: new_webhook_delivery(&state.config),
                status_url: format!("/v1/sessions/{session_id}"),
                bundle_url: format!("/v1/sessions/{session_id}/bundle.zip"),
            };
            write_metadata(&state.config.data_dir, &metadata)?;
            Ok(UploadOutcome::Created(metadata))
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&bundle_dir);
            let _ = fs::remove_file(&download_path);
            let metadata = SessionMetadata {
                session_id: session_id.clone(),
                status: SessionStatus::Failed,
                received_at_ms,
                bytes: bytes.len() as u64,
                page_title: Some(manifest.page.title.clone()),
                page_url: Some(manifest.page.initial_url.clone()),
                duration_ms: Some(manifest.duration_ms),
                summary: None,
                error: Some(error.message.clone()),
                webhook: new_webhook_delivery(&state.config),
                status_url: format!("/v1/sessions/{session_id}"),
                bundle_url: format!("/v1/sessions/{session_id}/bundle.zip"),
            };
            let _ = write_metadata(&state.config.data_dir, &metadata);
            Ok(UploadOutcome::Failed {
                metadata,
                status: error.status,
                message: error.message,
            })
        }
    }
}

fn new_webhook_delivery(config: &RelayConfig) -> Option<WebhookDelivery> {
    config.webhook.as_ref().map(|_| WebhookDelivery {
        delivery_id: temp_name("webhook"),
        status: WebhookStatus::Pending,
        attempts: 0,
        last_error: None,
        delivered_at_ms: None,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebhookPayload<'a> {
    event: &'a str,
    delivery_id: &'a str,
    occurred_at_ms: u64,
    session_id: &'a str,
    session: &'a SessionMetadata,
}

async fn deliver_webhook(config: Arc<RelayConfig>, metadata: SessionMetadata, event: &'static str) {
    let Some(webhook) = config.webhook.as_ref() else {
        return;
    };
    let Some(mut delivery) = metadata.webhook.clone() else {
        return;
    };
    if delivery.status != WebhookStatus::Pending {
        return;
    }
    let mut session = metadata.clone();
    session.webhook = None;
    let payload = WebhookPayload {
        event,
        delivery_id: &delivery.delivery_id,
        occurred_at_ms: now_ms(),
        session_id: &metadata.session_id,
        session: &session,
    };
    let body = match serde_json::to_vec(&payload) {
        Ok(body) => body,
        Err(error) => {
            eprintln!(
                "webhook payload for {} failed: {error}",
                metadata.session_id
            );
            return;
        }
    };
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(webhook.timeout_ms))
        .redirect(Policy::none())
        .user_agent(format!("highlite-relay/{}", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            eprintln!("webhook client for {} failed: {error}", metadata.session_id);
            return;
        }
    };

    let mut metadata = metadata;
    if delivery.attempts >= webhook.max_attempts {
        delivery.status = WebhookStatus::Failed;
        delivery.last_error = Some("webhook delivery attempts exhausted".to_owned());
        persist_webhook(&config.data_dir, &mut metadata, &delivery);
        return;
    }

    loop {
        let timestamp = (now_ms() / 1000).to_string();
        let signature = webhook_signature(&webhook.secret, &timestamp, &body);
        delivery.attempts += 1;
        persist_webhook(&config.data_dir, &mut metadata, &delivery);

        let retryable = match client
            .post(&webhook.url)
            .header(CONTENT_TYPE, "application/json")
            .header("X-Highlite-Event", event)
            .header("X-Highlite-Delivery", &delivery.delivery_id)
            .header("X-Highlite-Timestamp", &timestamp)
            .header("X-Highlite-Signature", format!("sha256={signature}"))
            .body(body.clone())
            .send()
            .await
        {
            Ok(response) if response.status().is_success() => {
                delivery.status = WebhookStatus::Delivered;
                delivery.delivered_at_ms = Some(now_ms());
                delivery.last_error = None;
                persist_webhook(&config.data_dir, &mut metadata, &delivery);
                eprintln!(
                    "webhook for {} delivered on attempt {}",
                    metadata.session_id, delivery.attempts
                );
                return;
            }
            Ok(response) => {
                let status = response.status();
                delivery.last_error = Some(format!("webhook returned HTTP {status}"));
                status == StatusCode::REQUEST_TIMEOUT
                    || status == StatusCode::TOO_MANY_REQUESTS
                    || status.is_server_error()
            }
            Err(error) => {
                delivery.last_error = Some(error.to_string());
                true
            }
        };

        if !retryable || delivery.attempts >= webhook.max_attempts {
            delivery.status = WebhookStatus::Failed;
            persist_webhook(&config.data_dir, &mut metadata, &delivery);
            eprintln!(
                "webhook for {} failed after {} attempt(s): {}",
                metadata.session_id,
                delivery.attempts,
                delivery.last_error.as_deref().unwrap_or("unknown error")
            );
            return;
        }

        persist_webhook(&config.data_dir, &mut metadata, &delivery);
        tokio::time::sleep(retry_delay(delivery.attempts)).await;
    }
}

fn persist_webhook(data_dir: &Path, metadata: &mut SessionMetadata, delivery: &WebhookDelivery) {
    metadata.webhook = Some(delivery.clone());
    if let Err(error) = write_metadata(data_dir, metadata) {
        eprintln!(
            "could not persist webhook state for {}: {}",
            metadata.session_id, error.message
        );
    }
}

fn retry_delay(attempt: u32) -> Duration {
    let factor = 1u64 << attempt.saturating_sub(1).min(4);
    Duration::from_millis(500 * factor)
}

fn webhook_signature(secret: &str, timestamp: &str, body: &[u8]) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(timestamp.as_bytes());
    mac.update(b".");
    mac.update(body);
    hex_lower(&mac.finalize().into_bytes())
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

/// Retry webhook deliveries that were still pending when the relay stopped.
pub async fn resume_pending_webhooks(config: RelayConfig) -> Result<usize, String> {
    if config.webhook.is_none() {
        return Ok(0);
    }
    let directory = config.data_dir.join("sessions");
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("could not read {}: {error}", directory.display()))?;
    let config = Arc::new(config);
    let mut resumed = 0usize;
    for entry in entries {
        let entry = entry.map_err(|error| format!("could not read a session record: {error}"))?;
        if entry.path().extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let bytes = match fs::read(entry.path()) {
            Ok(bytes) => bytes,
            Err(error) => {
                eprintln!(
                    "could not read pending webhook metadata {}: {error}",
                    entry.path().display()
                );
                continue;
            }
        };
        let metadata: SessionMetadata = match serde_json::from_slice(&bytes) {
            Ok(metadata) => metadata,
            Err(error) => {
                eprintln!(
                    "could not parse pending webhook metadata {}: {error}",
                    entry.path().display()
                );
                continue;
            }
        };
        if !metadata
            .webhook
            .as_ref()
            .is_some_and(|delivery| delivery.status == WebhookStatus::Pending)
        {
            continue;
        }
        let event = match metadata.status {
            SessionStatus::Ready => "session.ready",
            SessionStatus::Failed => "session.failed",
        };
        let config = config.clone();
        tokio::spawn(async move {
            deliver_webhook(config, metadata, event).await;
        });
        resumed += 1;
    }
    Ok(resumed)
}

fn compile_upload(
    state: &AppState,
    manifest: &HighliteManifest,
    capture_dir: &Path,
    bundle_dir: &Path,
    download_path: &Path,
    comments: Option<&str>,
) -> Result<String, UploadError> {
    let mut manifest = manifest.clone();
    if manifest.transcript.is_empty()
        && let Some(audio) = manifest.artifacts.audio.as_deref()
    {
        let audio_path = resolve_capture_path(capture_dir, audio)
            .map_err(|error| UploadError::unprocessable(error.to_string()))?;
        match transcribe_audio(&state.config, &audio_path)? {
            TranscriptionOutcome::Transcript(segments) => {
                manifest.transcript = shift_transcript(
                    segments,
                    manifest.audio_offset_ms.unwrap_or(0),
                    manifest.duration_ms,
                );
            }
            TranscriptionOutcome::Warning(warning) => {
                push_unique_warning(&mut manifest.capture_warnings, &warning);
            }
        }
    }

    let input = CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: Some(state.config.compile.clone()),
    };
    let mut compiled = compile_capture(&input);
    let written = write_bundle(&mut compiled, capture_dir, bundle_dir, &state.config.bundle)
        .map_err(|error| UploadError::unprocessable(error.to_string()))?;
    write_bundle_comments(bundle_dir, comments)?;
    zip_directory(bundle_dir, download_path).map_err(|error| {
        UploadError::internal(format!("could not package the compiled bundle: {error}"))
    })?;
    Ok(written.summary)
}

/// Reserve the root `comments.txt` name only when the owner supplied comments.
///
/// The compiler copies manifest-referenced audio/video into the bundle root using
/// the artifact basename. A capture whose media basename matches `comments.txt`
/// (in any case) would collide with the relay-written comments. Reject that only
/// when comments are present so historical captures with such media, but no
/// comments, still compile and download unchanged.
fn write_bundle_comments(bundle_dir: &Path, comments: Option<&str>) -> Result<(), UploadError> {
    let Some(comments) = comments else {
        return Ok(());
    };
    let entries = fs::read_dir(bundle_dir).map_err(|error| {
        UploadError::internal(format!("could not inspect the compiled bundle: {error}"))
    })?;
    for entry in entries {
        let entry = entry.map_err(|error| {
            UploadError::internal(format!("could not inspect the compiled bundle: {error}"))
        })?;
        if entry
            .file_name()
            .to_str()
            .is_some_and(|name| name.eq_ignore_ascii_case(COMMENTS_FILE_NAME))
        {
            return Err(UploadError::unprocessable(
                "the capture uses the reserved bundle file name comments.txt",
            ));
        }
    }
    fs::write(bundle_dir.join(COMMENTS_FILE_NAME), comments.as_bytes()).map_err(|error| {
        UploadError::internal(format!("could not store the session comments: {error}"))
    })?;
    Ok(())
}

enum TranscriptionOutcome {
    Transcript(Vec<highlite_compiler::TranscriptSegment>),
    Warning(String),
}

fn transcribe_audio(
    config: &RelayConfig,
    audio_path: &Path,
) -> Result<TranscriptionOutcome, UploadError> {
    // An explicit command is the operator's choice and keeps its existing
    // failure behavior: a broken command fails the upload with a clear error.
    if let Some(command) = config.transcriber_command.as_deref() {
        let transcriber = CommandTranscriber::new(command)
            .map_err(|error| UploadError::unprocessable(error.to_string()))?;
        let segments = transcriber
            .transcribe(&TranscriptionRequest {
                audio_path,
                language: config.language.as_deref(),
            })
            .map_err(|error| UploadError::unprocessable(error.to_string()))?;
        return Ok(TranscriptionOutcome::Transcript(segments));
    }

    // App-managed native Parakeet is best-effort: a missing download or a
    // runtime failure must not lose the capture. Record a warning and continue.
    if let Some(parakeet) = config.parakeet.as_ref() {
        let (Some(binary), Some(model), Some(ffmpeg)) =
            (&parakeet.binary, &parakeet.model, &parakeet.ffmpeg)
        else {
            let missing = parakeet.missing_keys();
            return Ok(TranscriptionOutcome::Warning(format!(
                "Narration was not transcribed because the built-in Parakeet configuration is \
                 incomplete; missing {}. The capture and audio were kept.",
                missing.join(", ")
            )));
        };

        let Some(transcriber) = ParakeetCliTranscriber::detect_with_ffmpeg(
            Some(model),
            Some(binary),
            Some(ffmpeg),
            config.language.as_deref(),
        ) else {
            return Ok(TranscriptionOutcome::Warning(
                "Narration was not transcribed because the built-in Parakeet paths could not be \
                 resolved. The capture and audio were kept."
                    .to_owned(),
            ));
        };
        return match transcriber.transcribe(&TranscriptionRequest {
            audio_path,
            language: config.language.as_deref(),
        }) {
            Ok(segments) => Ok(TranscriptionOutcome::Transcript(segments)),
            Err(error) => Ok(TranscriptionOutcome::Warning(format!(
                "Narration was not transcribed because the built-in Parakeet transcriber failed. \
                 {error} The capture and audio were kept."
            ))),
        };
    }

    Ok(TranscriptionOutcome::Warning(
        "Narration was not transcribed by the relay.".to_owned(),
    ))
}

fn push_unique_warning(warnings: &mut Vec<String>, message: &str) {
    if !warnings.iter().any(|warning| warning == message) {
        warnings.push(message.to_owned());
    }
}

fn extract_capture(
    config: &RelayConfig,
    bytes: &[u8],
) -> Result<(TempCapture, HighliteManifest, Option<String>), UploadError> {
    let path = config.data_dir.join("inbox").join(temp_name("capture"));
    fs::create_dir_all(&path)
        .map_err(|error| UploadError::internal(format!("could not create inbox: {error}")))?;
    let capture = TempCapture { path };

    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|error| UploadError::bad_request(format!("invalid ZIP archive: {error}")))?;
    if archive.len() > config.max_files.saturating_mul(2).saturating_add(1024) {
        return Err(UploadError::bad_request("the archive has too many entries"));
    }
    let mut files = 0usize;
    let mut extracted = 0u64;
    let mut comments_entry: Option<PathBuf> = None;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| UploadError::bad_request(format!("invalid ZIP entry: {error}")))?;
        if entry.is_dir() {
            continue;
        }
        files += 1;
        if files > config.max_files {
            return Err(UploadError::bad_request("the archive has too many files"));
        }
        let Some(relative) = entry.enclosed_name() else {
            return Err(UploadError::bad_request(
                "the archive contains an unsafe file path",
            ));
        };
        if !safe_relative_path(&relative) {
            return Err(UploadError::bad_request(
                "the archive contains an unsafe file path",
            ));
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(UploadError::bad_request(
                "the archive contains a symbolic link",
            ));
        }
        if is_root_comments_path(&relative) {
            if comments_entry.is_some() {
                return Err(UploadError::bad_request(
                    "the archive must contain at most one comments.txt",
                ));
            }
            comments_entry = Some(relative.clone());
        }
        let remaining = config.max_uncompressed_bytes.saturating_sub(extracted);
        if remaining == 0 {
            return Err(UploadError::bad_request(
                "the archive exceeds the uncompressed size limit",
            ));
        }

        let destination = capture.path.join(&relative);
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                UploadError::internal(format!("could not create extraction directory: {error}"))
            })?;
        }
        let mut output = fs::File::create(&destination).map_err(|error| {
            UploadError::internal(format!("could not write an extracted file: {error}"))
        })?;
        let copied = io::copy(
            &mut (&mut entry).take(remaining.saturating_add(1)),
            &mut output,
        )
        .map_err(|error| {
            UploadError::internal(format!("could not extract an archive entry: {error}"))
        })?;
        if copied > remaining {
            return Err(UploadError::bad_request(
                "the archive exceeds the uncompressed size limit",
            ));
        }
        extracted = extracted.saturating_add(copied);
    }

    let manifest_path = capture.path.join("manifest.json");
    let manifest_bytes = fs::read(&manifest_path).map_err(|_| {
        UploadError::bad_request("the archive must contain a manifest.json at its root")
    })?;
    let manifest: HighliteManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| UploadError::bad_request(format!("invalid manifest.json: {error}")))?;
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION {
        return Err(UploadError::unprocessable(format!(
            "unsupported manifest schema version {}",
            manifest.schema_version
        )));
    }
    checked_session_id(&manifest.session_id)
        .ok_or_else(|| UploadError::bad_request("manifest.json has an invalid sessionId"))?;
    let comments = match comments_entry {
        Some(relative) => read_capture_comments(&capture.path.join(relative))?,
        None => None,
    };
    Ok((capture, manifest, comments))
}

fn is_root_comments_path(path: &Path) -> bool {
    path.components().count() == 1
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(COMMENTS_FILE_NAME))
}

fn read_capture_comments(path: &Path) -> Result<Option<String>, UploadError> {
    let mut file = fs::File::open(path).map_err(|error| {
        UploadError::internal(format!("could not inspect the session comments: {error}"))
    })?;
    let metadata = file.metadata().map_err(|error| {
        UploadError::internal(format!("could not inspect the session comments: {error}"))
    })?;
    if !metadata.is_file() {
        return Err(UploadError::unprocessable(
            "comments.txt must be a regular file",
        ));
    }
    if metadata.len() > MAX_COMMENTS_BYTES as u64 {
        return Err(UploadError::unprocessable(
            "comments.txt must be at most 8192 bytes",
        ));
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    (&mut file)
        .take(MAX_COMMENTS_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| {
            UploadError::internal(format!("could not read the session comments: {error}"))
        })?;
    if bytes.len() > MAX_COMMENTS_BYTES {
        return Err(UploadError::unprocessable(
            "comments.txt must be at most 8192 bytes",
        ));
    }
    let comments = String::from_utf8(bytes)
        .map_err(|_| UploadError::unprocessable("comments.txt must be valid UTF-8"))?;
    if comments.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(comments))
    }
}

fn safe_relative_path(path: &Path) -> bool {
    let mut components = 0usize;
    for component in path.components() {
        components += 1;
        if components > MAX_PATH_COMPONENTS || !matches!(component, Component::Normal(_)) {
            return false;
        }
    }
    components > 0
}

fn checked_session_id(id: &str) -> Option<String> {
    let mut chars = id.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphanumeric() || id.len() > 128 {
        return None;
    }
    if id
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
        && !id.contains("..")
    {
        Some(id.to_owned())
    } else {
        None
    }
}

fn temp_name(prefix: &str) -> String {
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{}-{counter}", std::process::id(), now_ms())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn write_metadata(data_dir: &Path, metadata: &SessionMetadata) -> Result<(), UploadError> {
    let directory = data_dir.join("sessions");
    let path = directory.join(format!("{}.json", metadata.session_id));
    let temporary = directory.join(format!(".{}.json.tmp", metadata.session_id));
    let json = serde_json::to_vec_pretty(metadata)
        .map_err(|error| UploadError::internal(format!("could not serialize metadata: {error}")))?;
    fs::write(&temporary, json)
        .map_err(|error| UploadError::internal(format!("could not write metadata: {error}")))?;
    fs::rename(&temporary, &path)
        .map_err(|error| UploadError::internal(format!("could not store metadata: {error}")))?;
    Ok(())
}

fn read_metadata(data_dir: &Path, id: &str) -> Result<SessionMetadata, UploadError> {
    let path = data_dir.join("sessions").join(format!("{id}.json"));
    let bytes = fs::read(&path)
        .map_err(|_| UploadError::new(StatusCode::NOT_FOUND, "session not found"))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| UploadError::internal(format!("invalid stored metadata: {error}")))
}

fn zip_directory(directory: &Path, destination: &Path) -> io::Result<()> {
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = fs::File::create(destination)?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    add_directory(&mut writer, directory, directory, options)?;
    writer.finish()?;
    Ok(())
}

fn add_directory(
    writer: &mut ZipWriter<fs::File>,
    root: &Path,
    directory: &Path,
    options: SimpleFileOptions,
) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            add_directory(writer, root, &path, options)?;
        } else if file_type.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|_| io::Error::other("bundle file escaped its directory"))?;
            let name = relative.to_string_lossy().replace('\\', "/");
            writer.start_file(name, options)?;
            let mut source = fs::File::open(&path)?;
            io::copy(&mut source, writer)?;
        }
    }
    Ok(())
}

fn load_pipelines(config: &RelayConfig) -> Result<Vec<Pipeline>, String> {
    if !config.allow_pipelines {
        return Ok(Vec::new());
    }
    let path = config
        .pipelines_file
        .clone()
        .unwrap_or_else(|| config.data_dir.join("pipelines.json"));
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            eprintln!(
                "note: pipelines are enabled but {} does not exist; no pipelines are available.",
                path.display()
            );
            return Ok(Vec::new());
        }
        Err(error) => {
            return Err(format!("could not read {}: {error}", path.display()));
        }
    };
    let file: PipelinesFile = serde_json::from_slice(&bytes)
        .map_err(|error| format!("invalid pipelines file {}: {error}", path.display()))?;
    let mut seen = std::collections::HashSet::new();
    for pipeline in &file.pipelines {
        validate_pipeline(pipeline)?;
        if !seen.insert(pipeline.name.as_str()) {
            return Err(format!(
                "duplicate pipeline name {:?} in {}",
                pipeline.name,
                path.display()
            ));
        }
    }
    Ok(file.pipelines)
}

fn validate_pipeline(pipeline: &Pipeline) -> Result<(), String> {
    let name = pipeline.name.as_str();
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err(
            "pipeline names must be 1-64 characters using letters, digits, '-' or '_'".to_owned(),
        );
    }
    if pipeline.command.trim().is_empty() {
        return Err(format!("pipeline {:?} has an empty command", pipeline.name));
    }
    if pipeline.timeout_seconds == 0 {
        return Err(format!(
            "pipeline {:?} must use a timeout of at least 1 second",
            pipeline.name
        ));
    }
    Ok(())
}

fn bind_is_loopback(bind: &str) -> bool {
    let host = if let Some(rest) = bind.strip_prefix('[') {
        rest.split(']').next().unwrap_or_default()
    } else {
        bind.rsplit_once(':').map(|(host, _)| host).unwrap_or(bind)
    };
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// Parse relay CLI arguments into a validated configuration.
pub fn config_from_args(args: &[String]) -> Result<RelayConfig, String> {
    let mut env_files: Vec<PathBuf> = Vec::new();
    let mut bind_override: Option<String> = None;
    let mut data_dir_override: Option<PathBuf> = None;
    let mut config_dir_override: Option<PathBuf> = None;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--env-file" => {
                index += 1;
                let path = args
                    .get(index)
                    .ok_or_else(|| "--env-file needs a value".to_owned())?;
                env_files.push(PathBuf::from(path));
            }
            "--bind" => {
                index += 1;
                bind_override = Some(
                    args.get(index)
                        .cloned()
                        .ok_or_else(|| "--bind needs a value".to_owned())?,
                );
            }
            "--data-dir" => {
                index += 1;
                data_dir_override = Some(PathBuf::from(
                    args.get(index)
                        .cloned()
                        .ok_or_else(|| "--data-dir needs a value".to_owned())?,
                ));
            }
            "--config-dir" => {
                index += 1;
                config_dir_override = Some(PathBuf::from(
                    args.get(index).ok_or("--config-dir needs a value")?,
                ));
            }
            flag if flag.starts_with('-') => {
                return Err(format!(
                    "unknown option: {flag}; put relay settings in an env file and pass --env-file"
                ));
            }
            argument => return Err(format!("unexpected argument: {argument}")),
        }
        index += 1;
    }

    if env_files.is_empty()
        && let Ok(path) = std::env::var("HIGHLITE_RELAY_ENV_FILE")
        && !path.trim().is_empty()
    {
        env_files.push(PathBuf::from(path));
    }
    let mut values = load_env_files(&env_files)?;
    for (name, value) in std::env::vars() {
        if name.starts_with("HIGHLITE_RELAY_")
            || name == "HIGHLITE_ASR_COMMAND"
            || name == "HIGHLITE_CONFIG_DIR"
        {
            values.insert(name, value);
        }
    }
    if let Some(path) = config_dir_override {
        values.insert(
            "HIGHLITE_CONFIG_DIR".to_owned(),
            path.to_str()
                .ok_or("config directory must be valid UTF-8")?
                .to_owned(),
        );
    }
    config_from_values(values, bind_override, data_dir_override)
}

fn config_from_values(
    values: HashMap<String, String>,
    bind_override: Option<String>,
    data_dir_override: Option<PathBuf>,
) -> Result<RelayConfig, String> {
    let lookup = |name: &str| values.get(name).cloned();
    let bind = bind_override
        .or_else(|| lookup("HIGHLITE_RELAY_BIND"))
        .unwrap_or_else(|| "127.0.0.1:8787".to_owned());
    let data_dir = data_dir_override.unwrap_or_else(|| {
        PathBuf::from(
            lookup("HIGHLITE_RELAY_DATA_DIR").unwrap_or_else(|| "./highlite-relay-data".to_owned()),
        )
    });
    let max_upload_mb = env_number(
        lookup("HIGHLITE_RELAY_MAX_UPLOAD_MB"),
        "HIGHLITE_RELAY_MAX_UPLOAD_MB",
        64,
    )?;
    let max_uncompressed_mb = env_number(
        lookup("HIGHLITE_RELAY_MAX_UNCOMPRESSED_MB"),
        "HIGHLITE_RELAY_MAX_UNCOMPRESSED_MB",
        256,
    )?;
    let max_files = env_number(
        lookup("HIGHLITE_RELAY_MAX_FILES"),
        "HIGHLITE_RELAY_MAX_FILES",
        2_000,
    )?;
    let concurrency = env_number(
        lookup("HIGHLITE_RELAY_CONCURRENCY"),
        "HIGHLITE_RELAY_CONCURRENCY",
        2,
    )?;
    let webhook_timeout_seconds = env_number(
        lookup("HIGHLITE_RELAY_WEBHOOK_TIMEOUT_SECONDS"),
        "HIGHLITE_RELAY_WEBHOOK_TIMEOUT_SECONDS",
        5,
    )?;
    let webhook_attempts = env_number(
        lookup("HIGHLITE_RELAY_WEBHOOK_ATTEMPTS"),
        "HIGHLITE_RELAY_WEBHOOK_ATTEMPTS",
        3,
    )?;
    let keep_uploads = env_bool(
        lookup("HIGHLITE_RELAY_KEEP_UPLOADS"),
        "HIGHLITE_RELAY_KEEP_UPLOADS",
        false,
    )?;
    let allow_pipelines = env_bool(
        lookup("HIGHLITE_RELAY_ALLOW_PIPELINES"),
        "HIGHLITE_RELAY_ALLOW_PIPELINES",
        false,
    )?;
    let pipelines_file = lookup("HIGHLITE_RELAY_PIPELINES_FILE")
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from);
    let pipeline_concurrency = env_number(
        lookup("HIGHLITE_RELAY_PIPELINE_CONCURRENCY"),
        "HIGHLITE_RELAY_PIPELINE_CONCURRENCY",
        2,
    )?;
    let transcriber_command = lookup("HIGHLITE_RELAY_TRANSCRIBER_COMMAND")
        .filter(|value| !value.trim().is_empty())
        .or_else(|| lookup("HIGHLITE_ASR_COMMAND").filter(|value| !value.trim().is_empty()));
    // An explicit command always wins. Only inspect the native keys when no
    // command is set, so a stale or partial app-managed install cannot block a
    // deliberately configured ASR command.
    let parakeet = if transcriber_command.is_some() {
        None
    } else {
        native_parakeet_config(
            lookup("HIGHLITE_RELAY_PARAKEET_BIN"),
            lookup("HIGHLITE_RELAY_PARAKEET_MODEL"),
            lookup("HIGHLITE_RELAY_FFMPEG"),
        )
    };
    let compile = CompileOptions {
        max_keyframes: env_optional_u32(
            lookup("HIGHLITE_RELAY_MAX_KEYFRAMES"),
            "HIGHLITE_RELAY_MAX_KEYFRAMES",
        )?,
        min_gap_ms: env_optional_number(
            lookup("HIGHLITE_RELAY_MIN_GAP_MS"),
            "HIGHLITE_RELAY_MIN_GAP_MS",
        )?,
        clause_gap_ms: env_optional_number(
            lookup("HIGHLITE_RELAY_CLAUSE_GAP_MS"),
            "HIGHLITE_RELAY_CLAUSE_GAP_MS",
        )?,
        crop_padding_px: env_optional_float(
            lookup("HIGHLITE_RELAY_CROP_PADDING_PX"),
            "HIGHLITE_RELAY_CROP_PADDING_PX",
        )?,
        crop: env_optional_bool(lookup("HIGHLITE_RELAY_CROP"), "HIGHLITE_RELAY_CROP")?,
        coverage: env_optional_bool(lookup("HIGHLITE_RELAY_COVERAGE"), "HIGHLITE_RELAY_COVERAGE")?,
        speech_cues: env_optional_bool(
            lookup("HIGHLITE_RELAY_SPEECH_CUES"),
            "HIGHLITE_RELAY_SPEECH_CUES",
        )?,
        cue_window_ms: env_optional_number(
            lookup("HIGHLITE_RELAY_CUE_WINDOW_MS"),
            "HIGHLITE_RELAY_CUE_WINDOW_MS",
        )?,
        compiled_at: None,
    };
    let bundle = BundleOptions {
        annotations: env_bool(
            lookup("HIGHLITE_RELAY_BURN_ANNOTATIONS"),
            "HIGHLITE_RELAY_BURN_ANNOTATIONS",
            true,
        )?,
        contact_sheet: env_bool(
            lookup("HIGHLITE_RELAY_CONTACT_SHEET"),
            "HIGHLITE_RELAY_CONTACT_SHEET",
            true,
        )?,
        contact_sheet_width: env_u32(
            lookup("HIGHLITE_RELAY_CONTACT_SHEET_WIDTH"),
            "HIGHLITE_RELAY_CONTACT_SHEET_WIDTH",
            1600,
        )?,
    };

    let mut config = RelayConfig {
        bind,
        data_dir,
        config_dir: providers::config_dir(lookup("HIGHLITE_CONFIG_DIR").map(PathBuf::from))?,
        ingest_tokens: split_list(lookup("HIGHLITE_RELAY_INGEST_TOKEN")),
        read_tokens: split_list(lookup("HIGHLITE_RELAY_READ_TOKEN")),
        allowed_hosts: split_list(lookup("HIGHLITE_RELAY_ALLOWED_HOSTS")),
        allowed_origins: split_list(lookup("HIGHLITE_RELAY_ALLOWED_ORIGINS")),
        max_upload_bytes: usize::try_from(max_upload_mb)
            .unwrap_or(usize::MAX)
            .saturating_mul(1024 * 1024),
        max_uncompressed_bytes: max_uncompressed_mb.saturating_mul(1024 * 1024),
        max_files: usize::try_from(max_files).unwrap_or(usize::MAX),
        concurrency: usize::try_from(concurrency).unwrap_or(usize::MAX),
        transcriber_command,
        parakeet,
        language: lookup("HIGHLITE_RELAY_LANGUAGE"),
        keep_uploads,
        allow_pipelines,
        pipelines_file,
        pipeline_concurrency: usize::try_from(pipeline_concurrency).unwrap_or(usize::MAX),
        compile,
        bundle,
        webhook: None,
    };
    config.allowed_hosts = normalize_list(config.allowed_hosts);
    config.allowed_origins = normalize_list(config.allowed_origins);
    if config.allowed_hosts.is_empty() {
        config.allowed_hosts = default_hosts_from_bind(&config.bind);
    }
    config.webhook = build_webhook_config(
        lookup("HIGHLITE_RELAY_WEBHOOK_URL"),
        lookup("HIGHLITE_RELAY_WEBHOOK_SECRET"),
        webhook_timeout_seconds,
        u32::try_from(webhook_attempts).unwrap_or(u32::MAX),
    )?;
    config.validate()?;
    Ok(config)
}

fn load_env_files(paths: &[PathBuf]) -> Result<HashMap<String, String>, String> {
    let mut values = HashMap::new();
    for path in paths {
        let entries = dotenvy::from_path_iter(path)
            .map_err(|error| format!("could not read env file {}: {error}", path.display()))?;
        for entry in entries {
            let (name, value) =
                entry.map_err(|error| format!("invalid env file {}: {error}", path.display()))?;
            values.insert(name, value);
        }
    }
    Ok(values)
}

fn split_list(value: Option<String>) -> Vec<String> {
    value
        .map(|value| {
            value
                .split(',')
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Preserve the configured path verbatim so spaces are not lost. Whitespace-only
/// values count as unset; surrounding spaces are kept because they are valid in
/// a filesystem path.
fn env_path(value: Option<String>) -> Option<PathBuf> {
    value
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

fn native_parakeet_config(
    binary: Option<String>,
    model: Option<String>,
    ffmpeg: Option<String>,
) -> Option<NativeParakeetConfig> {
    let config = NativeParakeetConfig {
        binary: env_path(binary),
        model: env_path(model),
        ffmpeg: env_path(ffmpeg),
    };
    if config.binary.is_none() && config.model.is_none() && config.ffmpeg.is_none() {
        None
    } else {
        // Keep every configured value, even when the set is incomplete. The
        // caller warns only when a narration capture actually needs the
        // backend, so a hand-edited partial install cannot block startup.
        Some(config)
    }
}

fn env_number(value: Option<String>, name: &str, default: u64) -> Result<u64, String> {
    match value {
        Some(value) => value
            .trim()
            .parse()
            .map_err(|_| format!("{name} must be a number")),
        None => Ok(default),
    }
}

fn env_bool(value: Option<String>, name: &str, default: bool) -> Result<bool, String> {
    let Some(value) = value else {
        return Ok(default);
    };
    match value.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(format!("{name} must be true or false")),
    }
}

fn env_optional_bool(value: Option<String>, name: &str) -> Result<Option<bool>, String> {
    match value {
        Some(value) if !value.trim().is_empty() => env_bool(Some(value), name, false).map(Some),
        _ => Ok(None),
    }
}

fn env_optional_number(value: Option<String>, name: &str) -> Result<Option<u64>, String> {
    match value {
        Some(value) if !value.trim().is_empty() => value
            .trim()
            .parse()
            .map(Some)
            .map_err(|_| format!("{name} must be a number")),
        _ => Ok(None),
    }
}

fn env_optional_float(value: Option<String>, name: &str) -> Result<Option<f64>, String> {
    match value {
        Some(value) if !value.trim().is_empty() => {
            let parsed: f64 = value
                .trim()
                .parse()
                .map_err(|_| format!("{name} must be a number"))?;
            if !parsed.is_finite() {
                return Err(format!("{name} must be a finite number"));
            }
            Ok(Some(parsed))
        }
        _ => Ok(None),
    }
}

fn env_optional_u32(value: Option<String>, name: &str) -> Result<Option<u32>, String> {
    env_optional_number(value, name)?
        .map(|value| {
            u32::try_from(value)
                .map_err(|_| format!("{name} must fit in an unsigned 32-bit integer"))
        })
        .transpose()
}

fn env_u32(value: Option<String>, name: &str, default: u32) -> Result<u32, String> {
    env_optional_u32(value, name)?.map_or(Ok(default), Ok)
}

fn build_webhook_config(
    url: Option<String>,
    secret: Option<String>,
    timeout_seconds: u64,
    attempts: u32,
) -> Result<Option<WebhookConfig>, String> {
    let (url, secret) = match (url, secret) {
        (None, None) => return Ok(None),
        (Some(_), None) => {
            return Err(
                "HIGHLITE_RELAY_WEBHOOK_URL requires HIGHLITE_RELAY_WEBHOOK_SECRET".to_owned(),
            );
        }
        (None, Some(_)) => {
            return Err(
                "HIGHLITE_RELAY_WEBHOOK_SECRET requires HIGHLITE_RELAY_WEBHOOK_URL".to_owned(),
            );
        }
        (Some(url), Some(secret)) => (url, secret),
    };
    if secret.len() < 16 {
        return Err("HIGHLITE_RELAY_WEBHOOK_SECRET must be at least 16 characters".to_owned());
    }
    if timeout_seconds == 0 {
        return Err("HIGHLITE_RELAY_WEBHOOK_TIMEOUT_SECONDS must be at least 1".to_owned());
    }
    if attempts == 0 {
        return Err("HIGHLITE_RELAY_WEBHOOK_ATTEMPTS must be at least 1".to_owned());
    }
    let parsed =
        reqwest::Url::parse(&url).map_err(|error| format!("invalid webhook URL: {error}"))?;
    match parsed.scheme() {
        "https" => {}
        "http" if is_loopback_host(parsed.host_str().unwrap_or_default()) => {}
        "http" => {
            return Err("webhook URLs must use https unless they target localhost".to_owned());
        }
        scheme => return Err(format!("unsupported webhook URL scheme: {scheme}")),
    }
    Ok(Some(WebhookConfig {
        url,
        secret,
        timeout_ms: timeout_seconds.saturating_mul(1000),
        max_attempts: attempts,
    }))
}

fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1"
}

fn normalize_list(values: Vec<String>) -> Vec<String> {
    values
        .into_iter()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .collect()
}

fn default_hosts_from_bind(bind: &str) -> Vec<String> {
    if !bind.starts_with("0.0.0.0") && !bind.starts_with("[::]") {
        return vec![bind.to_owned()];
    }
    Vec::new()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, header};
    use http_body_util::BodyExt;
    use std::io::Write;
    use tempfile::TempDir;
    use tower::ServiceExt;

    pub(crate) fn minimal_manifest(session_id: &str) -> HighliteManifest {
        serde_json::from_value(json!({
            "schemaVersion": "0.1.0",
            "sessionId": session_id,
            "createdAt": "2026-10-22T00:00:00Z",
            "page": { "initialUrl": "https://example.com/", "title": "Example" },
            "viewport": { "x": 0, "y": 0, "width": 1280, "height": 800 },
            "durationMs": 4000,
            "timeline": [],
            "targets": [],
            "annotations": [],
            "transcript": [],
            "keyframes": [],
            "artifacts": {},
            "captureWarnings": []
        }))
        .expect("test manifest should deserialize")
    }

    pub(super) fn capture_zip(session_id: &str) -> Vec<u8> {
        zip_capture_manifest(&minimal_manifest(session_id), &[])
    }

    pub(crate) fn zip_capture_manifest(
        manifest: &HighliteManifest,
        files: &[(&str, &[u8])],
    ) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut bytes);
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer.start_file("manifest.json", options).unwrap();
            writer
                .write_all(serde_json::to_string(manifest).unwrap().as_bytes())
                .unwrap();
            for (name, contents) in files {
                writer.start_file(*name, options).unwrap();
                writer.write_all(contents).unwrap();
            }
            writer.finish().unwrap();
        }
        bytes.into_inner()
    }

    fn capture_zip_with_files(session_id: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
        zip_capture_manifest(&minimal_manifest(session_id), files)
    }

    pub(super) fn capture_zip_with_video(session_id: &str, video: &[u8]) -> Vec<u8> {
        let mut manifest = minimal_manifest(session_id);
        manifest.artifacts.video = Some("recording.mp4".to_owned());
        zip_capture_manifest(&manifest, &[("recording.mp4", video)])
    }

    pub(super) fn capture_zip_with_audio(session_id: &str, audio: &[u8]) -> Vec<u8> {
        let mut manifest = minimal_manifest(session_id);
        manifest.artifacts.audio = Some("audio.wav".to_owned());
        manifest.audio_offset_ms = Some(250);
        zip_capture_manifest(&manifest, &[("audio.wav", audio)])
    }

    #[cfg(unix)]
    fn write_executable(path: &Path, contents: &str) {
        use std::os::unix::fs::PermissionsExt;

        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).unwrap();
    }

    pub(crate) async fn upload_capture(app: Router, zip: Vec<u8>) -> Response {
        let mut upload = request(Method::POST, "/v1/sessions", Body::from(zip));
        upload.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        upload
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
        app.oneshot(upload).await.unwrap()
    }

    pub(crate) fn read_request(uri: &str) -> Request<Body> {
        let mut request = request(Method::GET, uri, Body::empty());
        request.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer read-secret"),
        );
        request
    }

    fn zip_entry(bytes: &[u8], name: &str) -> Option<Vec<u8>> {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("valid ZIP");
        let mut entry = archive.by_name(name).ok()?;
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).expect("read ZIP entry");
        Some(contents)
    }

    fn bundle_manifest(config: &RelayConfig, session_id: &str) -> Value {
        let bytes = fs::read(
            config
                .data_dir
                .join("bundles")
                .join(session_id)
                .join("manifest.json"),
        )
        .expect("compiled manifest should exist");
        serde_json::from_slice(&bytes).expect("compiled manifest should be JSON")
    }

    pub(super) fn test_config(temp: &TempDir) -> RelayConfig {
        RelayConfig {
            bind: "127.0.0.1:0".to_owned(),
            data_dir: temp.path().to_path_buf(),
            config_dir: temp.path().join("config"),
            ingest_tokens: vec!["ingest-secret".to_owned()],
            read_tokens: vec!["read-secret".to_owned()],
            allowed_hosts: vec!["relay.test".to_owned()],
            allowed_origins: vec!["https://app.test".to_owned()],
            max_upload_bytes: 1024 * 1024,
            max_uncompressed_bytes: 4 * 1024 * 1024,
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

    pub(crate) fn test_app(temp: &TempDir) -> (Router, RelayConfig) {
        let config = test_config(temp);
        let app = build_app(config.clone()).expect("app should build");
        (app, config)
    }

    pub(super) fn request(method: Method, uri: &str, body: Body) -> Request<Body> {
        Request::builder()
            .method(method)
            .uri(uri)
            .header(HOST, "relay.test")
            .header(ORIGIN, "https://app.test")
            .body(body)
            .unwrap()
    }

    #[tokio::test]
    async fn requires_ingest_token() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let response = app
            .oneshot(request(Method::POST, "/v1/sessions", Body::empty()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    fn provider_request(method: Method, path: &str, input: Value, token: &str) -> Request<Body> {
        let mut request = request(
            method,
            path,
            Body::from(serde_json::to_vec(&input).unwrap()),
        );
        request
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        request.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
        request
    }

    #[tokio::test]
    async fn provider_http_and_local_configuration_share_a_redacted_store() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let input = json!({ "kind": "openai", "model": "test-model", "apiKey": "private-api-key" });
        for token in ["", "ingest-secret"] {
            let response = app
                .clone()
                .oneshot(provider_request(
                    Method::POST,
                    "/v1/providers/work",
                    input.clone(),
                    token,
                ))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        let response = app
            .clone()
            .oneshot(provider_request(
                Method::POST,
                "/v1/providers/work",
                input,
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert!(!String::from_utf8_lossy(&body).contains("private-api-key"));
        let list: providers::ProviderList = serde_json::from_slice(&body).unwrap();
        assert_eq!(list.default_provider.as_deref(), Some("work"));
        assert!(list.providers[0].has_api_key);
        let store = providers::ProviderStore::new(config.config_dir.clone());
        assert!(store.list().unwrap().providers[0].has_api_key);
        store
            .connect(
                "local",
                providers::ConnectProvider {
                    kind: providers::ProviderKind::OpenaiCompatible,
                    model: "local-model".to_owned(),
                    base_url: Some("http://localhost:11434/v1".to_owned()),
                    api_key: None,
                    clear_api_key: false,
                    make_default: true,
                },
            )
            .unwrap();
        let response = app
            .clone()
            .oneshot(provider_request(
                Method::GET,
                "/v1/providers",
                Value::Null,
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CACHE_CONTROL], "no-store");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["defaultProvider"], "local");
        assert_eq!(body["providers"].as_array().unwrap().len(), 2);
        let response = app
            .clone()
            .oneshot(provider_request(
                Method::POST,
                "/v1/providers/work/default",
                Value::Null,
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            store.list().unwrap().default_provider.as_deref(),
            Some("work")
        );
        let response = app
            .oneshot(provider_request(
                Method::POST,
                "/v1/providers/work/disconnect",
                Value::Null,
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(store.list().unwrap().default_provider.is_none());
        assert!(
            !fs::read_to_string(config.config_dir.join("providers.json"))
                .unwrap()
                .contains("private-api-key")
        );
        assert!(!config.data_dir.join("providers.json").exists());
    }

    #[tokio::test]
    async fn provider_management_is_local_only_and_redacts_invalid_input() {
        let temp = TempDir::new().unwrap();
        let (app, mut config) = test_app(&temp);
        let response = app
            .oneshot(provider_request(
                Method::POST,
                "/v1/providers/work",
                json!({"apiKey": "never-echo-this-secret", "kind": "invalid"}),
                "read-secret",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert!(!String::from_utf8_lossy(&body).contains("never-echo"));
        config.bind = "0.0.0.0:8787".to_owned();
        let app = build_app(config.clone()).unwrap();
        for path in [
            "/v1/providers/work",
            "/v1/providers/work/default",
            "/v1/providers/work/disconnect",
        ] {
            let response = app
                .clone()
                .oneshot(provider_request(
                    Method::POST,
                    path,
                    json!({"kind": "openai", "model": "test", "apiKey": "secret"}),
                    "read-secret",
                ))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
        }
        let response = app
            .oneshot(provider_request(
                Method::GET,
                "/v1/providers",
                Value::Null,
                "read-secret",
            ))
            .await
            .unwrap();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["enabled"], false);
        assert!(!config.config_dir.exists());
    }

    #[tokio::test]
    async fn rejects_unknown_origin_and_host() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);

        let mut bad_origin = request(Method::POST, "/v1/sessions", Body::empty());
        bad_origin
            .headers_mut()
            .insert(ORIGIN, HeaderValue::from_static("https://evil.test"));
        let response = app.clone().oneshot(bad_origin).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let mut bad_host = request(Method::POST, "/v1/sessions", Body::empty());
        bad_host
            .headers_mut()
            .insert(HOST, HeaderValue::from_static("evil.test"));
        let response = app.oneshot(bad_host).await.unwrap();
        assert_eq!(response.status(), StatusCode::MISDIRECTED_REQUEST);
    }

    #[tokio::test]
    async fn accepts_and_compiles_a_minimal_capture() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let mut upload = request(
            Method::POST,
            "/v1/sessions",
            Body::from(capture_zip("session-1")),
        );
        upload.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        upload
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));

        let response = app.clone().oneshot(upload).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let metadata: SessionMetadata = serde_json::from_slice(&body).unwrap();
        assert_eq!(metadata.session_id, "session-1");
        assert_eq!(metadata.status, SessionStatus::Ready);
        assert!(metadata.summary.is_some());
        assert!(
            config
                .data_dir
                .join("downloads")
                .join("session-1.zip")
                .is_file()
        );

        let mut status = request(Method::GET, "/v1/sessions/session-1", Body::empty());
        status.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer read-secret"),
        );
        let response = app.clone().oneshot(status).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let mut bundle = request(
            Method::GET,
            "/v1/sessions/session-1/bundle.zip",
            Body::empty(),
        );
        bundle.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer read-secret"),
        );
        let response = app.oneshot(bundle).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/zip"
        );
    }

    #[tokio::test]
    async fn exposes_root_comments_only_in_authenticated_detail_and_bundle() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let comments = "Primary action: click Save\nFollow-up: verify the saved state.\n";
        let response = upload_capture(
            app.clone(),
            capture_zip_with_files("session-comments", &[("comments.txt", comments.as_bytes())]),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let body = response.into_body().collect().await.unwrap().to_bytes();
        let ingest: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(ingest["sessionId"], "session-comments");
        assert!(
            ingest.get("comments").is_none(),
            "the ingest response must not expose comments"
        );

        let stored: Value = serde_json::from_slice(
            &fs::read(config.data_dir.join("sessions/session-comments.json")).unwrap(),
        )
        .unwrap();
        assert!(
            stored.get("comments").is_none(),
            "the session record must not expose comments to lists or webhooks"
        );

        let response = app
            .clone()
            .oneshot(read_request("/v1/sessions"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let list: Value = serde_json::from_slice(&body).unwrap();
        assert!(
            list["sessions"][0].get("comments").is_none(),
            "the session list must not expose comments"
        );

        // The read token is required: an ingest token cannot read session detail.
        let mut ingest_detail =
            request(Method::GET, "/v1/sessions/session-comments", Body::empty());
        ingest_detail.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        assert_eq!(
            app.clone().oneshot(ingest_detail).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );

        let response = app
            .clone()
            .oneshot(read_request("/v1/sessions/session-comments"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detail["sessionId"], "session-comments");
        assert_eq!(detail["comments"], comments);

        let response = app
            .oneshot(read_request("/v1/sessions/session-comments/bundle.zip"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            zip_entry(&body, "comments.txt").expect("comments.txt in the bundle"),
            comments.as_bytes()
        );
    }

    #[tokio::test]
    async fn omits_blank_comments_from_detail_and_bundle() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        for (session_id, comments) in [
            ("session-empty-comments", b"".as_slice()),
            ("session-whitespace-comments", b" \n\t\r\n".as_slice()),
        ] {
            let response = upload_capture(
                app.clone(),
                capture_zip_with_files(session_id, &[("comments.txt", comments)]),
            )
            .await;
            assert_eq!(response.status(), StatusCode::CREATED);

            let response = app
                .clone()
                .oneshot(read_request(&format!("/v1/sessions/{session_id}")))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let detail: Value = serde_json::from_slice(&body).unwrap();
            assert!(
                detail.get("comments").is_none(),
                "blank comments must not appear in detail"
            );

            let response = app
                .clone()
                .oneshot(read_request(&format!(
                    "/v1/sessions/{session_id}/bundle.zip"
                )))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            assert!(
                zip_entry(&body, "comments.txt").is_none(),
                "blank comments must not produce a bundle file"
            );
            assert!(
                !config
                    .data_dir
                    .join("bundles")
                    .join(session_id)
                    .join("comments.txt")
                    .exists()
            );
        }
    }

    #[tokio::test]
    async fn enforces_comments_size_and_encoding_limits() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);

        let largest = "a".repeat(MAX_COMMENTS_BYTES);
        let response = upload_capture(
            app.clone(),
            capture_zip_with_files(
                "session-comments-boundary",
                &[("comments.txt", largest.as_bytes())],
            ),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        let response = app
            .clone()
            .oneshot(read_request("/v1/sessions/session-comments-boundary"))
            .await
            .unwrap();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            detail["comments"].as_str().unwrap().len(),
            MAX_COMMENTS_BYTES
        );

        let oversized = "a".repeat(MAX_COMMENTS_BYTES + 1);
        let response = upload_capture(
            app.clone(),
            capture_zip_with_files(
                "session-comments-oversized",
                &[("comments.txt", oversized.as_bytes())],
            ),
        )
        .await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);

        let response = upload_capture(
            app.clone(),
            capture_zip_with_files(
                "session-comments-invalid-utf8",
                &[("comments.txt", b"not valid: \xff")],
            ),
        )
        .await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn rejects_a_case_insensitive_media_collision_with_comments() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let mut manifest = minimal_manifest("session-comments-collision");
        manifest.artifacts.video = Some("media/Comments.TXT".to_owned());
        let zip = zip_capture_manifest(
            &manifest,
            &[
                ("media/Comments.TXT", b"video bytes"),
                ("comments.txt", b"owner comments"),
            ],
        );

        let response = upload_capture(app, zip).await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert!(
            !config
                .data_dir
                .join("downloads/session-comments-collision.zip")
                .exists()
        );
    }

    #[tokio::test]
    async fn accepts_legacy_media_named_comments_without_supplied_comments() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let mut manifest = minimal_manifest("session-legacy-comments-media");
        manifest.artifacts.video = Some("media/Comments.TXT".to_owned());
        let zip = zip_capture_manifest(&manifest, &[("media/Comments.TXT", b"video bytes")]);

        let response = upload_capture(app.clone(), zip).await;
        assert_eq!(response.status(), StatusCode::CREATED);
        assert!(
            config
                .data_dir
                .join("downloads/session-legacy-comments-media.zip")
                .exists()
        );

        // The media file is not owner comments, even on a case-insensitive
        // filesystem where a comments.txt lookup could find it.
        let response = app
            .oneshot(read_request("/v1/sessions/session-legacy-comments-media"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert!(detail.get("comments").is_none());
    }

    #[tokio::test]
    async fn ignores_bundle_comments_that_are_not_from_a_ready_session() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let bundle_dir = config.data_dir.join("bundles/session-failed-comments");
        fs::create_dir_all(&bundle_dir).unwrap();
        fs::write(bundle_dir.join(COMMENTS_FILE_NAME), b"private").unwrap();
        fs::write(
            config
                .data_dir
                .join("sessions/session-failed-comments.json"),
            serde_json::to_vec(&json!({
                "sessionId": "session-failed-comments",
                "status": "failed",
                "receivedAtMs": 1,
                "bytes": 1,
                "error": "compile failed",
                "statusUrl": "/v1/sessions/session-failed-comments",
                "bundleUrl": "/v1/sessions/session-failed-comments/bundle.zip"
            }))
            .unwrap(),
        )
        .unwrap();

        let response = app
            .oneshot(read_request("/v1/sessions/session-failed-comments"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert!(detail.get("comments").is_none());
    }

    #[tokio::test]
    async fn bounds_and_checks_provenance_of_bundle_comments() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        for id in [
            "session-oversized-comments",
            "session-media-provenance",
            "session-manifestless-comments",
        ] {
            fs::create_dir_all(config.data_dir.join("bundles").join(id)).unwrap();
            fs::write(
                config.data_dir.join("sessions").join(format!("{id}.json")),
                serde_json::to_vec(&json!({
                    "sessionId": id,
                    "status": "ready",
                    "receivedAtMs": 1,
                    "bytes": 1,
                    "statusUrl": format!("/v1/sessions/{id}"),
                    "bundleUrl": format!("/v1/sessions/{id}/bundle.zip")
                }))
                .unwrap(),
            )
            .unwrap();
        }
        fs::write(
            config
                .data_dir
                .join("bundles/session-oversized-comments/manifest.json"),
            serde_json::to_vec(&json!({ "artifacts": {} })).unwrap(),
        )
        .unwrap();
        fs::write(
            config
                .data_dir
                .join("bundles/session-oversized-comments/comments.txt"),
            "a".repeat(MAX_COMMENTS_BYTES + 1),
        )
        .unwrap();
        fs::write(
            config
                .data_dir
                .join("bundles/session-media-provenance/comments.txt"),
            b"historical media",
        )
        .unwrap();
        fs::write(
            config
                .data_dir
                .join("bundles/session-media-provenance/manifest.json"),
            serde_json::to_vec(&json!({
                "artifacts": { "video": "media/Comments.TXT" }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            config
                .data_dir
                .join("bundles/session-manifestless-comments/comments.txt"),
            b"no provenance",
        )
        .unwrap();

        for id in [
            "session-oversized-comments",
            "session-media-provenance",
            "session-manifestless-comments",
        ] {
            let response = app
                .clone()
                .oneshot(read_request(&format!("/v1/sessions/{id}")))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let detail: Value = serde_json::from_slice(&body).unwrap();
            assert!(
                detail.get("comments").is_none(),
                "{id} must not expose comments from an untrusted or oversized file"
            );
        }
    }

    #[tokio::test]
    async fn keeps_the_first_successful_comments_on_a_duplicate_upload() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let first = capture_zip_with_files(
            "session-deduped-comments",
            &[("comments.txt", b"first submission")],
        );
        assert_eq!(
            upload_capture(app.clone(), first).await.status(),
            StatusCode::CREATED
        );

        let second = capture_zip_with_files(
            "session-deduped-comments",
            &[("comments.txt", b"second submission")],
        );
        let response = upload_capture(app.clone(), second).await;
        assert_eq!(response.status(), StatusCode::OK);

        let response = app
            .clone()
            .oneshot(read_request("/v1/sessions/session-deduped-comments"))
            .await
            .unwrap();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detail["comments"], "first submission");

        let response = app
            .oneshot(read_request(
                "/v1/sessions/session-deduped-comments/bundle.zip",
            ))
            .await
            .unwrap();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            zip_entry(&body, "comments.txt").unwrap(),
            b"first submission"
        );
        assert_eq!(
            fs::read(
                config
                    .data_dir
                    .join("bundles/session-deduped-comments/comments.txt")
            )
            .unwrap(),
            b"first submission"
        );
    }

    #[tokio::test]
    async fn keeps_a_native_video_recording_in_the_bundle() {
        let temp = TempDir::new().unwrap();
        let (app, config) = test_app(&temp);
        let video = b"\x00\x00\x00\x18ftypmp42relay-video";
        let response = upload_capture(app, capture_zip_with_video("session-video", video)).await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let bundle_dir = config.data_dir.join("bundles/session-video");
        assert_eq!(
            fs::read(bundle_dir.join("recording.mp4")).expect("bundled video"),
            video
        );
        let manifest = bundle_manifest(&config, "session-video");
        assert_eq!(manifest["artifacts"]["video"], "recording.mp4");
        assert!(
            manifest["artifacts"].get("audio").is_none(),
            "a video-only capture must not invent an audio artifact"
        );

        let scrawl: Value = serde_json::from_str(
            &fs::read_to_string(bundle_dir.join("scrawl.json")).expect("scrawl"),
        )
        .unwrap();
        assert_eq!(scrawl["video"], "recording.mp4");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn transcribes_with_native_parakeet_paths_that_contain_spaces() {
        let temp = TempDir::new().unwrap();
        let tools = temp.path().join("Highlite Tools With Spaces");
        write_executable(
            &tools.join("ffmpeg"),
            "#!/bin/sh\nfor output; do :; done\nprintf 'RIFF' > \"$output\"\n",
        );
        write_executable(
            &tools.join("parakeet-cli"),
            "#!/bin/sh\nprintf '%s' '{\"text\":\"Look here.\",\"words\":[{\"w\":\"Look\",\"start\":0.1,\"end\":0.3,\"conf\":0.99},{\"w\":\"here.\",\"start\":0.3,\"end\":0.6,\"conf\":0.98}]}'\n",
        );
        let model = tools.join("Parakeet Model.gguf");
        fs::write(&model, b"fake model").unwrap();

        let mut config = test_config(&temp);
        config.parakeet = Some(NativeParakeetConfig {
            binary: Some(tools.join("parakeet-cli")),
            model: Some(model),
            ffmpeg: Some(tools.join("ffmpeg")),
        });
        let app = build_app(config.clone()).expect("app should build");

        let response = upload_capture(
            app,
            capture_zip_with_audio("session-native-parakeet", b"fake audio"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let manifest = bundle_manifest(&config, "session-native-parakeet");
        assert_eq!(manifest["transcript"][0]["text"], "Look here.");
        assert_eq!(manifest["transcript"][0]["startMs"], 350);
        assert_eq!(manifest["transcript"][0]["endMs"], 850);
        let warnings = manifest["captureWarnings"].as_array().unwrap();
        assert!(
            !warnings
                .iter()
                .any(|warning| warning.as_str().unwrap_or_default().contains("Parakeet")),
            "unexpected warning: {warnings:?}"
        );
        assert!(
            config
                .data_dir
                .join("bundles/session-native-parakeet/audio.wav")
                .is_file()
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn explicit_transcriber_command_wins_over_native_parakeet() {
        let temp = TempDir::new().unwrap();
        let tools = temp.path().join("tools");
        write_executable(
            &tools.join("ffmpeg"),
            "#!/bin/sh\nfor output; do :; done\nprintf 'RIFF' > \"$output\"\n",
        );
        write_executable(
            &tools.join("parakeet-cli"),
            "#!/bin/sh\nprintf '%s' '{\"text\":\"Native text.\",\"words\":[{\"w\":\"Native\",\"start\":0.1,\"end\":0.3,\"conf\":0.99},{\"w\":\"text.\",\"start\":0.3,\"end\":0.6,\"conf\":0.98}]}'\n",
        );
        write_executable(
            &tools.join("command-asr"),
            "#!/bin/sh\nprintf '%s' '{\"segments\":[{\"startMs\":0,\"endMs\":900,\"text\":\"Command text\"}]}'\n",
        );
        let model = tools.join("parakeet.gguf");
        fs::write(&model, b"fake model").unwrap();

        let mut config = test_config(&temp);
        config.transcriber_command = Some(tools.join("command-asr").display().to_string());
        config.parakeet = Some(NativeParakeetConfig {
            binary: Some(tools.join("parakeet-cli")),
            model: Some(model),
            ffmpeg: Some(tools.join("ffmpeg")),
        });
        let app = build_app(config.clone()).expect("app should build");

        let response = upload_capture(
            app,
            capture_zip_with_audio("session-command-precedence", b"fake audio"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let manifest = bundle_manifest(&config, "session-command-precedence");
        assert_eq!(manifest["transcript"][0]["text"], "Command text");
        assert_eq!(manifest["transcript"][0]["startMs"], 250);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn native_parakeet_missing_model_warns_without_failing_the_upload() {
        let temp = TempDir::new().unwrap();
        let tools = temp.path().join("tools");
        let mut config = test_config(&temp);
        config.parakeet = Some(NativeParakeetConfig {
            binary: Some(tools.join("missing-parakeet-cli")),
            model: Some(tools.join("missing-model.gguf")),
            ffmpeg: Some(tools.join("missing-ffmpeg")),
        });
        let app = build_app(config.clone()).expect("app should build");

        let response = upload_capture(
            app,
            capture_zip_with_audio("session-native-missing", b"fake audio"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let manifest = bundle_manifest(&config, "session-native-missing");
        assert!(manifest["transcript"].as_array().unwrap().is_empty());
        let warnings = manifest["captureWarnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|warning| warning.as_str().unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(warnings.contains("built-in Parakeet"), "{warnings}");
        assert!(
            warnings.contains("Parakeet model was not found"),
            "{warnings}"
        );
        assert!(
            warnings.contains("capture and audio were kept"),
            "{warnings}"
        );
        assert!(
            config
                .data_dir
                .join("bundles/session-native-missing/audio.wav")
                .is_file()
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn native_parakeet_runtime_failure_warns_without_failing_the_upload() {
        let temp = TempDir::new().unwrap();
        let tools = temp.path().join("tools");
        write_executable(
            &tools.join("ffmpeg"),
            "#!/bin/sh\nfor output; do :; done\nprintf 'RIFF' > \"$output\"\n",
        );
        write_executable(
            &tools.join("parakeet-cli"),
            "#!/bin/sh\necho 'model runner exploded' >&2\nexit 7\n",
        );
        let model = tools.join("parakeet.gguf");
        fs::write(&model, b"fake model").unwrap();

        let mut config = test_config(&temp);
        config.parakeet = Some(NativeParakeetConfig {
            binary: Some(tools.join("parakeet-cli")),
            model: Some(model),
            ffmpeg: Some(tools.join("ffmpeg")),
        });
        let app = build_app(config.clone()).expect("app should build");

        let response = upload_capture(
            app,
            capture_zip_with_audio("session-native-crash", b"fake audio"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let manifest = bundle_manifest(&config, "session-native-crash");
        assert!(manifest["transcript"].as_array().unwrap().is_empty());
        let warnings = manifest["captureWarnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|warning| warning.as_str().unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(warnings.contains("model runner exploded"), "{warnings}");
        assert!(
            warnings.contains("capture and audio were kept"),
            "{warnings}"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn explicit_transcriber_failure_still_fails_the_upload() {
        let temp = TempDir::new().unwrap();
        let tools = temp.path().join("tools");
        write_executable(
            &tools.join("command-asr"),
            "#!/bin/sh\necho 'explicit command failed' >&2\nexit 9\n",
        );
        write_executable(
            &tools.join("ffmpeg"),
            "#!/bin/sh\nfor output; do :; done\nprintf 'RIFF' > \"$output\"\n",
        );
        write_executable(
            &tools.join("parakeet-cli"),
            "#!/bin/sh\nprintf '%s' '{\"text\":\"Native text.\",\"words\":[{\"w\":\"Native\",\"start\":0.1,\"end\":0.3,\"conf\":0.99},{\"w\":\"text.\",\"start\":0.3,\"end\":0.6,\"conf\":0.98}]}'\n",
        );
        let model = tools.join("parakeet.gguf");
        fs::write(&model, b"fake model").unwrap();

        let mut config = test_config(&temp);
        config.transcriber_command = Some(tools.join("command-asr").display().to_string());
        // A working native backend must not mask an explicit command failure.
        config.parakeet = Some(NativeParakeetConfig {
            binary: Some(tools.join("parakeet-cli")),
            model: Some(model),
            ffmpeg: Some(tools.join("ffmpeg")),
        });
        let app = build_app(config.clone()).expect("app should build");

        let response = upload_capture(
            app,
            capture_zip_with_audio("session-command-failure", b"fake audio"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn lists_ingested_sessions() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        let mut upload = request(
            Method::POST,
            "/v1/sessions",
            Body::from(capture_zip("session-list")),
        );
        upload.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        upload
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
        assert_eq!(
            app.clone().oneshot(upload).await.unwrap().status(),
            StatusCode::CREATED
        );

        let mut list = request(Method::GET, "/v1/sessions", Body::empty());
        list.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer read-secret"),
        );
        let response = app.oneshot(list).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let sessions = payload["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["sessionId"], "session-list");
        assert_eq!(sessions[0]["pageTitle"], "Example");
        assert_eq!(sessions[0]["pageUrl"], "https://example.com/");
        assert_eq!(sessions[0]["durationMs"], 4000);
    }

    #[tokio::test]
    async fn runs_a_configured_pipeline() {
        let temp = TempDir::new().unwrap();
        let pipelines = json!({
            "pipelines": [{
                "name": "echo-session",
                "description": "Prints the session id",
                "command": "printf '%s' \"$HIGHLITE_SESSION_ID\"",
                "timeoutSeconds": 10
            }]
        });
        fs::write(
            temp.path().join("pipelines.json"),
            serde_json::to_vec(&pipelines).unwrap(),
        )
        .unwrap();

        let mut config = test_config(&temp);
        config.allow_pipelines = true;
        let app = build_app(config.clone()).expect("app should build");

        let mut upload = request(
            Method::POST,
            "/v1/sessions",
            Body::from(capture_zip("session-pipeline")),
        );
        upload.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        upload
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
        assert_eq!(
            app.clone().oneshot(upload).await.unwrap().status(),
            StatusCode::CREATED
        );

        let mut start = request(
            Method::POST,
            "/v1/sessions/session-pipeline/pipelines/echo-session",
            Body::empty(),
        );
        start.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer read-secret"),
        );
        let response = app.oneshot(start).await.unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let run: PipelineRun = serde_json::from_slice(&body).unwrap();
        assert_eq!(run.status, PipelineRunStatus::Queued);

        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let stored = read_run(&config.data_dir, &run.run_id).expect("run should persist");
            if matches!(
                stored.status,
                PipelineRunStatus::Succeeded | PipelineRunStatus::Failed
            ) {
                assert_eq!(
                    stored.status,
                    PipelineRunStatus::Succeeded,
                    "{:?}",
                    stored.error
                );
                assert_eq!(stored.stdout.as_deref(), Some("session-pipeline"));
                assert_eq!(stored.exit_code, Some(0));
                break;
            }
            assert!(tokio::time::Instant::now() < deadline, "run did not finish");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test]
    async fn serves_no_root_html_or_ui_assets() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);
        for path in [
            "/",
            "/ui.html",
            "/ui-components.css",
            "/ui-components.js",
            "/ui-theme.css",
        ] {
            let response = app
                .clone()
                .oneshot(request(Method::GET, path, Body::empty()))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
            assert!(
                !response
                    .headers()
                    .get(CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .is_some_and(|value| value.starts_with("text/html")),
                "{path} served an HTML content type"
            );
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let body = String::from_utf8_lossy(&body);
            assert!(!body.contains("<html"), "{path} served HTML");
            assert!(
                !body.contains("Highlite sessions"),
                "{path} served the removed UI"
            );
            assert!(!body.contains("read-secret"), "{path} leaked a token");
        }
    }

    #[tokio::test]
    async fn browser_origins_require_an_exact_allowlist_entry() {
        let temp = TempDir::new().unwrap();
        let mut config = test_config(&temp);
        config.allowed_hosts = vec!["relay.test".to_owned()];
        config.allowed_origins = Vec::new();
        let app = build_app(config).expect("app should build");

        // The relay's own host is not implicitly trusted as a browser origin.
        let mut same_host = Request::builder()
            .method(Method::POST)
            .uri("/v1/sessions")
            .header(HOST, "relay.test")
            .header(ORIGIN, "http://relay.test")
            .body(Body::from(capture_zip("session-same-origin")))
            .unwrap();
        same_host.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        same_host
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
        let response = app.oneshot(same_host).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(
            response
                .headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none()
        );

        // Only the exact allowlisted origin receives CORS headers.
        let temp = TempDir::new().unwrap();
        let mut config = test_config(&temp);
        config.allowed_origins = vec!["https://app.test".to_owned()];
        let app = build_app(config).expect("app should build");

        let response = app
            .clone()
            .oneshot(request(Method::OPTIONS, "/v1/sessions", Body::empty()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            response.headers().get(ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(),
            "https://app.test"
        );
        assert!(
            response
                .headers()
                .get(VARY)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.contains("Origin"))
        );

        let mut denied = request(Method::GET, "/healthz", Body::empty());
        denied
            .headers_mut()
            .insert(ORIGIN, HeaderValue::from_static("https://evil.test"));
        let response = app.oneshot(denied).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(
            response
                .headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none()
        );
    }

    #[tokio::test]
    async fn native_requests_without_origin_are_not_cors_restricted() {
        let temp = TempDir::new().unwrap();
        let (app, _) = test_app(&temp);

        let health = Request::builder()
            .method(Method::GET)
            .uri("/healthz")
            .header(HOST, "relay.test")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(health).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(
            response
                .headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none()
        );

        let mut upload = Request::builder()
            .method(Method::POST)
            .uri("/v1/sessions")
            .header(HOST, "relay.test")
            .body(Body::from(capture_zip("session-native")))
            .unwrap();
        upload.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        upload
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));
        let response = app.oneshot(upload).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
    }

    #[test]
    fn pipelines_require_a_loopback_bind() {
        let temp = TempDir::new().unwrap();
        let mut config = test_config(&temp);
        config.allow_pipelines = true;
        config.bind = "0.0.0.0:8787".to_owned();
        let Err(error) = build_app(config) else {
            panic!("a non-loopback bind should reject pipelines");
        };
        assert!(error.contains("loopback"));
    }

    #[test]
    fn rejects_invalid_pipeline_definitions() {
        let mut pipeline = Pipeline {
            name: "ok".to_owned(),
            description: None,
            command: "true".to_owned(),
            cwd: None,
            timeout_seconds: 10,
            env: HashMap::new(),
        };
        assert!(validate_pipeline(&pipeline).is_ok());

        pipeline.name = "bad name".to_owned();
        assert!(validate_pipeline(&pipeline).is_err());
        pipeline.name = "ok".to_owned();
        pipeline.command = "  ".to_owned();
        assert!(validate_pipeline(&pipeline).is_err());
        pipeline.command = "true".to_owned();
        pipeline.timeout_seconds = 0;
        assert!(validate_pipeline(&pipeline).is_err());
    }

    #[tokio::test]
    async fn delivers_a_signed_webhook() {
        let temp = TempDir::new().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        let hook = Router::new().route(
            "/hook",
            post(move |headers: HeaderMap, body: Bytes| {
                let sender = sender.clone();
                async move {
                    let _ = sender.send((headers, body)).await;
                    StatusCode::NO_CONTENT
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(listener, hook).await;
        });

        let secret = "test-webhook-secret";
        let mut config = test_config(&temp);
        config.webhook = Some(WebhookConfig {
            url: format!("http://127.0.0.1:{}/hook", address.port()),
            secret: secret.to_owned(),
            timeout_ms: 1_000,
            max_attempts: 1,
        });
        let app = build_app(config.clone()).expect("app should build");
        let mut upload = request(
            Method::POST,
            "/v1/sessions",
            Body::from(capture_zip_with_files(
                "session-webhook",
                &[("comments.txt", b"webhook-private-comment")],
            )),
        );
        upload.headers_mut().insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer ingest-secret"),
        );
        upload
            .headers_mut()
            .insert(CONTENT_TYPE, HeaderValue::from_static("application/zip"));

        let response = app.oneshot(upload).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);

        let (headers, body) = tokio::time::timeout(Duration::from_secs(5), receiver.recv())
            .await
            .expect("webhook should arrive")
            .expect("webhook body should be captured");
        assert_eq!(headers.get("x-highlite-event").unwrap(), "session.ready");
        let timestamp = headers
            .get("x-highlite-timestamp")
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            headers
                .get("x-highlite-signature")
                .unwrap()
                .to_str()
                .unwrap(),
            format!("sha256={}", webhook_signature(secret, &timestamp, &body))
        );
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["event"], "session.ready");
        assert_eq!(payload["sessionId"], "session-webhook");
        assert!(payload["session"]["webhook"].is_null());
        assert!(
            payload["session"].get("comments").is_none(),
            "webhook metadata must not expose comments"
        );
        assert!(
            !String::from_utf8_lossy(&body).contains("webhook-private-comment"),
            "webhook body must not contain the comments"
        );

        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            let metadata = read_metadata(&config.data_dir, "session-webhook").unwrap();
            if metadata.webhook.unwrap().status == WebhookStatus::Delivered {
                break;
            }
            assert!(tokio::time::Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[test]
    fn builds_configuration_from_values() {
        let values = HashMap::from([
            (
                "HIGHLITE_CONFIG_DIR".to_owned(),
                "private-config".to_owned(),
            ),
            ("HIGHLITE_RELAY_BIND".to_owned(), "0.0.0.0:9999".to_owned()),
            (
                "HIGHLITE_RELAY_DATA_DIR".to_owned(),
                "/tmp/relay".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_INGEST_TOKEN".to_owned(),
                "ingest-a, ingest-b".to_owned(),
            ),
            ("HIGHLITE_RELAY_READ_TOKEN".to_owned(), "read-a".to_owned()),
            (
                "HIGHLITE_RELAY_ALLOWED_HOSTS".to_owned(),
                "relay.test, example.test:8443".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_ALLOWED_ORIGINS".to_owned(),
                "https://app.test".to_owned(),
            ),
            ("HIGHLITE_RELAY_MAX_UPLOAD_MB".to_owned(), "12".to_owned()),
            (
                "HIGHLITE_RELAY_MAX_UNCOMPRESSED_MB".to_owned(),
                "34".to_owned(),
            ),
            ("HIGHLITE_RELAY_MAX_FILES".to_owned(), "55".to_owned()),
            ("HIGHLITE_RELAY_CONCURRENCY".to_owned(), "3".to_owned()),
            ("HIGHLITE_RELAY_KEEP_UPLOADS".to_owned(), "yes".to_owned()),
            (
                "HIGHLITE_RELAY_PIPELINES_FILE".to_owned(),
                "/tmp/pipelines.json".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PIPELINE_CONCURRENCY".to_owned(),
                "4".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_TRANSCRIBER_COMMAND".to_owned(),
                "python3 asr.py".to_owned(),
            ),
            ("HIGHLITE_RELAY_LANGUAGE".to_owned(), "en".to_owned()),
            (
                "HIGHLITE_RELAY_WEBHOOK_URL".to_owned(),
                "https://hooks.test/highlite".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_WEBHOOK_SECRET".to_owned(),
                "0123456789abcdef0123456789abcdef".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_WEBHOOK_TIMEOUT_SECONDS".to_owned(),
                "7".to_owned(),
            ),
            ("HIGHLITE_RELAY_WEBHOOK_ATTEMPTS".to_owned(), "4".to_owned()),
            ("HIGHLITE_RELAY_MAX_KEYFRAMES".to_owned(), "8".to_owned()),
            ("HIGHLITE_RELAY_MIN_GAP_MS".to_owned(), "100".to_owned()),
            ("HIGHLITE_RELAY_CLAUSE_GAP_MS".to_owned(), "200".to_owned()),
            (
                "HIGHLITE_RELAY_CROP_PADDING_PX".to_owned(),
                "24.5".to_owned(),
            ),
            ("HIGHLITE_RELAY_CROP".to_owned(), "false".to_owned()),
            ("HIGHLITE_RELAY_COVERAGE".to_owned(), "false".to_owned()),
            ("HIGHLITE_RELAY_SPEECH_CUES".to_owned(), "false".to_owned()),
            ("HIGHLITE_RELAY_CUE_WINDOW_MS".to_owned(), "1500".to_owned()),
            (
                "HIGHLITE_RELAY_BURN_ANNOTATIONS".to_owned(),
                "false".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_CONTACT_SHEET".to_owned(),
                "false".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_CONTACT_SHEET_WIDTH".to_owned(),
                "1200".to_owned(),
            ),
        ]);
        let config = config_from_values(values, None, None).expect("config should parse");
        assert_eq!(config.bind, "0.0.0.0:9999");
        assert_eq!(config.data_dir, PathBuf::from("/tmp/relay"));
        assert_eq!(config.config_dir, PathBuf::from("private-config"));
        assert_eq!(
            config.ingest_tokens,
            vec!["ingest-a".to_owned(), "ingest-b".to_owned()]
        );
        assert_eq!(config.read_tokens, vec!["read-a".to_owned()]);
        assert_eq!(
            config.allowed_hosts,
            vec!["relay.test".to_owned(), "example.test:8443".to_owned()]
        );
        assert_eq!(config.allowed_origins, vec!["https://app.test".to_owned()]);
        assert_eq!(config.max_upload_bytes, 12 * 1024 * 1024);
        assert_eq!(config.max_uncompressed_bytes, 34 * 1024 * 1024);
        assert_eq!(config.max_files, 55);
        assert_eq!(config.concurrency, 3);
        assert!(config.keep_uploads);
        assert!(!config.allow_pipelines);
        assert_eq!(
            config.pipelines_file,
            Some(PathBuf::from("/tmp/pipelines.json"))
        );
        assert_eq!(config.pipeline_concurrency, 4);
        assert_eq!(
            config.transcriber_command.as_deref(),
            Some("python3 asr.py")
        );
        assert!(config.parakeet.is_none());
        assert_eq!(config.language.as_deref(), Some("en"));
        let webhook = config.webhook.expect("webhook should be configured");
        assert_eq!(webhook.url, "https://hooks.test/highlite");
        assert_eq!(webhook.timeout_ms, 7_000);
        assert_eq!(webhook.max_attempts, 4);
        assert_eq!(config.compile.max_keyframes, Some(8));
        assert_eq!(config.compile.min_gap_ms, Some(100));
        assert_eq!(config.compile.clause_gap_ms, Some(200));
        assert_eq!(config.compile.crop_padding_px, Some(24.5));
        assert_eq!(config.compile.crop, Some(false));
        assert_eq!(config.compile.coverage, Some(false));
        assert_eq!(config.compile.speech_cues, Some(false));
        assert_eq!(config.compile.cue_window_ms, Some(1_500));
        assert!(!config.bundle.annotations);
        assert!(!config.bundle.contact_sheet);
        assert_eq!(config.bundle.contact_sheet_width, 1200);
    }

    #[test]
    fn parses_native_parakeet_paths_without_losing_spaces() {
        let values = HashMap::from([
            (
                "HIGHLITE_RELAY_INGEST_TOKEN".to_owned(),
                "ingest-secret".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_BIN".to_owned(),
                "/Applications/Highlite Tools/parakeet-cli".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_MODEL".to_owned(),
                "/Users/example/Library/Application Support/Highlite/Models/parakeet model.gguf"
                    .to_owned(),
            ),
            (
                "HIGHLITE_RELAY_FFMPEG".to_owned(),
                "/Applications/Highlite Tools/ffmpeg".to_owned(),
            ),
            ("HIGHLITE_RELAY_LANGUAGE".to_owned(), "en".to_owned()),
        ]);

        let config = config_from_values(values, None, None).expect("config should parse");
        assert!(config.transcriber_command.is_none());
        assert_eq!(
            config.parakeet,
            Some(NativeParakeetConfig {
                binary: Some(PathBuf::from("/Applications/Highlite Tools/parakeet-cli")),
                model: Some(PathBuf::from(
                    "/Users/example/Library/Application Support/Highlite/Models/parakeet model.gguf"
                )),
                ffmpeg: Some(PathBuf::from("/Applications/Highlite Tools/ffmpeg")),
            })
        );
        assert_eq!(config.language.as_deref(), Some("en"));
    }

    #[test]
    fn env_file_keeps_spaces_in_native_parakeet_paths() {
        let temp = TempDir::new().unwrap();
        let path = temp.path().join("relay.env");
        fs::write(
            &path,
            "HIGHLITE_RELAY_INGEST_TOKEN=install-token\n\
             HIGHLITE_RELAY_PARAKEET_BIN=\"/Applications/Highlite Tools/parakeet-cli\"\n\
             HIGHLITE_RELAY_PARAKEET_MODEL=\"/Users/example/Library/Application Support/Highlite/Models/parakeet model.gguf\"\n\
             HIGHLITE_RELAY_FFMPEG=\"/Applications/Highlite Tools/ffmpeg\"\n",
        )
        .unwrap();

        let values = load_env_files(&[path]).expect("env file should load");
        let config =
            config_from_values(values, None, None).expect("config should parse the env file");

        let parakeet = config
            .parakeet
            .expect("native Parakeet should be configured");
        assert_eq!(
            parakeet.binary,
            Some(PathBuf::from("/Applications/Highlite Tools/parakeet-cli"))
        );
        assert_eq!(
            parakeet.model,
            Some(PathBuf::from(
                "/Users/example/Library/Application Support/Highlite/Models/parakeet model.gguf"
            ))
        );
        assert_eq!(
            parakeet.ffmpeg,
            Some(PathBuf::from("/Applications/Highlite Tools/ffmpeg"))
        );
    }

    #[tokio::test]
    async fn partial_native_parakeet_settings_start_and_warn_on_narration() {
        let values = HashMap::from([
            (
                "HIGHLITE_RELAY_INGEST_TOKEN".to_owned(),
                "ingest-secret".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_ALLOWED_HOSTS".to_owned(),
                "relay.test".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_ALLOWED_ORIGINS".to_owned(),
                "https://app.test".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_BIN".to_owned(),
                "/opt/parakeet-cli".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_MODEL".to_owned(),
                "/opt/parakeet.gguf".to_owned(),
            ),
        ]);

        let temp = TempDir::new().unwrap();
        let config = config_from_values(values, None, Some(temp.path().to_path_buf()))
            .expect("a partial native install must not block startup");
        assert_eq!(
            config.parakeet,
            Some(NativeParakeetConfig {
                binary: Some(PathBuf::from("/opt/parakeet-cli")),
                model: Some(PathBuf::from("/opt/parakeet.gguf")),
                ffmpeg: None,
            })
        );

        let app = build_app(config.clone()).expect("the relay should still start");
        let response = upload_capture(
            app,
            capture_zip_with_audio("session-partial-parakeet", b"fake audio"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);

        let manifest = bundle_manifest(&config, "session-partial-parakeet");
        assert!(manifest["transcript"].as_array().unwrap().is_empty());
        let warnings = manifest["captureWarnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|warning| warning.as_str().unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(warnings.contains("built-in Parakeet"), "{warnings}");
        assert!(warnings.contains("incomplete"), "{warnings}");
        assert!(warnings.contains("HIGHLITE_RELAY_FFMPEG"), "{warnings}");
        assert!(
            config
                .data_dir
                .join("bundles/session-partial-parakeet/audio.wav")
                .is_file()
        );
    }

    #[test]
    fn explicit_transcriber_command_ignores_partial_native_settings() {
        let values = HashMap::from([
            (
                "HIGHLITE_RELAY_INGEST_TOKEN".to_owned(),
                "ingest-secret".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_TRANSCRIBER_COMMAND".to_owned(),
                "python3 asr.py".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_BIN".to_owned(),
                "/opt/parakeet-cli".to_owned(),
            ),
        ]);

        let config = config_from_values(values, None, None)
            .expect("the explicit command should take precedence");
        assert_eq!(
            config.transcriber_command.as_deref(),
            Some("python3 asr.py")
        );
        assert!(config.parakeet.is_none());
    }

    #[test]
    fn blank_transcriber_command_counts_as_unset() {
        let values = HashMap::from([
            (
                "HIGHLITE_RELAY_INGEST_TOKEN".to_owned(),
                "ingest-secret".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_TRANSCRIBER_COMMAND".to_owned(),
                "   ".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_BIN".to_owned(),
                "/opt/parakeet-cli".to_owned(),
            ),
            (
                "HIGHLITE_RELAY_PARAKEET_MODEL".to_owned(),
                "/opt/parakeet.gguf".to_owned(),
            ),
            ("HIGHLITE_RELAY_FFMPEG".to_owned(), "/opt/ffmpeg".to_owned()),
        ]);

        let config = config_from_values(values, None, None)
            .expect("a blank command must not make the config invalid");
        assert!(config.transcriber_command.is_none());
        assert!(config.parakeet.is_some());

        let only_blank = HashMap::from([
            (
                "HIGHLITE_RELAY_INGEST_TOKEN".to_owned(),
                "ingest-secret".to_owned(),
            ),
            ("HIGHLITE_ASR_COMMAND".to_owned(), String::new()),
        ]);
        let config = config_from_values(only_blank, None, None)
            .expect("a blank ASR command must not be treated as explicit");
        assert!(config.transcriber_command.is_none());
        assert!(config.parakeet.is_none());
    }

    #[test]
    fn env_files_are_loaded_in_order() {
        let temp = TempDir::new().unwrap();
        let base = temp.path().join("base.env");
        let production = temp.path().join("production.env");
        fs::write(
            &base,
            "# base settings\nHIGHLITE_RELAY_INGEST_TOKEN=base-token\nHIGHLITE_RELAY_BIND=127.0.0.1:1000\n",
        )
        .unwrap();
        fs::write(
            &production,
            "HIGHLITE_RELAY_INGEST_TOKEN=production-token\nHIGHLITE_RELAY_KEEP_UPLOADS=true\n",
        )
        .unwrap();
        let values = load_env_files(&[base, production]).unwrap();
        assert_eq!(
            values
                .get("HIGHLITE_RELAY_INGEST_TOKEN")
                .map(String::as_str),
            Some("production-token")
        );
        assert_eq!(
            values.get("HIGHLITE_RELAY_BIND").map(String::as_str),
            Some("127.0.0.1:1000")
        );
        assert_eq!(
            values
                .get("HIGHLITE_RELAY_KEEP_UPLOADS")
                .map(String::as_str),
            Some("true")
        );
    }

    #[test]
    fn cli_flags_are_limited_to_env_file_and_overrides() {
        let error =
            config_from_args(&["--webhook-url".to_owned(), "https://hooks.test".to_owned()])
                .unwrap_err();
        assert!(error.contains("env file"));

        let error = config_from_args(&["--ui".to_owned()]).unwrap_err();
        assert!(error.contains("unknown option"));
    }

    #[test]
    fn rejects_unsafe_session_ids() {
        assert!(checked_session_id("session-1").is_some());
        assert!(checked_session_id("../escape").is_none());
        assert!(checked_session_id(".hidden").is_none());
        assert!(checked_session_id("a/b").is_none());
        assert!(checked_session_id("a".repeat(129).as_str()).is_none());
    }

    #[test]
    fn rejects_unsafe_zip_paths() {
        assert!(safe_relative_path(Path::new("frames/0001.png")));
        assert!(!safe_relative_path(Path::new("../manifest.json")));
        assert!(!safe_relative_path(Path::new("/absolute.png")));
        assert!(!safe_relative_path(Path::new("./manifest.json")));
    }
}
