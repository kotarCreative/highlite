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
const TRANSCRIBE_ENV: &str = "HIGHLITE_CAPTURE_TRANSCRIBE";
const LANGUAGE_ENV: &str = "HIGHLITE_CAPTURE_LANGUAGE";
const COMPILER_BIN_ENV: &str = "HIGHLITE_COMPILER_BIN";
const ASR_TIMEOUT_ENV: &str = "HIGHLITE_CAPTURE_ASR_TIMEOUT_SECONDS";

pub const DEFAULT_BIND: &str = "127.0.0.1:8789";
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_secs(15);
pub const DEFAULT_REAP_INTERVAL: Duration = Duration::from_secs(3600);
pub const DEFAULT_ASR_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Clone)]
pub struct ConfigError {
    message: String,
}

impl ConfigError {
    fn new(message: impl Into<String>) -> Self {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrMode {
    Off,
    Parakeet,
    Whisper,
}

impl AsrMode {
    fn parse(value: &str) -> Result<Self, ConfigError> {
        match value {
            "off" | "none" => Ok(Self::Off),
            "parakeet" => Ok(Self::Parakeet),
            "whisper" => Ok(Self::Whisper),
            other => Err(ConfigError::new(format!(
                "{TRANSCRIBE_ENV} must be off, parakeet, or whisper, got {other:?}"
            ))),
        }
    }
}

/// Local speech-to-text only. There is no default remote endpoint and no
/// generic command backend.
#[derive(Debug, Clone)]
pub struct AsrConfig {
    pub mode: AsrMode,
    pub language: Option<String>,
    pub compiler_bin: PathBuf,
    pub parakeet_bin: Option<PathBuf>,
    pub parakeet_model: Option<PathBuf>,
    pub whisper_bin: Option<PathBuf>,
    pub whisper_model: Option<PathBuf>,
    pub timeout: Duration,
}

impl AsrConfig {
    pub fn disabled() -> Self {
        Self {
            mode: AsrMode::Off,
            language: None,
            compiler_bin: PathBuf::from("highlite-compiler"),
            parakeet_bin: None,
            parakeet_model: None,
            whisper_bin: None,
            whisper_model: None,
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

fn optional(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn parse_seconds(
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

fn parse_bind(raw: &str, allow_non_loopback: bool) -> Result<SocketAddr, ConfigError> {
    let bind: SocketAddr = raw
        .parse()
        .map_err(|_| ConfigError::new(format!("{ARTIFACT_BIND_ENV} must be an IP:port")))?;
    if !bind.ip().is_loopback() && !allow_non_loopback {
        return Err(ConfigError::new(format!(
            "{ARTIFACT_BIND_ENV} must be loopback unless {ALLOW_NON_LOOPBACK_ENV}=1"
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

fn read_asr() -> Result<AsrConfig, ConfigError> {
    let mode = optional(TRANSCRIBE_ENV)
        .map(|value| AsrMode::parse(&value))
        .transpose()?
        .unwrap_or(AsrMode::Off);
    if mode == AsrMode::Off {
        return Ok(AsrConfig::disabled());
    }

    let compiler_raw = optional(COMPILER_BIN_ENV).unwrap_or_else(|| "highlite-compiler".to_owned());
    let compiler_bin = resolve_executable(&compiler_raw).ok_or_else(|| {
        ConfigError::new(format!(
            "{COMPILER_BIN_ENV} must name the canonical highlite-compiler binary"
        ))
    })?;
    let timeout = parse_seconds(ASR_TIMEOUT_ENV, DEFAULT_ASR_TIMEOUT, 1, 86_400)?;
    let language = optional(LANGUAGE_ENV);

    match mode {
        AsrMode::Off => unreachable!(),
        AsrMode::Parakeet => {
            let model = optional("HIGHLITE_PARAKEET_MODEL").ok_or_else(|| {
                ConfigError::new("HIGHLITE_PARAKEET_MODEL is required for parakeet ASR")
            })?;
            let model = require_file("HIGHLITE_PARAKEET_MODEL", Path::new(&model))?;
            let binary = match optional("HIGHLITE_PARAKEET_BIN") {
                None => None,
                Some(value) => Some(resolve_executable(&value).ok_or_else(|| {
                    ConfigError::new("HIGHLITE_PARAKEET_BIN does not resolve to a file")
                })?),
            };
            Ok(AsrConfig {
                mode,
                language,
                compiler_bin,
                parakeet_bin: binary,
                parakeet_model: Some(model),
                whisper_bin: None,
                whisper_model: None,
                timeout,
            })
        }
        AsrMode::Whisper => {
            let model = optional("HIGHLITE_WHISPER_MODEL").ok_or_else(|| {
                ConfigError::new("HIGHLITE_WHISPER_MODEL is required for whisper ASR")
            })?;
            let model = require_file("HIGHLITE_WHISPER_MODEL", Path::new(&model))?;
            let binary = match optional("HIGHLITE_WHISPER_BIN") {
                None => None,
                Some(value) => Some(resolve_executable(&value).ok_or_else(|| {
                    ConfigError::new("HIGHLITE_WHISPER_BIN does not resolve to a file")
                })?),
            };
            Ok(AsrConfig {
                mode,
                language,
                compiler_bin,
                parakeet_bin: None,
                parakeet_model: None,
                whisper_bin: binary,
                whisper_model: Some(model),
                timeout,
            })
        }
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
            optional(ARTIFACT_BIND_ENV)
                .as_deref()
                .unwrap_or(DEFAULT_BIND),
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
            asr: read_asr()?,
            limits: ArchiveLimits::default(),
        })
    }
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
        assert!(parse_bind("127.0.0.1:8789", false).is_ok());
        assert!(parse_bind("0.0.0.0:8789", false).is_err());
        assert!(parse_bind("0.0.0.0:8789", true).is_ok());
        assert!(parse_bind("localhost:8789", false).is_err());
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
