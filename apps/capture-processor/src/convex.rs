//! Server-only client for the Convex processor routes.
//!
//! Requests carry only the processor bearer token. A claimed job also carries
//! its opaque lease token on the source read and outcome write, so a worker
//! whose lease was replaced cannot read or overwrite the newer claim. The
//! processor never sends an `Origin`, never follows a redirect, and bounds
//! every response body.

use std::fmt;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;

use crate::archive::MAX_COMPRESSED_BYTES;
use crate::config::Config;
use crate::ids::{is_capture_claim_token, is_capture_session_id};

const MAX_CLAIM_BYTES: usize = 64 * 1024;
const CLAIM_PATH: &str = "/api/capture-upload/claim";
const SOURCE_PATH: &str = "/api/capture-upload/source";
const OUTCOME_PATH: &str = "/api/capture-upload/outcome";
const LEASE_HEADER: &str = "x-highlite-processor-lease";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetryClass {
    Source,
    Asr,
    Artifact,
    Internal,
}

impl RetryClass {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Source => "source",
            Self::Asr => "asr",
            Self::Artifact => "artifact",
            Self::Internal => "internal",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Processed,
    Failed,
    Retry(RetryClass),
}

impl Outcome {
    pub fn status(self) -> &'static str {
        match self {
            Self::Processed => "processed",
            Self::Failed => "failed",
            Self::Retry(_) => "retry",
        }
    }

    fn retry_class(self) -> Option<RetryClass> {
        match self {
            Self::Retry(class) => Some(class),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutcomeAck {
    Recorded,
    /// The row expired or is no longer live. The raw result is gone.
    Gone,
    /// A newer claim replaced this lease. The result must not be applied.
    Stale,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    pub session_id: String,
    /// Epoch milliseconds.
    pub expires_at: u64,
    /// Opaque, server-issued proof of this claim.
    pub lease_token: String,
    /// One-based attempt count persisted by the server.
    pub attempt: u64,
}

#[derive(Debug)]
pub enum ApiError {
    /// Credentials were rejected. Retrying cannot help.
    Auth,
    /// The source or row no longer exists.
    Gone,
    /// Another claim replaced this worker's lease.
    Stale,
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
            Self::Stale => "the processor claim is no longer current",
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
    /// Atomically claim one eligible job, or `None` when the queue is empty or
    /// every row is inside its persisted retry deadline or another live lease.
    async fn claim(&self) -> Result<Option<Job>, ApiError>;
    async fn source(&self, job: &Job) -> Result<Vec<u8>, ApiError>;
    async fn outcome(&self, job: &Job, status: Outcome) -> Result<OutcomeAck, ApiError>;
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaimResponse {
    job: Option<JobResponse>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobResponse {
    session_id: String,
    expires_at: u64,
    lease_token: String,
    attempt: u64,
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

fn validate_job(job: JobResponse) -> Result<Job, ApiError> {
    if !is_capture_session_id(&job.session_id)
        || job.expires_at == 0
        || !is_capture_claim_token(&job.lease_token)
        || job.attempt == 0
    {
        return Err(ApiError::InvalidResponse);
    }
    Ok(Job {
        session_id: job.session_id,
        expires_at: job.expires_at,
        lease_token: job.lease_token,
        attempt: job.attempt,
    })
}

/// Parse one bounded `/claim` body. The shared versioned fixture in
/// `fixtures/contracts/v1/processor-claim.json` exercises this exact codec.
fn parse_claim_body(bytes: &[u8]) -> Result<Option<Job>, ApiError> {
    if bytes.len() > MAX_CLAIM_BYTES {
        return Err(ApiError::InvalidResponse);
    }
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| ApiError::InvalidResponse)?;
    // `job` is always explicit on the wire: a missing member is a malformed
    // response, while an explicit null means the queue is empty.
    if !value
        .as_object()
        .is_some_and(|object| object.contains_key("job"))
    {
        return Err(ApiError::InvalidResponse);
    }
    let body: ClaimResponse =
        serde_json::from_value(value).map_err(|_| ApiError::InvalidResponse)?;
    body.job.map(validate_job).transpose()
}

/// Map an outcome response status to the client's acknowledgement. A conflict
/// means a newer claim replaced this worker; it is not a network failure.
fn outcome_ack(status: StatusCode) -> Result<OutcomeAck, ApiError> {
    match status {
        StatusCode::OK | StatusCode::NO_CONTENT => Ok(OutcomeAck::Recorded),
        StatusCode::NOT_FOUND => Ok(OutcomeAck::Gone),
        StatusCode::CONFLICT => Ok(OutcomeAck::Stale),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(ApiError::Auth),
        status => Err(ApiError::transient(status)),
    }
}

#[async_trait]
impl ProcessorApi for ConvexClient {
    async fn claim(&self) -> Result<Option<Job>, ApiError> {
        let url = self.endpoint(CLAIM_PATH, None)?;
        let response = self.send(self.client.post(url)).await?;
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
        parse_claim_body(&bytes)
    }

    async fn source(&self, job: &Job) -> Result<Vec<u8>, ApiError> {
        if !is_capture_session_id(&job.session_id) || !is_capture_claim_token(&job.lease_token) {
            return Err(ApiError::InvalidResponse);
        }
        let url = self.endpoint(SOURCE_PATH, Some(&job.session_id))?;
        let mut response = self
            .send(self.client.get(url).header(LEASE_HEADER, &job.lease_token))
            .await?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::NOT_FOUND => return Err(ApiError::Gone),
            StatusCode::CONFLICT => return Err(ApiError::Stale),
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

    async fn outcome(&self, job: &Job, status: Outcome) -> Result<OutcomeAck, ApiError> {
        if !is_capture_session_id(&job.session_id) || !is_capture_claim_token(&job.lease_token) {
            return Err(ApiError::InvalidResponse);
        }
        let mut url = self.endpoint(OUTCOME_PATH, Some(&job.session_id))?;
        url.query_pairs_mut().append_pair("status", status.status());
        if let Some(class) = status.retry_class() {
            url.query_pairs_mut().append_pair("class", class.as_str());
        }
        let response = self
            .send(self.client.post(url).header(LEASE_HEADER, &job.lease_token))
            .await?;
        outcome_ack(response.status())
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
            asr: AsrConfig::fixture(),
            limits: ArchiveLimits::default(),
        }
    }

    #[test]
    fn builds_the_documented_paths_without_a_path_prefix() {
        let client = ConvexClient::new(&config()).unwrap();
        assert_eq!(
            client.endpoint(CLAIM_PATH, None).unwrap().as_str(),
            "https://example.convex.site/api/capture-upload/claim"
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
        lease: Option<String>,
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
            lease: headers
                .get(LEASE_HEADER)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
        });
    }

    const SESSION: &str = "cap_0123456789abcdefghijABCD";
    const LEASE: &str = "clm_0123456789abcdefghijABCDEFGH";

    async fn fake_claim(
        axum::extract::State(seen): axum::extract::State<SeenLog>,
        headers: axum::http::HeaderMap,
    ) -> axum::Json<serde_json::Value> {
        record(&headers, &seen, CLAIM_PATH.to_owned(), None);
        axum::Json(serde_json::json!({
            "job": {
                "sessionId": SESSION,
                "expiresAt": chrono_like_future(),
                "leaseToken": LEASE,
                "attempt": 2
            }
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
    async fn claims_and_talks_to_the_documented_routes_with_server_only_headers() {
        use axum::routing::{get, post};

        let seen: SeenLog = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let app = axum::Router::new()
            .route(CLAIM_PATH, post(fake_claim))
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

        let job = client.claim().await.unwrap().expect("a claimed job");
        assert_eq!(job.session_id, SESSION);
        assert_eq!(job.lease_token, LEASE);
        assert_eq!(job.attempt, 2);
        assert_eq!(client.source(&job).await.unwrap(), b"PK\x03\x04source");
        assert_eq!(
            client
                .outcome(&job, Outcome::Retry(RetryClass::Asr))
                .await
                .unwrap(),
            OutcomeAck::Recorded
        );

        server.abort();
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0].path, CLAIM_PATH);
        assert_eq!(seen[1].path, SOURCE_PATH);
        assert_eq!(
            seen[1].query.as_deref(),
            Some("id=cap_0123456789abcdefghijABCD")
        );
        assert_eq!(seen[2].path, OUTCOME_PATH);
        assert_eq!(
            seen[2].query.as_deref(),
            Some("id=cap_0123456789abcdefghijABCD&status=retry&class=asr")
        );
        for request in seen.iter() {
            assert_eq!(
                request.authorization.as_deref(),
                Some("Bearer pppppppppppppppppppppppppppppppp")
            );
            assert!(request.origin.is_none());
        }
        assert_eq!(seen[0].lease, None);
        assert_eq!(seen[1].lease.as_deref(), Some(LEASE));
        assert_eq!(seen[2].lease.as_deref(), Some(LEASE));
    }

    #[test]
    fn rejects_an_invalid_claim_shape() {
        for job in [
            JobResponse {
                session_id: SESSION.to_owned(),
                expires_at: 0,
                lease_token: LEASE.to_owned(),
                attempt: 1,
            },
            JobResponse {
                session_id: SESSION.to_owned(),
                expires_at: 1,
                lease_token: "cap_bad".to_owned(),
                attempt: 1,
            },
            JobResponse {
                session_id: SESSION.to_owned(),
                expires_at: 1,
                lease_token: LEASE.to_owned(),
                attempt: 0,
            },
        ] {
            assert!(validate_job(job).is_err());
        }
    }

    const CLAIM_SUITE: &str = include_str!("../../../fixtures/contracts/v1/processor-claim.json");
    const OUTCOME_SUITE: &str =
        include_str!("../../../fixtures/contracts/v1/processor-outcome.json");
    const RECOVERY_SUITE: &str =
        include_str!("../../../fixtures/contracts/v1/processor-recovery.json");

    #[derive(serde::Deserialize)]
    struct ClaimSuite {
        contract: String,
        version: u32,
        valid: Vec<ClaimCase>,
        invalid: Vec<ClaimCase>,
    }

    #[derive(serde::Deserialize)]
    struct ClaimCase {
        name: String,
        #[serde(default)]
        response: Option<serde_json::Value>,
        #[serde(default)]
        raw: Option<String>,
        #[serde(default, rename = "expectJob")]
        expect_job: Option<ExpectedJob>,
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ExpectedJob {
        session_id: String,
        expires_at: u64,
        lease_token: String,
        attempt: u64,
    }

    impl ClaimCase {
        fn bytes(&self) -> Vec<u8> {
            match (&self.raw, &self.response) {
                (Some(raw), _) => raw.as_bytes().to_vec(),
                (None, Some(response)) => serde_json::to_vec(response).unwrap(),
                (None, None) => panic!("claim case {} has no body", self.name),
            }
        }
    }

    #[test]
    fn shared_claim_fixture_matches_the_client_codec() {
        let suite: ClaimSuite = serde_json::from_str(CLAIM_SUITE).unwrap();
        assert_eq!(suite.contract, "processor-claim");
        assert_eq!(suite.version, 1);

        for case in suite.valid {
            let parsed =
                parse_claim_body(&case.bytes()).unwrap_or_else(|_| panic!("{}", case.name));
            match (parsed, case.expect_job) {
                (None, None) => {}
                (Some(job), Some(expected)) => {
                    assert_eq!(job.session_id, expected.session_id, "{}", case.name);
                    assert_eq!(job.expires_at, expected.expires_at, "{}", case.name);
                    assert_eq!(job.lease_token, expected.lease_token, "{}", case.name);
                    assert_eq!(job.attempt, expected.attempt, "{}", case.name);
                }
                _ => panic!("{} did not match the expected job presence", case.name),
            }
        }

        for case in suite.invalid {
            assert!(
                parse_claim_body(&case.bytes()).is_err(),
                "{} must be rejected",
                case.name
            );
        }
    }

    #[derive(serde::Deserialize)]
    struct OutcomeSuite {
        contract: String,
        version: u32,
        outcomes: Vec<OutcomeCase>,
        acks: Vec<AckCase>,
    }

    #[derive(serde::Deserialize)]
    struct OutcomeCase {
        name: String,
        status: String,
        class: Option<String>,
    }

    #[derive(serde::Deserialize)]
    struct AckCase {
        name: String,
        #[serde(rename = "httpStatus")]
        http_status: u16,
        ack: Option<String>,
        error: Option<String>,
    }

    fn fixture_retry_class(name: &str) -> RetryClass {
        match name {
            "source" => RetryClass::Source,
            "asr" => RetryClass::Asr,
            "artifact" => RetryClass::Artifact,
            "internal" => RetryClass::Internal,
            _ => panic!("unknown retry class {name}"),
        }
    }

    #[test]
    fn shared_outcome_fixture_matches_the_client_codec() {
        let suite: OutcomeSuite = serde_json::from_str(OUTCOME_SUITE).unwrap();
        assert_eq!(suite.contract, "processor-outcome");
        assert_eq!(suite.version, 1);

        for case in suite.outcomes {
            let outcome = match case.status.as_str() {
                "processed" => Outcome::Processed,
                "failed" => Outcome::Failed,
                "retry" => Outcome::Retry(fixture_retry_class(
                    case.class.as_deref().expect("retry needs a class"),
                )),
                status => panic!("unknown outcome status {status}"),
            };
            assert_eq!(outcome.status(), case.status, "{}", case.name);
            assert_eq!(
                outcome.retry_class().map(RetryClass::as_str),
                case.class.as_deref(),
                "{}",
                case.name
            );
        }

        for case in suite.acks {
            let status = StatusCode::from_u16(case.http_status).unwrap();
            let ack = outcome_ack(status);
            match case.ack.as_deref() {
                Some("recorded") => {
                    assert_eq!(ack.unwrap(), OutcomeAck::Recorded, "{}", case.name)
                }
                Some("gone") => assert_eq!(ack.unwrap(), OutcomeAck::Gone, "{}", case.name),
                Some("stale") => assert_eq!(ack.unwrap(), OutcomeAck::Stale, "{}", case.name),
                Some(value) => panic!("unknown ack {value}"),
                None => match case.error.as_deref() {
                    Some("auth") => assert!(matches!(ack, Err(ApiError::Auth)), "{}", case.name),
                    Some("transient") => {
                        assert!(matches!(ack, Err(ApiError::Transient(_))), "{}", case.name)
                    }
                    Some(value) => panic!("unknown error {value}"),
                    None => panic!("{} has no expectation", case.name),
                },
            }
        }
    }

    #[derive(serde::Deserialize)]
    struct RecoverySuite {
        contract: String,
        version: u32,
        lease: RecoveryLease,
        retry: RecoveryRetry,
    }

    #[derive(serde::Deserialize)]
    struct RecoveryLease {
        #[serde(rename = "expiredLeaseOutcomeHttp")]
        expired_lease_outcome_http: u16,
        #[serde(rename = "replacementOutcomeHttp")]
        replacement_outcome_http: u16,
    }

    #[derive(serde::Deserialize)]
    struct RecoveryRetry {
        classes: Vec<String>,
        #[serde(rename = "acceptedHttp")]
        accepted_http: u16,
        #[serde(rename = "lostAckHttp")]
        lost_ack_http: u16,
        #[serde(rename = "terminalAt")]
        terminal_at: u32,
    }

    #[test]
    fn shared_recovery_fixture_matches_the_client_status_mapping() {
        let suite: RecoverySuite = serde_json::from_str(RECOVERY_SUITE).unwrap();
        assert_eq!(suite.contract, "processor-recovery");
        assert_eq!(suite.version, 1);

        let ack = |status: u16| outcome_ack(StatusCode::from_u16(status).unwrap());
        assert_eq!(
            ack(suite.lease.expired_lease_outcome_http).unwrap(),
            OutcomeAck::Stale
        );
        assert_eq!(
            ack(suite.lease.replacement_outcome_http).unwrap(),
            OutcomeAck::Recorded
        );
        assert_eq!(
            ack(suite.retry.accepted_http).unwrap(),
            OutcomeAck::Recorded
        );
        assert_eq!(ack(suite.retry.lost_ack_http).unwrap(), OutcomeAck::Stale);

        let implemented: Vec<&str> = suite
            .retry
            .classes
            .iter()
            .map(|class| fixture_retry_class(class).as_str())
            .collect();
        assert_eq!(
            implemented,
            vec!["source", "asr", "artifact", "internal"],
            "the recovery fixture lists every retry class"
        );
        assert_eq!(
            suite.retry.terminal_at, 5,
            "the fixture records the finite retry ceiling"
        );
    }
}
