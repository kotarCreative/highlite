//! Authenticated, no-cache artifact read surface.
//!
//! This is not a public CDN. It requires a dedicated bearer token, rejects any
//! request that carries an `Origin`, emits no CORS headers, and never exposes
//! raw source, bundles, audio, or a storage URL. Every response is `no-store`.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header::{self, HeaderValue};
use axum::http::{Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use subtle::ConstantTimeEq;

use crate::artifacts::{ArtifactStore, now_ms};
use crate::ids::is_capture_session_id;

#[derive(Clone)]
struct AppState {
    store: ArtifactStore,
    token: Arc<Vec<u8>>,
}

pub fn router(store: ArtifactStore, artifact_token: String) -> Router {
    let state = AppState {
        store,
        token: Arc::new(artifact_token.into_bytes()),
    };
    Router::new()
        .route("/recordings/{id}", get(get_recording))
        .route("/recordings/{id}/context", get(get_context))
        .route("/recordings/{id}/frames/{index}", get(get_frame))
        .fallback(not_found)
        .layer(middleware::from_fn_with_state(state.clone(), authorize))
        .layer(middleware::from_fn(no_store))
        .with_state(state)
}

async fn authorize(State(state): State<AppState>, request: Request<Body>, next: Next) -> Response {
    if request.headers().contains_key(header::ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(header) = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some((scheme, token)) = header.split_once(' ') else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if !scheme.eq_ignore_ascii_case("bearer") || token.is_empty() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if !token_matches(token.as_bytes(), state.token.as_slice()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(request).await
}

fn token_matches(candidate: &[u8], expected: &[u8]) -> bool {
    candidate.len() == expected.len() && bool::from(candidate.ct_eq(expected))
}

async fn get_recording(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    if !is_capture_session_id(&id) {
        return not_found().await;
    }
    let store = state.store.clone();
    let recording = tokio::task::spawn_blocking(move || store.load_public(&id, now_ms()))
        .await
        .ok()
        .flatten();
    match recording {
        Some(recording) => match serde_json::to_vec(&recording) {
            Ok(body) => Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::CONTENT_LENGTH, body.len())
                .body(Body::from(body))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        },
        None => not_found().await,
    }
}

async fn get_context(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    if !is_capture_session_id(&id) {
        return not_found().await;
    }
    let store = state.store.clone();
    let context = tokio::task::spawn_blocking(move || store.load_public_context(&id, now_ms()))
        .await
        .ok()
        .flatten();
    match context {
        Some(context) => match serde_json::to_vec(&context) {
            Ok(body) => Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::CONTENT_LENGTH, body.len())
                .body(Body::from(body))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        },
        None => not_found().await,
    }
}

async fn get_frame(
    State(state): State<AppState>,
    Path((id, index)): Path<(String, String)>,
) -> Response {
    if !is_capture_session_id(&id) {
        return not_found().await;
    }
    let Ok(index) = index.parse::<usize>() else {
        return not_found().await;
    };
    if index == 0 {
        return not_found().await;
    }
    let store = state.store.clone();
    let frame = tokio::task::spawn_blocking(move || store.read_frame(&id, index, now_ms()))
        .await
        .ok()
        .flatten();
    match frame {
        Some(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/png")
            .header(header::CONTENT_LENGTH, bytes.len())
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        None => not_found().await,
    }
}

async fn not_found() -> Response {
    StatusCode::NOT_FOUND.into_response()
}

async fn no_store(request: Request<Body>, next: Next) -> Response {
    let mut response = next.run(request).await;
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
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::{CONTEXT_FILE, RECORDING_FILE, RecordingFile, StoredFrame};
    use crate::session_context::{
        SESSION_CONTEXT_SCHEMA_VERSION, SessionContext, SessionContextPage,
    };
    use axum::http::Request;
    use http_body_util::BodyExt;
    use std::fs;
    use tower::ServiceExt;

    const SESSION: &str = "cap_0123456789abcdefghijABCD";
    const TOKEN: &str = "artifact_token_0123456789abcdefghij";

    fn setup() -> (tempfile::TempDir, ArtifactStore) {
        let root = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        let store = ArtifactStore::open(root.path().to_path_buf()).unwrap();
        let directory = store.root().join(SESSION);
        fs::create_dir_all(directory.join("frames")).unwrap();
        fs::write(directory.join("frames/frame-01.png"), b"\x89PNG\r\n").unwrap();
        let recording = RecordingFile {
            session_id: SESSION.to_owned(),
            expires_at: now_ms() + 60_000,
            transcript_available: true,
            frames: vec![StoredFrame {
                index: 1,
                timestamp_ms: 1_000,
                caption: "marked".to_owned(),
                transcript: "Look here".to_owned(),
                path: "frames/frame-01.png".to_owned(),
            }],
        };
        fs::write(
            directory.join(RECORDING_FILE),
            serde_json::to_vec(&recording).unwrap(),
        )
        .unwrap();
        let context = SessionContext {
            schema_version: SESSION_CONTEXT_SCHEMA_VERSION,
            duration_ms: 5_000,
            page: SessionContextPage {
                initial_url: "https://app.example.test/".to_owned(),
                title: "Example".to_owned(),
            },
            viewport: None,
            environment: Vec::new(),
            context: Vec::new(),
            notes: Vec::new(),
            limitations: Vec::new(),
            actions: Vec::new(),
            narration: Vec::new(),
            annotations: Vec::new(),
            frames: vec![crate::artifacts::PublicFrame {
                index: 1,
                timestamp_ms: 1000,
                caption: "marked".to_owned(),
                transcript: "Look here".to_owned(),
            }],
        };
        fs::write(
            directory.join(CONTEXT_FILE),
            serde_json::to_vec(&context).unwrap(),
        )
        .unwrap();
        (root, store)
    }

    async fn request(
        app: &Router,
        uri: &str,
        token: Option<&str>,
        origin: Option<&str>,
    ) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let mut builder = Request::builder().uri(uri);
        if let Some(token) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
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

    #[tokio::test]
    async fn requires_the_artifact_bearer_token() {
        let (_root, store) = setup();
        let app = router(store, TOKEN.to_owned());
        let uri = format!("/recordings/{SESSION}");
        assert_eq!(
            request(&app, &uri, None, None).await.0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(&app, &uri, Some("wrong-token"), None).await.0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            request(&app, &uri, Some(TOKEN), Some("https://example.com"))
                .await
                .0,
            StatusCode::FORBIDDEN
        );
    }

    #[tokio::test]
    async fn returns_the_exact_detail_shape_and_no_cache_headers() {
        let (_root, store) = setup();
        let app = router(store, TOKEN.to_owned());
        let (status, headers, body) =
            request(&app, &format!("/recordings/{SESSION}"), Some(TOKEN), None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "frames": [{
                    "index": 1,
                    "timestampMs": 1000,
                    "caption": "marked",
                    "transcript": "Look here"
                }],
                "transcriptAvailable": true
            })
        );
    }

    #[tokio::test]
    async fn returns_bounded_session_context_without_cors() {
        let (_root, store) = setup();
        let app = router(store, TOKEN.to_owned());
        let (status, headers, body) = request(
            &app,
            &format!("/recordings/{SESSION}/context"),
            Some(TOKEN),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
        let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(value["schemaVersion"], 1);
        assert_eq!(value["page"]["title"], "Example");
        assert_eq!(value["frames"][0]["index"], 1);
    }

    #[tokio::test]
    async fn serves_only_known_frame_indices_without_cors() {
        let (_root, store) = setup();
        let app = router(store, TOKEN.to_owned());
        let (status, headers, body) = request(
            &app,
            &format!("/recordings/{SESSION}/frames/1"),
            Some(TOKEN),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "image/png");
        assert_eq!(body, b"\x89PNG\r\n");
        assert_eq!(
            request(
                &app,
                &format!("/recordings/{SESSION}/frames/2"),
                Some(TOKEN),
                None
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            request(
                &app,
                &format!("/recordings/{SESSION}/frames/../processor.json"),
                Some(TOKEN),
                None
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn expired_artifacts_are_not_served_and_are_removed() {
        let (_root, store) = setup();
        // Rewrite the metadata to an expired deadline.
        let directory = store.root().join(SESSION);
        let path = directory.join(RECORDING_FILE);
        let mut recording: RecordingFile =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        recording.expires_at = now_ms() - 1;
        fs::write(&path, serde_json::to_vec(&recording).unwrap()).unwrap();

        let app = router(store.clone(), TOKEN.to_owned());
        assert_eq!(
            request(&app, &format!("/recordings/{SESSION}"), Some(TOKEN), None)
                .await
                .0,
            StatusCode::NOT_FOUND
        );
        assert!(!directory.exists());
    }
}
