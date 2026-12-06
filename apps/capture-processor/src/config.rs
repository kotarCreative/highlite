//! Startup configuration.
//!
//! Every value is server-side. The processor has two independent credentials:
//! the Convex processor token (queue/source/outcome) and the artifact read
//! token (the small `/recordings/...` read surface). Sharing or reusing either
//! is rejected before the service starts.

use std::env;
use std::fmt;
use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::Url;

use crate::archive::ArchiveLimits;
use crate::ids::is_valid_secret;

const PROCESSOR_TOKEN_ENV: &str = "HIGHLITE_CAPTURE_PROCESSOR_TOKEN";
const CONVEX_SITE_ENV: &str = "HIGHLITE_CAPTURE_CONVEX_SITE";
const ARTIFACT_TOKEN_ENV: &str = "HIGHLITE_CAPTURE_ARTIFACT_TOKEN";
const ARTIFACT_DIR_ENV: &str = "HIGHLITE_CAPTURE_ARTIFACT_DIR";
const ARTIFACT_BIND_ENV: &str = "HIGHLITE_CAPTURE_ARTIFACT_BIND";
const ALLOW_NON_LOOPBACK_ENV: &str = "HIGHLITE_CAPTURE_ARTIFACT_ALLOW_NON_LOOPBACK";
const POLL_INTERVAL_ENV: &str = "HIGHLITE_CAPTURE_POLL_INTERVAL_SECONDS";
const REAP_INTERVAL_ENV: &str = "HIGHLITE_CAPTURE_ARTIFACT_REAP_INTERVAL_SECONDS";
const LANGUAGE_ENV: &str = "HIGHLITE_CAPTURE_LANGUAGE";
const COMPILER_BIN_ENV: &str = "HIGHLITE_COMPILER_BIN";
const ASR_TIMEOUT_ENV: &str = "HIGHLITE_CAPTURE_ASR_TIMEOUT_SECONDS";

const EPHEMERAL_BIND_ENV: &str = "HIGHLITE_EPHEMERAL_BIND";
const EPHEMERAL_ALLOW_NON_LOOPBACK_ENV: &str = "HIGHLITE_EPHEMERAL_ALLOW_NON_LOOPBACK";
const EPHEMERAL_MAX_CONCURRENCY_ENV: &str = "HIGHLITE_EPHEMERAL_MAX_CONCURRENCY";
const EPHEMERAL_TIMEOUT_ENV: &str = "HIGHLITE_EPHEMERAL_TIMEOUT_SECONDS";
const EPHEMERAL_MAX_REQUEST_BYTES_ENV: &str = "HIGHLITE_EPHEMERAL_MAX_REQUEST_BYTES";
const EPHEMERAL_WORK_DIR_ENV: &str = "HIGHLITE_EPHEMERAL_WORK_DIR";
const EPHEMERAL_PORTAL_ORIGIN_ENV: &str = "HIGHLITE_EPHEMERAL_PORTAL_ORIGIN";

pub const DEFAULT_BIND: &str = "127.0.0.1:8789";
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(15);
pub const DEFAULT_REAP_INTERVAL: Duration = Duration::from_secs(3600);
pub const DEFAULT_ASR_TIMEOUT: Duration = Duration::from_secs(600);

pub const DEFAULT_EPHEMERAL_BIND: &str = "127.0.0.1:8790";
pub const DEFAULT_EPHEMERAL_MAX_CONCURRENCY: usize = 2;
pub const MAX_EPHEMERAL_CONCURRENCY: usize = 32;
pub const DEFAULT_EPHEMERAL_TIMEOUT: Duration = Duration::from_secs(600);
pub const DEFAULT_EPHEMERAL_MAX_REQUEST_BYTES: usize = 12 * 1024 * 1024;
pub const MIN_EPHEMERAL_MAX_REQUEST_BYTES: usize = 1024;

#[derive(Debug, Clone)]
pub struct ConfigError {
    message: String,
}

impl ConfigError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ConfigError {}

/// Local Parakeet speech-to-text configuration for portal recordings.
#[derive(Debug, Clone)]
pub struct AsrConfig {
    pub language: Option<String>,
    pub compiler_bin: PathBuf,
    pub parakeet_bin: Option<PathBuf>,
    pub parakeet_model: PathBuf,
    pub timeout: Duration,
}

#[cfg(test)]
impl AsrConfig {
    pub(crate) fn fixture() -> Self {
        Self {
            language: None,
            compiler_bin: PathBuf::from("/nonexistent/highlite-compiler"),
            parakeet_bin: None,
            parakeet_model: PathBuf::from("/nonexistent/parakeet.gguf"),
            timeout: DEFAULT_ASR_TIMEOUT,
        }
    }
}

#[derive(Clone)]
pub struct Config {
    pub convex_site: Url,
    pub processor_token: String,
    pub artifact_token: String,
    pub artifact_dir: PathBuf,
    pub bind: SocketAddr,
    pub poll_interval: Duration,
    pub reap_interval: Duration,
    pub asr: AsrConfig,
    pub limits: ArchiveLimits,
}

impl fmt::Debug for Config {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Config")
            .field("convex_site", &self.convex_site.as_str())
            .field("processor_token", &"<redacted>")
            .field("artifact_token", &"<redacted>")
            .field("artifact_dir", &self.artifact_dir)
            .field("bind", &self.bind)
            .field("poll_interval", &self.poll_interval)
            .field("reap_interval", &self.reap_interval)
            .field("asr", &self.asr)
            .field("limits", &self.limits)
            .finish()
    }
}

fn required(name: &str) -> Result<String, ConfigError> {
    match env::var(name) {
        Ok(value) if !value.trim().is_empty() => Ok(value.trim().to_owned()),
        _ => Err(ConfigError::new(format!("{name} is required"))),
    }
}

pub(crate) fn optional(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

pub(crate) fn parse_seconds(
    name: &str,
    default: Duration,
    min: u64,
    max: u64,
) -> Result<Duration, ConfigError> {
    let Some(raw) = optional(name) else {
        return Ok(default);
    };
    let seconds: u64 = raw
        .parse()
        .map_err(|_| ConfigError::new(format!("{name} must be an integer number of seconds")))?;
    if !(min..=max).contains(&seconds) {
        return Err(ConfigError::new(format!(
            "{name} must be between {min} and {max} seconds"
        )));
    }
    Ok(Duration::from_secs(seconds))
}

pub(crate) fn parse_usize(
    name: &str,
    default: usize,
    min: usize,
    max: usize,
) -> Result<usize, ConfigError> {
    let Some(raw) = optional(name) else {
        return Ok(default);
    };
    let value: usize = raw
        .parse()
        .map_err(|_| ConfigError::new(format!("{name} must be an integer")))?;
    if !(min..=max).contains(&value) {
        return Err(ConfigError::new(format!(
            "{name} must be between {min} and {max}"
        )));
    }
    Ok(value)
}

fn is_loopback_host(host: &str) -> bool {
    let unbracketed = host
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'))
        .unwrap_or(host);
    unbracketed == "localhost"
        || unbracketed
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

/// Accept only a bare deployment site origin. No path, query, fragment,
/// credentials, or non-loopback plain HTTP.
pub fn parse_convex_site(raw: &str) -> Result<Url, ConfigError> {
    let url = Url::parse(raw)
        .map_err(|_| ConfigError::new(format!("{CONVEX_SITE_ENV} is not a valid URL")))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ConfigError::new(format!(
            "{CONVEX_SITE_ENV} must not contain credentials"
        )));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(ConfigError::new(format!(
            "{CONVEX_SITE_ENV} must not contain a query or fragment"
        )));
    }
    if !matches!(url.path(), "" | "/") {
        return Err(ConfigError::new(format!(
            "{CONVEX_SITE_ENV} must be an origin without a path"
        )));
    }
    let Some(host) = url.host_str() else {
        return Err(ConfigError::new(format!(
            "{CONVEX_SITE_ENV} must include a host"
        )));
    };
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(host) => {}
        "http" => {
            return Err(ConfigError::new(format!(
                "{CONVEX_SITE_ENV} must use HTTPS unless it is a loopback development origin"
            )));
        }
        _ => {
            return Err(ConfigError::new(format!(
                "{CONVEX_SITE_ENV} must use HTTPS or loopback HTTP"
            )));
        }
    }
    let mut normalized = url;
    normalized.set_path("");
    Ok(normalized)
}

fn prepare_artifact_dir(raw: &str) -> Result<PathBuf, ConfigError> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(ConfigError::new(format!(
            "{ARTIFACT_DIR_ENV} must be an absolute path"
        )));
    }
    if path.exists() {
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| ConfigError::new(format!("{ARTIFACT_DIR_ENV} could not be inspected")))?;
        if metadata.file_type().is_symlink() {
            return Err(ConfigError::new(format!(
                "{ARTIFACT_DIR_ENV} must not be a symbolic link"
            )));
        }
        if !metadata.is_dir() {
            return Err(ConfigError::new(format!(
                "{ARTIFACT_DIR_ENV} must be a directory"
            )));
        }
    } else {
        fs::create_dir_all(&path)
            .map_err(|_| ConfigError::new(format!("{ARTIFACT_DIR_ENV} could not be created")))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o700));
        }
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| ConfigError::new(format!("{ARTIFACT_DIR_ENV} could not be resolved")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::symlink_metadata(&canonical)
            .map_err(|_| ConfigError::new(format!("{ARTIFACT_DIR_ENV} could not be inspected")))?
            .permissions()
            .mode();
        if mode & 0o077 != 0 {
            return Err(ConfigError::new(format!(
                "{ARTIFACT_DIR_ENV} must not be group- or world-accessible; run chmod 700"
            )));
        }
    }
    Ok(canonical)
}

pub(crate) fn parse_bind(
    name: &str,
    raw: &str,
    allow_env: &str,
    allow_non_loopback: bool,
) -> Result<SocketAddr, ConfigError> {
    let bind: SocketAddr = raw
        .parse()
        .map_err(|_| ConfigError::new(format!("{name} must be an IP:port")))?;
    if !bind.ip().is_loopback() && !allow_non_loopback {
        return Err(ConfigError::new(format!(
            "{name} must be loopback unless {allow_env}=1"
        )));
    }
    Ok(bind)
}

fn resolve_executable(value: &str) -> Option<PathBuf> {
    let path = Path::new(value);
    if path.components().count() > 1 {
        return path.is_file().then(|| path.to_path_buf());
    }
    let search = env::var_os("PATH")?;
    env::split_paths(&search)
        .map(|directory| directory.join(value))
        .find(|candidate| candidate.is_file())
}

fn require_file(name: &str, path: &Path) -> Result<PathBuf, ConfigError> {
    let canonical = path
        .canonicalize()
        .map_err(|_| ConfigError::new(format!("{name} does not exist at the configured path")))?;
    if !canonical.is_file() {
        return Err(ConfigError::new(format!("{name} must be a regular file")));
    }
    Ok(canonical)
}

impl AsrConfig {
    /// Read the shared local compiler/ASR configuration. Both the queue
    /// processor and the ephemeral render service use this same pipeline.
    pub fn from_env() -> Result<Self, ConfigError> {
        let compiler_raw =
            optional(COMPILER_BIN_ENV).unwrap_or_else(|| "highlite-compiler".to_owned());
        let compiler_bin = resolve_executable(&compiler_raw).ok_or_else(|| {
            ConfigError::new(format!(
                "{COMPILER_BIN_ENV} must name the canonical highlite-compiler binary"
            ))
        })?;
        let model = required("HIGHLITE_PARAKEET_MODEL")?;
        let parakeet_model = require_file("HIGHLITE_PARAKEET_MODEL", Path::new(&model))?;
        let parakeet_bin = optional("HIGHLITE_PARAKEET_BIN")
            .map(|value| {
                resolve_executable(&value).ok_or_else(|| {
                    ConfigError::new("HIGHLITE_PARAKEET_BIN does not resolve to a file")
                })
            })
            .transpose()?;
        Ok(Self {
            language: optional(LANGUAGE_ENV),
            compiler_bin,
            parakeet_bin,
            parakeet_model,
            timeout: parse_seconds(ASR_TIMEOUT_ENV, DEFAULT_ASR_TIMEOUT, 1, 86_400)?,
        })
    }
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let processor_token = required(PROCESSOR_TOKEN_ENV)?;
        if !is_valid_secret(&processor_token) {
            return Err(ConfigError::new(format!(
                "{PROCESSOR_TOKEN_ENV} must be 32-512 URL-safe characters"
            )));
        }
        let artifact_token = required(ARTIFACT_TOKEN_ENV)?;
        if !is_valid_secret(&artifact_token) {
            return Err(ConfigError::new(format!(
                "{ARTIFACT_TOKEN_ENV} must be 32-512 URL-safe characters"
            )));
        }
        if artifact_token == processor_token {
            return Err(ConfigError::new(
                "the processor and artifact read tokens must be independent",
            ));
        }

        let convex_site = parse_convex_site(&required(CONVEX_SITE_ENV)?)?;
        let artifact_dir = prepare_artifact_dir(&required(ARTIFACT_DIR_ENV)?)?;
        let allow_non_loopback = optional(ALLOW_NON_LOOPBACK_ENV).as_deref() == Some("1");
        let bind = parse_bind(
            ARTIFACT_BIND_ENV,
            optional(ARTIFACT_BIND_ENV)
                .as_deref()
                .unwrap_or(DEFAULT_BIND),
            ALLOW_NON_LOOPBACK_ENV,
            allow_non_loopback,
        )?;
        let poll_interval = parse_seconds(POLL_INTERVAL_ENV, DEFAULT_POLL_INTERVAL, 1, 3600)?;
        let reap_interval = parse_seconds(REAP_INTERVAL_ENV, DEFAULT_REAP_INTERVAL, 60, 86_400)?;

        Ok(Self {
            convex_site,
            processor_token,
            artifact_token,
            artifact_dir,
            bind,
            poll_interval,
            reap_interval,
            asr: AsrConfig::from_env()?,
            limits: ArchiveLimits::default(),
        })
    }
}

/// Configuration for the anonymous, ephemeral compile endpoint.
///
/// This service has no Convex queue, no persistent artifact directory, and no
/// credentials. It reuses only the local compiler/ASR pipeline and keeps every
/// request in a short-lived temporary directory.
#[derive(Debug, Clone)]
pub struct EphemeralConfig {
    pub bind: SocketAddr,
    pub max_concurrency: usize,
    pub timeout: Duration,
    pub max_request_bytes: usize,
    /// One exact browser origin allowed to POST/preflight this endpoint. When
    /// absent, requests carrying `Origin` are rejected.
    pub portal_origin: Option<String>,
    pub work_dir: PathBuf,
    pub asr: AsrConfig,
    pub limits: ArchiveLimits,
}

impl EphemeralConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        let allow_non_loopback = optional(EPHEMERAL_ALLOW_NON_LOOPBACK_ENV).as_deref() == Some("1");
        let bind = parse_bind(
            EPHEMERAL_BIND_ENV,
            optional(EPHEMERAL_BIND_ENV)
                .as_deref()
                .unwrap_or(DEFAULT_EPHEMERAL_BIND),
            EPHEMERAL_ALLOW_NON_LOOPBACK_ENV,
            allow_non_loopback,
        )?;
        let limits = ArchiveLimits::default();
        let max_archive_bytes = usize::try_from(limits.max_compressed_bytes)
            .map_err(|_| ConfigError::new("the archive byte bound is not representable"))?;
        let max_request_bytes = parse_usize(
            EPHEMERAL_MAX_REQUEST_BYTES_ENV,
            DEFAULT_EPHEMERAL_MAX_REQUEST_BYTES.min(max_archive_bytes),
            MIN_EPHEMERAL_MAX_REQUEST_BYTES.min(max_archive_bytes),
            max_archive_bytes,
        )?;
        let work_dir = prepare_work_dir(optional(EPHEMERAL_WORK_DIR_ENV).as_deref())?;
        let portal_origin = optional(EPHEMERAL_PORTAL_ORIGIN_ENV)
            .map(|raw| parse_portal_origin(&raw))
            .transpose()?;
        let timeout = parse_seconds(EPHEMERAL_TIMEOUT_ENV, DEFAULT_EPHEMERAL_TIMEOUT, 1, 3_600)?;
        // The endpoint's own wall clock is the outer bound. Never let a local ASR
        // child outlive the request timeout that protects the concurrency slot.
        let mut asr = AsrConfig::from_env()?;
        asr.timeout = asr.timeout.min(timeout);

        Ok(Self {
            bind,
            max_concurrency: parse_usize(
                EPHEMERAL_MAX_CONCURRENCY_ENV,
                DEFAULT_EPHEMERAL_MAX_CONCURRENCY,
                1,
                MAX_EPHEMERAL_CONCURRENCY,
            )?,
            timeout,
            max_request_bytes,
            portal_origin,
            work_dir,
            asr,
            limits,
        })
    }
}

/// Accept exactly one browser origin. HTTPS anywhere, or plain HTTP only for a
/// loopback development origin. Paths, queries, fragments, credentials, and
/// wildcard forms are rejected rather than normalized away.
fn parse_portal_origin(raw: &str) -> Result<String, ConfigError> {
    let url = Url::parse(raw).map_err(|_| {
        ConfigError::new(format!("{EPHEMERAL_PORTAL_ORIGIN_ENV} is not a valid URL"))
    })?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_PORTAL_ORIGIN_ENV} must not contain credentials"
        )));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_PORTAL_ORIGIN_ENV} must not contain a query or fragment"
        )));
    }
    if !matches!(url.path(), "" | "/") {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_PORTAL_ORIGIN_ENV} must be an origin without a path"
        )));
    }
    let Some(host) = url.host_str() else {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_PORTAL_ORIGIN_ENV} must include a host"
        )));
    };
    if host.contains('*') {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_PORTAL_ORIGIN_ENV} must be one exact origin, not a wildcard"
        )));
    }
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(host) => {}
        "http" => {
            return Err(ConfigError::new(format!(
                "{EPHEMERAL_PORTAL_ORIGIN_ENV} must use HTTPS unless it is a loopback development origin"
            )));
        }
        _ => {
            return Err(ConfigError::new(format!(
                "{EPHEMERAL_PORTAL_ORIGIN_ENV} must use HTTPS or loopback HTTP"
            )));
        }
    }
    Ok(url.origin().ascii_serialization())
}

fn prepare_work_dir(raw: Option<&str>) -> Result<PathBuf, ConfigError> {
    let path = raw.map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    if !path.is_absolute() {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_WORK_DIR_ENV} must be an absolute path"
        )));
    }
    let canonical = path.canonicalize().map_err(|_| {
        ConfigError::new(format!(
            "{EPHEMERAL_WORK_DIR_ENV} must be an existing directory"
        ))
    })?;
    if !canonical.is_dir() {
        return Err(ConfigError::new(format!(
            "{EPHEMERAL_WORK_DIR_ENV} must be a directory"
        )));
    }
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_only_bare_site_origins() {
        assert_eq!(
            parse_convex_site("https://example.convex.site")
                .unwrap()
                .as_str(),
            "https://example.convex.site/"
        );
        assert_eq!(
            parse_convex_site("http://127.0.0.1:3211/")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:3211/"
        );
        for bad in [
            "http://example.convex.site",
            "https://user:pass@example.convex.site",
            "https://example.convex.site/path",
            "https://example.convex.site/?x=1",
            "ftp://example.convex.site",
        ] {
            assert!(parse_convex_site(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn loopback_is_the_only_plain_http_host() {
        assert!(parse_convex_site("http://localhost:3211").is_ok());
        assert!(parse_convex_site("http://[::1]:3211").is_ok());
        assert!(parse_convex_site("http://10.0.0.2:3211").is_err());
    }

    #[test]
    fn bind_requires_an_explicit_non_loopback_opt_in() {
        assert!(
            parse_bind(
                ARTIFACT_BIND_ENV,
                "127.0.0.1:8789",
                ALLOW_NON_LOOPBACK_ENV,
                false
            )
            .is_ok()
        );
        assert!(
            parse_bind(
                ARTIFACT_BIND_ENV,
                "0.0.0.0:8789",
                ALLOW_NON_LOOPBACK_ENV,
                false
            )
            .is_err()
        );
        assert!(
            parse_bind(
                ARTIFACT_BIND_ENV,
                "0.0.0.0:8789",
                ALLOW_NON_LOOPBACK_ENV,
                true
            )
            .is_ok()
        );
        assert!(
            parse_bind(
                ARTIFACT_BIND_ENV,
                "localhost:8789",
                ALLOW_NON_LOOPBACK_ENV,
                false
            )
            .is_err()
        );
        assert!(
            parse_bind(
                EPHEMERAL_BIND_ENV,
                "127.0.0.1:8790",
                EPHEMERAL_ALLOW_NON_LOOPBACK_ENV,
                false
            )
            .is_ok()
        );
        assert!(
            parse_bind(
                EPHEMERAL_BIND_ENV,
                "0.0.0.0:8790",
                EPHEMERAL_ALLOW_NON_LOOPBACK_ENV,
                false
            )
            .is_err()
        );
    }

    #[test]
    fn portal_origin_is_one_exact_normalized_origin() {
        assert_eq!(
            parse_portal_origin("https://portal.example").unwrap(),
            "https://portal.example"
        );
        assert_eq!(
            parse_portal_origin("https://portal.example:443/").unwrap(),
            "https://portal.example"
        );
        assert_eq!(
            parse_portal_origin("http://127.0.0.1:8787").unwrap(),
            "http://127.0.0.1:8787"
        );
        for bad in [
            "http://portal.example",
            "https://user:pass@portal.example",
            "https://portal.example/path",
            "https://portal.example/?x=1",
            "https://portal.example/#result",
            "https://*.portal.example",
            "ftp://portal.example",
        ] {
            assert!(parse_portal_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn ephemeral_work_directory_must_be_absolute_and_exist() {
        assert!(prepare_work_dir(None).is_ok());
        assert!(prepare_work_dir(Some("relative/tmp")).is_err());
        let dir = tempfile::tempdir().unwrap();
        assert!(prepare_work_dir(Some(dir.path().to_str().unwrap())).is_ok());
        assert!(prepare_work_dir(Some("/definitely/missing/highlite-render")).is_err());
    }

    #[test]
    fn artifact_directory_mode_is_checked() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
            assert!(prepare_artifact_dir(dir.path().to_str().unwrap()).is_err());
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert!(prepare_artifact_dir(dir.path().to_str().unwrap()).is_ok());
        assert!(prepare_artifact_dir("relative/path").is_err());
    }
}
