//! Anonymous, ephemeral compile endpoint.
//!
//! `POST /compile` accepts one bounded raw capture ZIP as `application/zip` and
//! returns the canonical compiler's selected frames as base64 PNG data URLs plus
//! the session transcript. Nothing is persisted: extraction, ASR, rendering, and
//! response construction all happen inside a request-scoped temporary directory
//! that is removed before the response is returned.
//!
//! This surface has no credentials and no Convex/relay access. CORS is limited
//! to the one exact `HIGHLITE_EPHEMERAL_PORTAL_ORIGIN` when configured; without
//! it, browser origins are rejected. It is bounded by a request-byte limit, a
//! render concurrency limit, a wall-clock timeout, and the landing page's trial
//! output contract. A timed-out request returns `504` while its blocking work
//! finishes under the same permit, so concurrency cannot exceed the configured
//! cap.

use std::fs;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::header::{self, HeaderValue};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use highlite_compiler::{BundleOptions, keyframe_caption, write_bundle};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::config::EphemeralConfig;
use crate::pipeline::{MAX_SELECTED_FRAMES, SourceError, compile_source};

pub const EPHEMERAL_PATH: &str = "/compile";

const PNG_DATA_URL_PREFIX: &str = "data:image/png;base64,";
/// Keep the server output inside the signed-out landing page's trial compiler
/// contract (`apps/portal/src/features/landing/trial-compiler.ts`).
const MAX_RESPONSE_BYTES: usize = 24 * 1024 * 1024;
const MAX_FRAME_CHARS: usize = 3 * 1024 * 1024;
const MAX_TOTAL_FRAME_CHARS: usize = 18 * 1024 * 1024;
const MAX_CAPTION_CHARS: usize = 500;
const MAX_TRANSCRIPT_CHARS: usize = 40_000;
const CONTACT_SHEET_WIDTH: u32 = 1600;
const PREFLIGHT_MAX_AGE_SECONDS: &str = "600";

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct FrameImage {
    /// `data:image/png;base64,...`
    pub image: String,
    pub caption: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct CompileResponse {
    pub frames: Vec<FrameImage>,
    pub transcript: String,
}

#[derive(Clone)]
pub struct EphemeralService {
    config: Arc<EphemeralConfig>,
    permits: Arc<Semaphore>,
}

impl EphemeralService {
    pub fn new(config: EphemeralConfig) -> Self {
        let permits = Arc::new(Semaphore::new(config.max_concurrency));
        Self {
            config: Arc::new(config),
            permits,
        }
    }

    pub fn router(self) -> Router {
        let max_request_bytes = self.config.max_request_bytes;
        let state = self;
        Router::new()
            .route(EPHEMERAL_PATH, post(compile).options(preflight))
            .fallback(not_found)
            .layer(DefaultBodyLimit::max(max_request_bytes))
            .layer(middleware::from_fn_with_state(
                state.clone(),
                secure_response,
            ))
            .with_state(state)
    }
}

async fn compile(
    State(state): State<EphemeralService>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !is_zip_content_type(&headers) {
        return error_response(StatusCode::UNSUPPORTED_MEDIA_TYPE, "invalid_content_type");
    }
    if body.len() > state.config.max_request_bytes {
        return error_response(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large");
    }

    let Ok(permit) = state.permits.clone().try_acquire_owned() else {
        return error_response(StatusCode::SERVICE_UNAVAILABLE, "busy");
    };

    let (sender, receiver) = tokio::sync::oneshot::channel();
    let config = state.config.clone();
    tokio::task::spawn_blocking(move || {
        // The permit lives in the blocking task, not the HTTP future. A timed-out
        // request therefore still counts against the concurrency cap until its
        // work and temporary directory are gone.
        let _permit = permit;
        let _ = sender.send(process_capture(&body, &config));
    });

    match tokio::time::timeout(state.config.timeout, receiver).await {
        Ok(Ok(Ok(response))) => json_response(response),
        Ok(Ok(Err(error))) => error_response(error.status(), error.code()),
        Ok(Err(_)) => error_response(StatusCode::INTERNAL_SERVER_ERROR, "processing_failed"),
        Err(_) => error_response(StatusCode::GATEWAY_TIMEOUT, "timeout"),
    }
}

/// The portal origin gate runs in [`secure_response`]; by the time this handler
/// is reached the `Origin` is either absent (server-to-server) or the one exact
/// configured browser origin. Only the requested method still needs checking.
async fn preflight(headers: HeaderMap) -> Response {
    match headers
        .get(header::ACCESS_CONTROL_REQUEST_METHOD)
        .and_then(|value| value.to_str().ok())
    {
        Some(method) if method.eq_ignore_ascii_case("POST") => {
            StatusCode::NO_CONTENT.into_response()
        }
        Some(_) => error_response(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed"),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProcessError {
    InvalidArchive,
    ProcessingFailed,
    ResponseTooLarge,
}

impl ProcessError {
    fn status(self) -> StatusCode {
        match self {
            Self::InvalidArchive => StatusCode::BAD_REQUEST,
            Self::ProcessingFailed | Self::ResponseTooLarge => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::InvalidArchive => "invalid_archive",
            Self::ProcessingFailed => "processing_failed",
            Self::ResponseTooLarge => "response_too_large",
        }
    }
}

impl From<SourceError> for ProcessError {
    fn from(error: SourceError) -> Self {
        match error {
            SourceError::Invalid(_) => Self::InvalidArchive,
            SourceError::Transient { .. } => Self::ProcessingFailed,
        }
    }
}

fn process_capture(
    source: &[u8],
    config: &EphemeralConfig,
) -> Result<CompileResponse, ProcessError> {
    let work = tempfile::Builder::new()
        .prefix("highlite-render-")
        .tempdir_in(&config.work_dir)
        .map_err(|_| ProcessError::ProcessingFailed)?;

    let mut compiled = compile_source(&config.asr, &config.limits, work.path(), source)?;
    if compiled.compiled.keyframes.len() > MAX_SELECTED_FRAMES {
        return Err(ProcessError::ResponseTooLarge);
    }

    let output = tempfile::Builder::new()
        .prefix("bundle-")
        .tempdir_in(work.path())
        .map_err(|_| ProcessError::ProcessingFailed)?;
    let written = write_bundle(
        &mut compiled.compiled,
        &compiled.capture_dir,
        output.path(),
        &BundleOptions {
            annotations: true,
            contact_sheet: false,
            contact_sheet_width: CONTACT_SHEET_WIDTH,
        },
    )
    .map_err(|_| ProcessError::ProcessingFailed)?;

    let mut total_chars = 0usize;
    let mut frames = Vec::with_capacity(written.keyframe_paths.len());
    for (position, keyframe) in compiled.compiled.keyframes.iter().enumerate() {
        let relative = written
            .keyframe_paths
            .get(position)
            .ok_or(ProcessError::ProcessingFailed)?;
        let path = output.path().join(relative);
        let metadata = fs::symlink_metadata(&path).map_err(|_| ProcessError::ProcessingFailed)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(ProcessError::ProcessingFailed);
        }
        // Refuse absurd files before reading them; the exact data-URL cap is
        // enforced after base64 encoding below.
        if metadata.len() > MAX_FRAME_CHARS as u64 {
            return Err(ProcessError::ResponseTooLarge);
        }
        let bytes = fs::read(&path).map_err(|_| ProcessError::ProcessingFailed)?;
        let image = frame_data_url(bytes)?;
        total_chars = total_chars
            .checked_add(image.len())
            .ok_or(ProcessError::ResponseTooLarge)?;
        if total_chars > MAX_TOTAL_FRAME_CHARS {
            return Err(ProcessError::ResponseTooLarge);
        }
        frames.push(FrameImage {
            image,
            caption: bounded_caption(&keyframe_caption(keyframe)),
        });
    }

    Ok(CompileResponse {
        frames,
        transcript: transcript_text(&compiled.compiled),
    })
}

fn frame_data_url(bytes: Vec<u8>) -> Result<String, ProcessError> {
    let image = format!("{PNG_DATA_URL_PREFIX}{}", STANDARD.encode(bytes));
    if image.len() > MAX_FRAME_CHARS {
        return Err(ProcessError::ResponseTooLarge);
    }
    Ok(image)
}

fn transcript_text(compiled: &highlite_compiler::CompiledBundle) -> String {
    let joined = compiled
        .manifest
        .transcript
        .iter()
        .map(|segment| segment.text.trim())
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    truncate_chars(&joined, MAX_TRANSCRIPT_CHARS)
}

fn bounded_caption(value: &str) -> String {
    let collapsed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_chars(&collapsed, MAX_CAPTION_CHARS)
}

fn truncate_chars(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_owned();
    }
    let mut truncated: String = value.chars().take(max.saturating_sub(1)).collect();
    truncated.push('…');
    truncated
}

fn is_zip_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/zip")
        })
        .unwrap_or(false)
}

fn json_response(response: CompileResponse) -> Response {
    match serde_json::to_vec(&response) {
        Ok(body) if body.len() <= MAX_RESPONSE_BYTES => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONTENT_LENGTH, body.len())
            .body(Body::from(body))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Ok(_) => error_response(StatusCode::INTERNAL_SERVER_ERROR, "response_too_large"),
        Err(_) => error_response(StatusCode::INTERNAL_SERVER_ERROR, "processing_failed"),
    }
}

#[derive(Serialize)]
struct ErrorBody {
    error: &'static str,
}

fn error_response(status: StatusCode, code: &'static str) -> Response {
    match serde_json::to_vec(&ErrorBody { error: code }) {
        Ok(body) => Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONTENT_LENGTH, body.len())
            .body(Body::from(body))
            .unwrap_or_else(|_| status.into_response()),
        Err(_) => status.into_response(),
    }
}

async fn not_found() -> Response {
    StatusCode::NOT_FOUND.into_response()
}

async fn secure_response(
    State(state): State<EphemeralService>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let allowed = origin
        .as_deref()
        .is_some_and(|origin| state.config.portal_origin.as_deref() == Some(origin));
    let is_post = request.method() == Method::POST;
    let is_preflight = request.method() == Method::OPTIONS;

    // Reject a disallowed browser origin before the body extractor runs. A POST
    // without an Origin header is a server-to-server call and remains allowed.
    if (is_post && origin.is_some() && !allowed) || (is_preflight && !allowed) {
        return finish_response(
            error_response(StatusCode::FORBIDDEN, "origin_not_allowed"),
            origin.as_deref(),
            false,
            is_preflight,
        );
    }

    let response = next.run(request).await;
    finish_response(response, origin.as_deref(), allowed, is_preflight)
}

fn finish_response(
    mut response: Response,
    origin: Option<&str>,
    allowed: bool,
    is_preflight: bool,
) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    // Never inherit CORS from anything upstream.
    headers.remove(header::ACCESS_CONTROL_ALLOW_ORIGIN);
    headers.remove(header::ACCESS_CONTROL_ALLOW_CREDENTIALS);
    headers.remove(header::ACCESS_CONTROL_ALLOW_METHODS);
    headers.remove(header::ACCESS_CONTROL_ALLOW_HEADERS);
    headers.remove(header::ACCESS_CONTROL_EXPOSE_HEADERS);
    headers.remove(header::ACCESS_CONTROL_MAX_AGE);

    if allowed && let Some(origin) = origin {
        if let Ok(value) = HeaderValue::from_str(origin) {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
        }
        headers.append(header::VARY, HeaderValue::from_static("Origin"));
        if is_preflight {
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("POST, OPTIONS"),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("Content-Type, Accept"),
            );
            headers.insert(
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static(PREFLIGHT_MAX_AGE_SECONDS),
            );
        }
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::ArchiveLimits;
    use crate::config::{AsrConfig, DEFAULT_EPHEMERAL_MAX_REQUEST_BYTES};
    use axum::http::{HeaderMap, Request};
    use http_body_util::BodyExt;
    use std::io::Cursor;
    use std::io::Write;
    use std::net::SocketAddr;
    use std::path::Path;
    use std::time::Duration;
    use tower::ServiceExt;
    use zip::ZipWriter;
    use zip::write::SimpleFileOptions;

    fn config(root: &Path) -> EphemeralConfig {
        EphemeralConfig {
            bind: "127.0.0.1:8790".parse::<SocketAddr>().unwrap(),
            max_concurrency: 2,
            timeout: Duration::from_secs(5),
            max_request_bytes: DEFAULT_EPHEMERAL_MAX_REQUEST_BYTES,
            portal_origin: None,
            work_dir: root.to_path_buf(),
            asr: AsrConfig::fixture(),
            limits: ArchiveLimits::default(),
        }
    }

    fn capture_zip(with_audio: bool) -> Vec<u8> {
        let frame = image::RgbaImage::from_pixel(200, 150, image::Rgba([20, 30, 40, 255]));
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(frame)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let png = png.into_inner();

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
            "transcript": [],
            "keyframes": [{
                "id": "f1", "atMs": 1000, "imagePath": "frames/0001.png",
                "targetIds": [], "annotationIds": [],
                "transcriptSegmentIds": [],
                "reason": "mark", "eventIds": ["e1"]
            }],
            "artifacts": if with_audio { serde_json::json!({ "audio": "audio.webm" }) } else { serde_json::json!({}) },
            "captureWarnings": []
        });

        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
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

    async fn request(
        app: &Router,
        content_type: Option<&str>,
        origin: Option<&str>,
        body: Vec<u8>,
    ) -> (StatusCode, HeaderMap, Vec<u8>) {
        let mut builder = Request::builder().method("POST").uri(EPHEMERAL_PATH);
        if let Some(content_type) = content_type {
            builder = builder.header(header::CONTENT_TYPE, content_type);
        }
        if let Some(origin) = origin {
            builder = builder.header(header::ORIGIN, origin);
        }
        let response = app
            .clone()
            .oneshot(builder.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        (status, headers, body)
    }

    async fn preflight(
        app: &Router,
        origin: Option<&str>,
        request_method: &str,
    ) -> (StatusCode, HeaderMap, Vec<u8>) {
        let mut builder = Request::builder()
            .method("OPTIONS")
            .uri(EPHEMERAL_PATH)
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, request_method)
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "content-type,accept",
            );
        if let Some(origin) = origin {
            builder = builder.header(header::ORIGIN, origin);
        }
        let response = app
            .clone()
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        (status, headers, body)
    }

    fn assert_no_store(headers: &HeaderMap) {
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert_eq!(headers[header::PRAGMA], "no-cache");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    }

    #[tokio::test]
    async fn returns_base64_frames_and_discards_temporary_files() {
        let root = tempfile::tempdir().unwrap();
        let app = EphemeralService::new(config(root.path())).router();

        let (status, headers, body) =
            request(&app, Some("application/zip"), None, capture_zip(false)).await;
        assert_eq!(status, StatusCode::OK);
        assert_no_store(&headers);
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");

        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["transcript"], "");
        let frames = value["frames"].as_array().unwrap();
        assert_eq!(frames.len(), 1);
        let image = frames[0]["image"].as_str().unwrap();
        let encoded = image.strip_prefix(PNG_DATA_URL_PREFIX).unwrap();
        let png = STANDARD.decode(encoded).unwrap();
        assert!(image::load_from_memory(&png).is_ok());
        assert!(!frames[0]["caption"].as_str().unwrap().is_empty());

        // The request-scoped work directory is gone before the response arrives.
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn transcribes_narration_through_the_shared_pipeline() {
        use std::os::unix::fs::PermissionsExt;

        let work = tempfile::tempdir().unwrap();
        let compiler = work.path().join("fake-compiler");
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

        let mut config = config(work.path());
        config.asr.compiler_bin = compiler;
        config.asr.timeout = Duration::from_secs(2);
        let app = EphemeralService::new(config).router();

        let (status, _headers, body) =
            request(&app, Some("application/zip"), None, capture_zip(true)).await;
        assert_eq!(status, StatusCode::OK);
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["transcript"], "Look here");
        assert!(
            value["frames"][0]["caption"]
                .as_str()
                .unwrap()
                .contains("Look here")
        );
    }

    #[tokio::test]
    async fn rejects_origins_and_non_zip_content_types() {
        let root = tempfile::tempdir().unwrap();
        let app = EphemeralService::new(config(root.path())).router();

        let (status, headers, _) = request(
            &app,
            Some("application/zip"),
            Some("https://example.com"),
            capture_zip(false),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_no_store(&headers);
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));

        let (status, headers, _) =
            request(&app, Some("application/json"), None, capture_zip(false)).await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_no_store(&headers);
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }

    #[tokio::test]
    async fn allows_only_the_configured_portal_origin_with_preflight() {
        let root = tempfile::tempdir().unwrap();
        let mut config = config(root.path());
        config.portal_origin = Some("https://portal.example".to_owned());
        let app = EphemeralService::new(config).router();

        let (status, headers, _) = preflight(&app, Some("https://portal.example"), "POST").await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_no_store(&headers);
        assert_eq!(
            headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "https://portal.example"
        );
        assert_eq!(
            headers[header::ACCESS_CONTROL_ALLOW_METHODS],
            "POST, OPTIONS"
        );
        assert_eq!(
            headers[header::ACCESS_CONTROL_ALLOW_HEADERS],
            "Content-Type, Accept"
        );
        assert_eq!(headers[header::ACCESS_CONTROL_MAX_AGE], "600");
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS));

        let (status, headers, body) = request(
            &app,
            Some("application/zip"),
            Some("https://portal.example"),
            capture_zip(false),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_no_store(&headers);
        assert_eq!(
            headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "https://portal.example"
        );
        assert!(!body.is_empty());

        // A different exact origin is not in the allowlist.
        let (status, headers, _) = preflight(&app, Some("https://evil.example"), "POST").await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_no_store(&headers);
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));

        let (status, headers, _) = request(
            &app,
            Some("application/zip"),
            Some("https://evil.example"),
            capture_zip(false),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_no_store(&headers);
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }

    #[tokio::test]
    async fn preflight_rejects_a_non_post_method() {
        let root = tempfile::tempdir().unwrap();
        let mut config = config(root.path());
        config.portal_origin = Some("https://portal.example".to_owned());
        let app = EphemeralService::new(config).router();

        let (status, headers, _) = preflight(&app, Some("https://portal.example"), "GET").await;
        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
        assert_no_store(&headers);
    }

    #[tokio::test]
    async fn rejects_invalid_and_oversized_bodies() {
        let root = tempfile::tempdir().unwrap();
        let mut config = config(root.path());
        config.max_request_bytes = 2_048;
        let app = EphemeralService::new(config).router();

        let (status, headers, _) =
            request(&app, Some("application/zip"), None, vec![0u8; 4_096]).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_no_store(&headers);

        let (status, _, body) =
            request(&app, Some("application/zip"), None, b"not a zip".to_vec()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["error"], "invalid_archive");
    }

    #[tokio::test]
    async fn returns_busy_when_no_render_permit_is_available() {
        let root = tempfile::tempdir().unwrap();
        let mut config = config(root.path());
        config.max_concurrency = 1;
        let service = EphemeralService::new(config);
        let held = service.permits.clone().try_acquire_owned().unwrap();
        let app = service.router();

        let (status, _, body) =
            request(&app, Some("application/zip"), None, capture_zip(false)).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["error"], "busy");

        drop(held);
        let (status, _, _) = request(&app, Some("application/zip"), None, capture_zip(false)).await;
        assert_eq!(status, StatusCode::OK);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn returns_a_timeout_without_exceeding_the_permit() {
        use std::os::unix::fs::PermissionsExt;

        let work = tempfile::tempdir().unwrap();
        let compiler = work.path().join("slow-compiler");
        std::fs::write(
            &compiler,
            "#!/bin/sh\nsleep 0.2\nprintf '%s\\n' '[{\"startMs\":900,\"endMs\":1900,\"text\":\"Slow\"}]'\n",
        )
        .unwrap();
        std::fs::set_permissions(&compiler, std::fs::Permissions::from_mode(0o700)).unwrap();

        let mut config = config(work.path());
        config.asr.compiler_bin = compiler;
        config.asr.timeout = Duration::from_secs(2);
        config.timeout = Duration::from_millis(10);
        let app = EphemeralService::new(config).router();

        let (status, headers, _) =
            request(&app, Some("application/zip"), None, capture_zip(true)).await;
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        assert_no_store(&headers);
    }

    #[test]
    fn output_bounds_match_the_landing_trial_contract() {
        assert_eq!(MAX_SELECTED_FRAMES, 24);
        assert_eq!(MAX_RESPONSE_BYTES, 24 * 1024 * 1024);
        assert_eq!(MAX_FRAME_CHARS, 3 * 1024 * 1024);
        assert_eq!(MAX_TOTAL_FRAME_CHARS, 18 * 1024 * 1024);
        assert_eq!(MAX_CAPTION_CHARS, 500);
        assert_eq!(MAX_TRANSCRIPT_CHARS, 40_000);
    }

    #[test]
    fn captions_and_transcript_are_bounded() {
        assert_eq!(bounded_caption("  A   useful   note  "), "A useful note");
        let long_caption = "x".repeat(MAX_CAPTION_CHARS + 20);
        let caption = bounded_caption(&long_caption);
        assert_eq!(caption.chars().count(), MAX_CAPTION_CHARS);
        assert!(caption.ends_with('…'));

        let long_transcript = "y".repeat(MAX_TRANSCRIPT_CHARS + 20);
        let transcript = truncate_chars(&long_transcript, MAX_TRANSCRIPT_CHARS);
        assert_eq!(transcript.chars().count(), MAX_TRANSCRIPT_CHARS);
        assert!(transcript.ends_with('…'));
    }

    #[test]
    fn frame_data_url_enforces_the_per_frame_character_cap() {
        let small = frame_data_url(vec![0u8; 16]).unwrap();
        assert!(small.starts_with(PNG_DATA_URL_PREFIX));

        let too_large = frame_data_url(vec![0u8; MAX_FRAME_CHARS]);
        assert_eq!(too_large, Err(ProcessError::ResponseTooLarge));
    }
}
