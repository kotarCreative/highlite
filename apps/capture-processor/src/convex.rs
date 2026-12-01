//! Server-only client for the Convex processor routes.
//!
//! Requests carry only the processor bearer token. The processor never sends
//! an `Origin`, never follows a redirect, and bounds every response body.

use std::fmt;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;

use crate::archive::MAX_COMPRESSED_BYTES;
use crate::config::Config;
use crate::ids::is_capture_session_id;

const MAX_JOBS_PER_POLL: usize = 100;
const WORK_PATH: &str = "/api/capture-upload/work";
const SOURCE_PATH: &str = "/api/capture-upload/source";
const OUTCOME_PATH: &str = "/api/capture-upload/outcome";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Processed,
    Failed,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Processed => "processed",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutcomeAck {
    Recorded,
    /// The row expired or is no longer live. The raw result is gone.
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    pub session_id: String,
    /// Epoch milliseconds.
    pub expires_at: u64,
}

#[derive(Debug)]
pub enum ApiError {
    /// Credentials were rejected. Retrying cannot help.
    Auth,
    /// The source or row no longer exists.
    Gone,
    /// The source is larger than the contract allows.
    TooLarge,
    /// A bounded server response could not be understood.
    InvalidResponse,
    /// A network, server, or rate-limit failure worth retrying later.
    Transient(String),
}

impl fmt::Display for ApiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Auth => "processor credentials were rejected",
            Self::Gone => "the source is no longer available",
            Self::TooLarge => "the source exceeds the download bound",
            Self::InvalidResponse => "the processor response was invalid",
            Self::Transient(_) => "a transient processor request failed",
        })
    }
}

impl std::error::Error for ApiError {}

impl ApiError {
    pub fn is_fatal(&self) -> bool {
        matches!(self, Self::Auth)
    }

    fn transient(status: StatusCode) -> Self {
        Self::Transient(format!("server returned {}", status.as_u16()))
    }
}

#[async_trait]
pub trait ProcessorApi: Send + Sync {
    async fn work(&self) -> Result<Vec<Job>, ApiError>;
    async fn source(&self, session_id: &str) -> Result<Vec<u8>, ApiError>;
    async fn outcome(&self, session_id: &str, status: Outcome) -> Result<OutcomeAck, ApiError>;
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkResponse {
    jobs: Vec<JobResponse>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobResponse {
    session_id: String,
    expires_at: u64,
}

pub struct ConvexClient {
    client: Client,
    base: Url,
    token: String,
}

impl ConvexClient {
    pub fn new(config: &Config) -> Result<Self, ApiError> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| ApiError::Transient("could not build HTTP client".to_owned()))?;
        Ok(Self {
            client,
            base: config.convex_site.clone(),
            token: config.processor_token.clone(),
        })
    }

    fn endpoint(&self, path: &str, session_id: Option<&str>) -> Result<Url, ApiError> {
        let mut url = self.base.clone();
        url.set_path(path);
        if let Some(session_id) = session_id {
            url.query_pairs_mut().append_pair("id", session_id);
        }
        Ok(url)
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<reqwest::Response, ApiError> {
        request
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|error| ApiError::Transient(error.to_string()))
    }
}

#[async_trait]
impl ProcessorApi for ConvexClient {
    async fn work(&self) -> Result<Vec<Job>, ApiError> {
        let url = self.endpoint(WORK_PATH, None)?;
        let response = self.send(self.client.get(url)).await?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(ApiError::Auth),
            StatusCode::NOT_FOUND => return Err(ApiError::InvalidResponse),
            status => return Err(ApiError::transient(status)),
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| ApiError::InvalidResponse)?;
        if bytes.len() > 1024 * 1024 {
            return Err(ApiError::InvalidResponse);
        }
        let body: WorkResponse =
            serde_json::from_slice(&bytes).map_err(|_| ApiError::InvalidResponse)?;
        if body.jobs.len() > MAX_JOBS_PER_POLL {
            return Err(ApiError::InvalidResponse);
        }
        let mut jobs = Vec::with_capacity(body.jobs.len());
        for job in body.jobs {
            if !is_capture_session_id(&job.session_id) || job.expires_at == 0 {
                return Err(ApiError::InvalidResponse);
            }
            jobs.push(Job {
                session_id: job.session_id,
                expires_at: job.expires_at,
            });
        }
        // The server promises oldest first; enforce it so a bounded list is
        // processed in a deterministic order even if that changes.
        jobs.sort_by_key(|job| job.expires_at);
        Ok(jobs)
    }

    async fn source(&self, session_id: &str) -> Result<Vec<u8>, ApiError> {
        if !is_capture_session_id(session_id) {
            return Err(ApiError::InvalidResponse);
        }
        let url = self.endpoint(SOURCE_PATH, Some(session_id))?;
        let mut response = self.send(self.client.get(url)).await?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::NOT_FOUND => return Err(ApiError::Gone),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(ApiError::Auth),
            status => return Err(ApiError::transient(status)),
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_COMPRESSED_BYTES)
        {
            return Err(ApiError::TooLarge);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| ApiError::Transient("source body failed".to_owned()))?
        {
            if bytes.len().saturating_add(chunk.len()) as u64 > MAX_COMPRESSED_BYTES {
                return Err(ApiError::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    async fn outcome(&self, session_id: &str, status: Outcome) -> Result<OutcomeAck, ApiError> {
        if !is_capture_session_id(session_id) {
            return Err(ApiError::InvalidResponse);
        }
        let mut url = self.endpoint(OUTCOME_PATH, Some(session_id))?;
        url.query_pairs_mut().append_pair("status", status.as_str());
        let response = self.send(self.client.post(url)).await?;
        match response.status() {
            StatusCode::OK | StatusCode::NO_CONTENT => Ok(OutcomeAck::Recorded),
            StatusCode::NOT_FOUND => Ok(OutcomeAck::Gone),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(ApiError::Auth),
            status => Err(ApiError::transient(status)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::ArchiveLimits;
    use crate::config::AsrConfig;
    use std::net::SocketAddr;
    use std::path::PathBuf;

    fn config() -> Config {
        Config {
            convex_site: Url::parse("https://example.convex.site").unwrap(),
            processor_token: "p".repeat(32),
            artifact_token: "a".repeat(32),
            artifact_dir: PathBuf::from("/tmp/not-used"),
            bind: "127.0.0.1:8789".parse::<SocketAddr>().unwrap(),
            poll_interval: Duration::from_secs(1),
            reap_interval: Duration::from_secs(60),
            asr: AsrConfig::disabled(),
            limits: ArchiveLimits::default(),
        }
    }

    #[test]
    fn builds_the_documented_paths_without_a_path_prefix() {
        let client = ConvexClient::new(&config()).unwrap();
        assert_eq!(
            client.endpoint(WORK_PATH, None).unwrap().as_str(),
            "https://example.convex.site/api/capture-upload/work"
        );
        assert_eq!(
            client
                .endpoint(SOURCE_PATH, Some("cap_0123456789abcdefghijABCD"))
                .unwrap()
                .as_str(),
            "https://example.convex.site/api/capture-upload/source?id=cap_0123456789abcdefghijABCD"
        );
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct Seen {
        path: String,
        query: Option<String>,
        authorization: Option<String>,
        origin: Option<String>,
    }

    type SeenLog = std::sync::Arc<std::sync::Mutex<Vec<Seen>>>;

    fn record(
        headers: &axum::http::HeaderMap,
        seen: &SeenLog,
        path: String,
        query: Option<String>,
    ) {
        seen.lock().unwrap().push(Seen {
            path,
            query,
            authorization: headers
                .get(axum::http::header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
            origin: headers
                .get(axum::http::header::ORIGIN)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
        });
    }

    async fn fake_work(
        axum::extract::State(seen): axum::extract::State<SeenLog>,
        headers: axum::http::HeaderMap,
    ) -> axum::Json<serde_json::Value> {
        record(&headers, &seen, WORK_PATH.to_owned(), None);
        axum::Json(serde_json::json!({
            "jobs": [{
                "sessionId": "cap_0123456789abcdefghijABCD",
                "expiresAt": chrono_like_future()
            }]
        }))
    }

    async fn fake_source(
        axum::extract::State(seen): axum::extract::State<SeenLog>,
        axum::extract::RawQuery(query): axum::extract::RawQuery,
        headers: axum::http::HeaderMap,
    ) -> impl axum::response::IntoResponse {
        record(&headers, &seen, SOURCE_PATH.to_owned(), query);
        (
            [(axum::http::header::CONTENT_TYPE, "application/zip")],
            b"PK\x03\x04source".to_vec(),
        )
    }

    async fn fake_outcome(
        axum::extract::State(seen): axum::extract::State<SeenLog>,
        axum::extract::RawQuery(query): axum::extract::RawQuery,
        headers: axum::http::HeaderMap,
    ) -> axum::http::StatusCode {
        record(&headers, &seen, OUTCOME_PATH.to_owned(), query);
        axum::http::StatusCode::NO_CONTENT
    }

    fn chrono_like_future() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
            + 60_000
    }

    #[tokio::test]
    async fn talks_to_the_documented_routes_with_server_only_headers() {
        use axum::routing::{get, post};

        let seen: SeenLog = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let app = axum::Router::new()
            .route(WORK_PATH, get(fake_work))
            .route(SOURCE_PATH, get(fake_source))
            .route(OUTCOME_PATH, post(fake_outcome))
            .with_state(seen.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let mut config = config();
        config.convex_site = Url::parse(&format!("http://{address}")).unwrap();
        let client = ConvexClient::new(&config).unwrap();
        let session = "cap_0123456789abcdefghijABCD";

        let jobs = client.work().await.unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].session_id, session);
        assert_eq!(client.source(session).await.unwrap(), b"PK\x03\x04source");
        assert_eq!(
            client.outcome(session, Outcome::Processed).await.unwrap(),
            OutcomeAck::Recorded
        );

        server.abort();
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0].path, WORK_PATH);
        assert_eq!(seen[1].path, SOURCE_PATH);
        assert_eq!(
            seen[1].query.as_deref(),
            Some("id=cap_0123456789abcdefghijABCD")
        );
        assert_eq!(seen[2].path, OUTCOME_PATH);
        assert_eq!(
            seen[2].query.as_deref(),
            Some("id=cap_0123456789abcdefghijABCD&status=processed")
        );
        for request in seen.iter() {
            assert_eq!(
                request.authorization.as_deref(),
                Some("Bearer pppppppppppppppppppppppppppppppp")
            );
            assert!(request.origin.is_none());
        }
    }
}
