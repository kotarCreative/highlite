//! Local ASR adapter.
//!
//! The processor shells out to the canonical compiler's `transcribe` command,
//! which already owns Parakeet/Whisper detection and ffmpeg decoding. The child
//! is bounded by a strict wall-clock timeout, gets a small allowlisted
//! environment, and runs in its own process group so a stalled decoder cannot
//! outlive the job. Nothing from stderr is logged or retained.

use std::env;
use std::fmt;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use highlite_compiler::{TranscriptSegment, parse_transcript_json};

use crate::config::{AsrConfig, AsrMode};

const STDOUT_CAP: usize = 8 * 1024 * 1024;
const STDERR_DRAIN_CHUNK: usize = 8 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(25);

#[derive(Debug)]
pub enum AsrError {
    Spawn,
    Timeout,
    Failed,
    OutputTooLarge,
    InvalidOutput,
}

impl fmt::Display for AsrError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Spawn => "ASR command could not start",
            Self::Timeout => "ASR command timed out",
            Self::Failed => "ASR command failed",
            Self::OutputTooLarge => "ASR output exceeded the limit",
            Self::InvalidOutput => "ASR output was not a transcript",
        })
    }
}

impl std::error::Error for AsrError {}

/// Run the existing compiler CLI transcription adapter on local audio.
pub fn transcribe_audio(
    config: &AsrConfig,
    audio: &Path,
    work_directory: &Path,
) -> Result<Vec<TranscriptSegment>, AsrError> {
    if config.mode == AsrMode::Off {
        return Ok(Vec::new());
    }

    let scratch = tempfile::Builder::new()
        .prefix("asr-")
        .tempdir_in(work_directory)
        .map_err(|_| AsrError::Spawn)?;

    let mut command = Command::new(&config.compiler_bin);
    command
        .arg("transcribe")
        .arg(audio)
        .arg("--transcribe")
        .arg(match config.mode {
            AsrMode::Off => "off",
            AsrMode::Parakeet => "parakeet",
            AsrMode::Whisper => "whisper",
        });
    match config.mode {
        AsrMode::Off => {}
        AsrMode::Parakeet => {
            if let Some(binary) = &config.parakeet_bin {
                command.arg("--parakeet").arg(binary);
            }
            if let Some(model) = &config.parakeet_model {
                command.arg("--parakeet-model").arg(model);
            }
        }
        AsrMode::Whisper => {
            if let Some(binary) = &config.whisper_bin {
                command.arg("--whisper").arg(binary);
            }
            if let Some(model) = &config.whisper_model {
                command.arg("--model").arg(model);
            }
        }
    }
    if let Some(language) = &config.language {
        command.arg("--language").arg(language);
    }

    command
        .env_clear()
        .env("TMPDIR", scratch.path())
        .env("HIGHLITE_TRANSCRIBE_BROWSER_MEDIA_ONLY", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    copy_allowlisted_env(&mut command, "PATH");
    copy_allowlisted_env(&mut command, "HIGHLITE_FFMPEG");
    copy_allowlisted_env(&mut command, "HIGHLITE_PARAKEET_BIN");
    copy_allowlisted_env(&mut command, "HIGHLITE_PARAKEET_MODEL");
    copy_allowlisted_env(&mut command, "HIGHLITE_WHISPER_BIN");
    copy_allowlisted_env(&mut command, "HIGHLITE_WHISPER_MODEL");

    let stdout = run_bounded(command, config.timeout, STDOUT_CAP)?;
    let text = String::from_utf8(stdout).map_err(|_| AsrError::InvalidOutput)?;
    parse_transcript_json(&text).map_err(|_| AsrError::InvalidOutput)
}

fn copy_allowlisted_env(command: &mut Command, name: &str) {
    if let Some(value) = env::var_os(name) {
        command.env(name, value);
    }
}

fn run_bounded(
    mut command: Command,
    timeout: Duration,
    stdout_cap: usize,
) -> Result<Vec<u8>, AsrError> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command.spawn().map_err(|_| AsrError::Spawn)?;
    let stdout = child.stdout.take().ok_or(AsrError::Spawn)?;
    let stderr = child.stderr.take().ok_or(AsrError::Spawn)?;
    let stdout_reader = thread::spawn(move || read_capped(stdout, stdout_cap));
    let stderr_reader = thread::spawn(move || drain(stderr));

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                terminate(&mut child);
                break None;
            }
            Ok(None) => thread::sleep(POLL_INTERVAL),
            Err(_) => {
                terminate(&mut child);
                break None;
            }
        }
    };

    // Pipes close when the direct child exits (and a group kill closes any
    // descendants). These joins are therefore bounded by the child's exit.
    let (stdout, overflow) = stdout_reader.join().unwrap_or((Vec::new(), true));
    let _ = stderr_reader.join();

    let Some(status) = status else {
        return Err(AsrError::Timeout);
    };
    if overflow {
        return Err(AsrError::OutputTooLarge);
    }
    if !status.success() {
        return Err(AsrError::Failed);
    }
    Ok(stdout)
}

fn read_capped(mut reader: impl Read, cap: usize) -> (Vec<u8>, bool) {
    let mut output = Vec::new();
    let mut buffer = [0u8; 8 * 1024];
    let mut overflow = false;
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if output.len() < cap {
                    let remaining = cap - output.len();
                    let keep = remaining.min(count);
                    output.extend_from_slice(&buffer[..keep]);
                    if keep < count {
                        overflow = true;
                    }
                } else {
                    overflow = true;
                }
            }
            Err(_) => break,
        }
    }
    (output, overflow)
}

fn drain(mut reader: impl Read) {
    let mut buffer = [0u8; STDERR_DRAIN_CHUNK];
    while matches!(reader.read(&mut buffer), Ok(count) if count > 0) {}
}

fn terminate(child: &mut Child) {
    #[cfg(unix)]
    {
        let pid = child.id() as i32;
        // `process_group(0)` made the child the leader of its own group, so the
        // negative pid reaches ffmpeg/parakeet descendants too.
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Only used by tests to exercise the same bounded runner.
#[cfg(test)]
pub(crate) fn command_output_for_test(
    command: Command,
    timeout: Duration,
    cap: usize,
) -> Result<Vec<u8>, AsrError> {
    run_bounded(command, timeout, cap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn shell(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.arg("-c").arg(script);
        command
    }

    #[cfg(unix)]
    #[test]
    fn returns_stdout_for_a_successful_command() {
        let output =
            command_output_for_test(shell("printf hello"), Duration::from_secs(2), 1024).unwrap();
        assert_eq!(output, b"hello");
    }

    #[cfg(unix)]
    #[test]
    fn times_out_and_kills() {
        let started = Instant::now();
        let result = command_output_for_test(shell("sleep 30"), Duration::from_millis(150), 1024);
        assert!(matches!(result, Err(AsrError::Timeout)));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_nonzero_exit_and_oversized_output() {
        assert!(matches!(
            command_output_for_test(shell("exit 3"), Duration::from_secs(2), 1024),
            Err(AsrError::Failed)
        ));
        assert!(matches!(
            command_output_for_test(shell("printf 1234567890"), Duration::from_secs(2), 4),
            Err(AsrError::OutputTooLarge)
        ));
    }
}
