mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use common::{make_manifest, payload};
use highlite_compiler::{
    BundleOptions, CompileInput, TimelineEvent, TimelineKind, compile_capture, write_bundle,
};
use image::{Rgba, RgbaImage};
use serde_json::json;

fn capture_with_one_annotated_frame(directory: &std::path::Path) {
    let manifest = make_manifest();
    let mut manifest = manifest;
    manifest.keyframes.retain(|frame| frame.id == "f4");
    manifest.artifacts.audio = Some("audio.webm".to_owned());
    manifest.artifacts.video = Some("recording.mp4".to_owned());

    fs::create_dir_all(directory.join("frames")).expect("frames dir");
    let mut image = RgbaImage::from_pixel(1_000, 800, Rgba([32, 36, 48, 255]));
    for (x, y, pixel) in image.enumerate_pixels_mut() {
        if x > 200 && y > 300 {
            *pixel = Rgba([80, 120, 200, 255]);
        }
    }
    image
        .save(directory.join("frames/f4.png"))
        .expect("write frame");
    fs::write(directory.join("audio.webm"), b"not real audio").expect("write audio");
    fs::write(
        directory.join("recording.mp4"),
        b"\x00\x00\x00\x18ftypmp42dummy",
    )
    .expect("write video");
    fs::write(
        directory.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).expect("manifest JSON"),
    )
    .expect("write manifest");
}

#[test]
fn writes_an_agent_ready_bundle_with_rendered_frames_and_a_sheet() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    let manifest: highlite_compiler::HighliteManifest = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    let mut compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });

    let written = write_bundle(
        &mut compiled,
        source.path(),
        output.path(),
        &BundleOptions::default(),
    )
    .expect("write bundle");

    assert_eq!(written.keyframe_paths, vec!["frames/frame-01.png"]);
    assert_eq!(written.contact_sheet.as_deref(), Some("contact-sheet.png"));
    assert!(output.path().join("summary.md").is_file());
    assert!(output.path().join("bundle.json").is_file());
    assert!(output.path().join("analysis.json").is_file());
    assert!(output.path().join("report.json").is_file());
    assert!(output.path().join("contact-sheet.png").is_file());
    assert!(output.path().join("audio.webm").is_file());
    assert!(output.path().join("recording.mp4").is_file());
    assert!(output.path().join("frames/frame-01.png").is_file());
    assert_eq!(
        fs::read(output.path().join("recording.mp4")).expect("read bundle video"),
        b"\x00\x00\x00\x18ftypmp42dummy"
    );

    // The crop is applied to the stored frame, not only reported as numbers.
    let rendered = image::open(output.path().join("frames/frame-01.png"))
        .expect("rendered frame")
        .to_rgba8();
    assert!(rendered.width() < 1_000 && rendered.height() < 800);

    let scrawl: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(output.path().join("scrawl.json")).expect("scrawl JSON"),
    )
    .expect("parse scrawl");
    assert_eq!(scrawl["keyframes"][0]["file"], "frames/frame-01.png");
    assert_eq!(scrawl["contactSheet"], "contact-sheet.png");
    assert_eq!(scrawl["video"], "recording.mp4");
    assert_eq!(scrawl["source"], "browser");

    let manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(output.path().join("manifest.json")).expect("manifest JSON"),
    )
    .expect("parse manifest");
    assert_eq!(manifest["artifacts"]["contactSheet"], "contact-sheet.png");
    assert_eq!(manifest["artifacts"]["video"], "recording.mp4");
    assert_eq!(manifest["keyframes"][0]["imagePath"], "frames/frame-01.png");
    assert!(
        written_summary(output.path()).contains("Video: recording.mp4"),
        "summary should point at the bundled playback asset"
    );
}

fn written_summary(directory: &std::path::Path) -> String {
    fs::read_to_string(directory.join("summary.md")).expect("summary")
}

fn set_artifacts(directory: &std::path::Path, audio: Option<&str>, video: Option<&str>) {
    let path = directory.join("manifest.json");
    let mut manifest: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&path).expect("read manifest"))
            .expect("parse manifest");
    let artifacts = manifest
        .get_mut("artifacts")
        .and_then(serde_json::Value::as_object_mut)
        .expect("artifacts object");
    match audio {
        Some(audio) => {
            artifacts.insert("audio".to_owned(), serde_json::json!(audio));
        }
        None => {
            artifacts.remove("audio");
        }
    }
    match video {
        Some(video) => {
            artifacts.insert("video".to_owned(), serde_json::json!(video));
        }
        None => {
            artifacts.remove("video");
        }
    }
    fs::write(
        &path,
        serde_json::to_string_pretty(&manifest).expect("manifest JSON"),
    )
    .expect("write manifest");
}

fn bundle_error(directory: &std::path::Path, output: &std::path::Path) -> String {
    let manifest: highlite_compiler::HighliteManifest = serde_json::from_str(
        &fs::read_to_string(directory.join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    let mut compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });
    write_bundle(&mut compiled, directory, output, &BundleOptions::default())
        .expect_err("invalid media contract must be rejected")
        .to_string()
}

#[test]
fn rejects_video_that_escapes_the_capture_folder() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    let outside_name = format!("highlite-outside-video-{}.mp4", std::process::id());
    let outside = source
        .path()
        .parent()
        .expect("temp parent")
        .join(&outside_name);
    fs::write(&outside, b"\x00\x00\x00\x18ftypmp42outside").expect("write outside video");

    let mut manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    manifest["artifacts"]["video"] = serde_json::json!(format!("../{outside_name}"));
    fs::write(
        source.path().join("manifest.json"),
        serde_json::to_string_pretty(&manifest).expect("manifest JSON"),
    )
    .expect("write manifest");

    let manifest: highlite_compiler::HighliteManifest =
        serde_json::from_value(manifest).expect("parse manifest value");
    let mut compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });
    let error = write_bundle(
        &mut compiled,
        source.path(),
        output.path(),
        &BundleOptions::default(),
    )
    .expect_err("an outside video path must be rejected");
    fs::remove_file(outside).expect("remove outside video");
    assert!(
        error.to_string().contains("outside the capture folder"),
        "unexpected error: {error}"
    );
    assert!(!output.path().join(&outside_name).exists());
}

#[test]
fn rejects_media_that_shadows_reserved_bundle_names() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    for reserved in ["manifest.json", "Summary.MD", "contact-sheet.png", "frames"] {
        set_artifacts(source.path(), Some("audio.webm"), Some(reserved));
        let error = bundle_error(source.path(), output.path());
        assert!(
            error.contains("reserved bundle name"),
            "expected a reserved-name error for {reserved}, got: {error}"
        );
    }
}

#[test]
fn rejects_case_insensitive_audio_video_name_collisions() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    for video in ["Audio.WEBM", "AUDIO.webm"] {
        set_artifacts(source.path(), Some("audio.webm"), Some(video));
        let error = bundle_error(source.path(), output.path());
        assert!(
            error.contains("same bundle file name"),
            "expected a collision error for {video}, got: {error}"
        );
    }
}

#[test]
fn rejects_backslashes_in_media_paths() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    for (audio, video) in [
        (Some("media\\audio.webm"), None),
        (Some("audio.webm"), Some("media\\recording.mp4")),
    ] {
        set_artifacts(source.path(), audio, video);
        let error = bundle_error(source.path(), output.path());
        assert!(
            error.contains("backslash"),
            "expected a backslash error, got: {error}"
        );
    }
}

#[test]
fn rejects_a_missing_video_artifact() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());
    set_artifacts(source.path(), Some("audio.webm"), Some("missing.mp4"));

    let error = bundle_error(source.path(), output.path());
    assert!(
        error.contains("missing.mp4"),
        "expected the missing video path in the error, got: {error}"
    );
}

#[test]
fn the_bundle_command_compiles_a_capture_directory() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    let binary = env!("CARGO_BIN_EXE_highlite-compiler");
    let result = Command::new(binary)
        .arg("bundle")
        .arg(source.path())
        .arg("--out")
        .arg(output.path())
        .arg("--transcribe")
        .arg("off")
        .output()
        .expect("run compiler");

    assert!(
        result.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    let stdout = String::from_utf8_lossy(&result.stdout);
    assert!(stdout.starts_with("[highlite "));
    assert!(output.path().join("summary.md").is_file());
    assert!(output.path().join("contact-sheet.png").is_file());
}

#[cfg(unix)]
#[test]
fn the_bundle_command_transcribes_audio_and_applies_the_audio_offset() {
    use std::os::unix::fs::PermissionsExt;

    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    let mut manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    manifest["transcript"] = serde_json::json!([]);
    manifest["audioOffsetMs"] = serde_json::json!(500);
    fs::write(
        source.path().join("manifest.json"),
        serde_json::to_string_pretty(&manifest).expect("manifest JSON"),
    )
    .expect("write manifest");

    let transcriber = source.path().join("fake-asr.sh");
    fs::write(
        &transcriber,
        "#!/bin/sh\nprintf '%s' '{\"segments\":[{\"startMs\":0,\"endMs\":900,\"text\":\"Look here\",\"words\":[{\"startMs\":0,\"endMs\":300,\"text\":\"Look\"},{\"startMs\":300,\"endMs\":900,\"text\":\"here\"}]}]}'\n",
    )
    .expect("write transcriber");
    let mut permissions = fs::metadata(&transcriber).expect("metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&transcriber, permissions).expect("chmod");

    let binary = env!("CARGO_BIN_EXE_highlite-compiler");
    let result = Command::new(binary)
        .arg("bundle")
        .arg(source.path())
        .arg("--out")
        .arg(output.path())
        .arg("--transcriber-command")
        .arg(&transcriber)
        .output()
        .expect("run compiler");

    assert!(
        result.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(String::from_utf8_lossy(&result.stderr).contains("Transcribed 1 segment"));

    let written: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(output.path().join("manifest.json")).expect("manifest"),
    )
    .expect("parse manifest");
    assert_eq!(written["transcript"][0]["startMs"], 500);
    assert_eq!(written["transcript"][0]["endMs"], 1_400);
    assert!(output.path().join("summary.md").is_file());
}

const BUNDLE_SECRETS: &[&str] = &[
    "pagepass",
    "page-secret",
    "page-frag",
    "target-secret",
    "target-frag",
    "input-secret",
    "select-secret",
    "option-secret",
    "list-secret-a",
    "list-secret-b",
    "submit-secret",
    "submit-frag",
    "navigate-to-secret",
    "navigate-from-secret",
    "navigate-frag",
];

fn capture_with_sensitive_fields(directory: &Path) {
    let mut manifest = make_manifest();
    manifest.keyframes.retain(|frame| frame.id == "f4");
    manifest.page.initial_url =
        "https://user:pagepass@app.example.com/search?page_token=page-secret#page-frag".to_owned();
    for target in &mut manifest.targets {
        target.page_url =
            "https://app.example.com/search?target_token=target-secret#target-frag".to_owned();
    }
    manifest.timeline.push(TimelineEvent {
        id: "event-input".to_owned(),
        seq: 5,
        at_ms: 5_000,
        kind: TimelineKind::Input,
        target_id: Some("t1".to_owned()),
        payload: payload(&[
            ("fieldKind", json!("text")),
            ("valueCaptured", json!(false)),
            ("value", json!("input-secret")),
            ("optionLabel", json!("option-secret")),
            ("optionLabels", json!(["list-secret-a", "list-secret-b"])),
        ]),
    });
    manifest.timeline.push(TimelineEvent {
        id: "event-change".to_owned(),
        seq: 6,
        at_ms: 5_100,
        kind: TimelineKind::Change,
        target_id: Some("t2".to_owned()),
        payload: payload(&[
            ("fieldKind", json!("select")),
            ("valueCaptured", json!(false)),
            ("value", json!("select-secret")),
            ("optionLabel", json!("option-secret")),
            ("optionLabels", json!(["list-secret-a", "list-secret-b"])),
        ]),
    });
    manifest.timeline.push(TimelineEvent {
        id: "event-captured".to_owned(),
        seq: 7,
        at_ms: 5_200,
        kind: TimelineKind::Input,
        target_id: Some("t1".to_owned()),
        payload: payload(&[
            ("fieldKind", json!("text")),
            ("valueCaptured", json!(true)),
            ("value", json!("captured-ok")),
        ]),
    });
    manifest.timeline.push(TimelineEvent {
        id: "event-submit".to_owned(),
        seq: 8,
        at_ms: 5_300,
        kind: TimelineKind::Submit,
        target_id: None,
        payload: payload(&[
            ("method", json!("post")),
            (
                "action",
                json!(
                    "https://user:pagepass@app.example.com/submit?token=submit-secret#submit-frag"
                ),
            ),
        ]),
    });
    manifest.timeline.push(TimelineEvent {
        id: "event-navigate".to_owned(),
        seq: 9,
        at_ms: 5_400,
        kind: TimelineKind::Navigate,
        target_id: None,
        payload: payload(&[
            (
                "from",
                json!("https://app.example.com/old?token=navigate-from-secret#navigate-frag"),
            ),
            (
                "to",
                json!("https://app.example.com/new?token=navigate-to-secret#navigate-frag"),
            ),
        ]),
    });

    fs::create_dir_all(directory.join("frames")).expect("frames dir");
    RgbaImage::from_pixel(1_000, 800, Rgba([32, 36, 48, 255]))
        .save(directory.join("frames/f4.png"))
        .expect("write frame");
    fs::write(
        directory.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).expect("manifest JSON"),
    )
    .expect("write manifest");
}

fn read_text_artifacts(directory: &Path) -> Vec<(String, String)> {
    fn walk(root: &Path, directory: &Path, found: &mut Vec<(String, String)>) {
        let mut entries: Vec<PathBuf> = fs::read_dir(directory)
            .expect("read bundle directory")
            .map(|entry| entry.expect("directory entry").path())
            .collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                walk(root, &path, found);
                continue;
            }
            let extension = path
                .extension()
                .and_then(|extension| extension.to_str())
                .unwrap_or_default();
            if extension == "json" || extension == "md" {
                let relative = path
                    .strip_prefix(root)
                    .expect("artifact under root")
                    .display()
                    .to_string();
                found.push((
                    relative,
                    fs::read_to_string(&path).expect("read text artifact"),
                ));
            }
        }
    }

    let mut found = Vec::new();
    walk(directory, directory, &mut found);
    found
}

fn read_all_artifacts(directory: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, directory: &Path, found: &mut BTreeMap<String, Vec<u8>>) {
        let mut entries: Vec<PathBuf> = fs::read_dir(directory)
            .expect("read bundle directory")
            .map(|entry| entry.expect("directory entry").path())
            .collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                walk(root, &path, found);
                continue;
            }
            let relative = path
                .strip_prefix(root)
                .expect("artifact under root")
                .display()
                .to_string();
            found.insert(relative, fs::read(&path).expect("read artifact"));
        }
    }

    let mut found = BTreeMap::new();
    walk(directory, directory, &mut found);
    found
}

#[test]
fn every_written_bundle_artifact_scrubs_uncaptured_values_and_url_parts() {
    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_sensitive_fields(source.path());

    let manifest: highlite_compiler::HighliteManifest = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    let mut compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });
    write_bundle(
        &mut compiled,
        source.path(),
        output.path(),
        &BundleOptions::default(),
    )
    .expect("write bundle");

    // The raw capture on disk remains the unmodified evidence.
    let raw: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read raw manifest"),
    )
    .expect("parse raw manifest");
    assert_eq!(
        raw["page"]["initialUrl"],
        json!("https://user:pagepass@app.example.com/search?page_token=page-secret#page-frag")
    );
    assert_eq!(
        raw["timeline"][5]["payload"]["value"],
        json!("input-secret")
    );

    let artifacts = read_text_artifacts(output.path());
    assert!(
        artifacts.iter().any(|(name, _)| name == "manifest.json"),
        "manifest.json must be checked"
    );
    assert!(
        artifacts.iter().any(|(name, _)| name == "summary.md"),
        "summary.md must be checked"
    );
    for (name, text) in &artifacts {
        for secret in BUNDLE_SECRETS {
            assert!(!text.contains(secret), "{name} leaked {secret}:\n{text}");
        }
    }

    let written_manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(output.path().join("manifest.json")).expect("manifest JSON"),
    )
    .expect("parse manifest");
    assert_eq!(
        written_manifest["page"]["initialUrl"],
        json!("https://app.example.com/search")
    );
    assert_eq!(
        written_manifest["targets"][0]["pageUrl"],
        json!("https://app.example.com/search")
    );
    let submit = written_manifest["timeline"]
        .as_array()
        .expect("timeline")
        .iter()
        .find(|event| event["id"] == json!("event-submit"))
        .expect("submit event");
    assert_eq!(
        submit["payload"]["action"],
        json!("https://app.example.com/submit")
    );
    assert!(written_manifest.to_string().contains("captured-ok"));
}

#[test]
fn writing_the_same_bundle_twice_is_byte_identical() {
    let source = tempfile::tempdir().expect("capture dir");
    let first_output = tempfile::tempdir().expect("first output");
    let second_output = tempfile::tempdir().expect("second output");
    capture_with_sensitive_fields(source.path());

    let manifest: highlite_compiler::HighliteManifest = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    let compiled = compile_capture(&CompileInput {
        manifest,
        frames: None,
        viewport: None,
        options: None,
    });

    let mut first = compiled.clone();
    write_bundle(
        &mut first,
        source.path(),
        first_output.path(),
        &BundleOptions::default(),
    )
    .expect("first bundle");
    let mut second = compiled;
    write_bundle(
        &mut second,
        source.path(),
        second_output.path(),
        &BundleOptions::default(),
    )
    .expect("second bundle");

    let first_artifacts = read_all_artifacts(first_output.path());
    let second_artifacts = read_all_artifacts(second_output.path());
    assert_eq!(
        first_artifacts.keys().collect::<Vec<_>>(),
        second_artifacts.keys().collect::<Vec<_>>()
    );
    for (name, bytes) in &first_artifacts {
        assert_eq!(
            bytes, &second_artifacts[name],
            "artifact {name} changed between identical bundle writes"
        );
    }
}

#[cfg(unix)]
#[test]
fn the_bundle_command_uses_the_parakeet_backend() {
    use std::os::unix::fs::PermissionsExt;

    let source = tempfile::tempdir().expect("capture dir");
    let output = tempfile::tempdir().expect("output dir");
    capture_with_one_annotated_frame(source.path());

    let mut manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(source.path().join("manifest.json")).expect("read manifest"),
    )
    .expect("parse manifest");
    manifest["transcript"] = serde_json::json!([]);
    manifest["audioOffsetMs"] = serde_json::json!(200);
    manifest["artifacts"]["audio"] = serde_json::json!("audio.wav");
    fs::write(
        source.path().join("manifest.json"),
        serde_json::to_string_pretty(&manifest).expect("manifest JSON"),
    )
    .expect("write manifest");

    // Parakeet goes through ffmpeg, so give it a decodable file even though the
    // fake CLI ignores the audio contents.
    let samples: u32 = 1_600;
    let mut wav = Vec::new();
    wav.extend(b"RIFF");
    wav.extend((36 + samples * 2).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16_u32.to_le_bytes());
    wav.extend(1_u16.to_le_bytes());
    wav.extend(1_u16.to_le_bytes());
    wav.extend(16_000_u32.to_le_bytes());
    wav.extend(32_000_u32.to_le_bytes());
    wav.extend(2_u16.to_le_bytes());
    wav.extend(16_u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend((samples * 2).to_le_bytes());
    wav.extend(vec![0_u8; samples as usize * 2]);
    fs::write(source.path().join("audio.wav"), &wav).expect("write wav");

    let parakeet = source.path().join("fake-parakeet-cli");
    fs::write(
        &parakeet,
        "#!/bin/sh\nprintf '%s' '{\"text\":\"Look here. This is the chart.\",\"words\":[{\"w\":\"Look\",\"start\":0.1,\"end\":0.3,\"conf\":0.99},{\"w\":\"here.\",\"start\":0.3,\"end\":0.6,\"conf\":0.98},{\"w\":\"This\",\"start\":1.5,\"end\":1.7,\"conf\":0.97},{\"w\":\"chart.\",\"start\":1.7,\"end\":2.2,\"conf\":0.99}]}'\n",
    )
    .expect("write parakeet");
    let mut permissions = fs::metadata(&parakeet).expect("metadata").permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&parakeet, permissions).expect("chmod");

    let model = source.path().join("parakeet.gguf");
    fs::write(&model, b"fake gguf").expect("write model");

    let binary = env!("CARGO_BIN_EXE_highlite-compiler");
    let result = Command::new(binary)
        .arg("bundle")
        .arg(source.path())
        .arg("--out")
        .arg(output.path())
        .arg("--transcribe")
        .arg("parakeet")
        .arg("--parakeet")
        .arg(&parakeet)
        .arg("--parakeet-model")
        .arg(&model)
        .output()
        .expect("run compiler");

    assert!(
        result.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(String::from_utf8_lossy(&result.stderr).contains("Transcribing with parakeet-cli"));

    let written: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(output.path().join("manifest.json")).expect("manifest"),
    )
    .expect("parse manifest");
    assert_eq!(written["transcript"][0]["text"], "Look here.");
    assert_eq!(written["transcript"][0]["startMs"], 300);
    assert_eq!(written["transcript"][0]["endMs"], 800);
    assert_eq!(written["transcript"][1]["text"], "This chart.");
    assert_eq!(written["transcript"][1]["startMs"], 1_700);
}
