mod common;

use common::{make_manifest, payload, viewport};
use highlite_compiler::{
    CompileInput, CompileOptions, ScrawlExportOptions, TimelineEvent, TimelineKind,
    compile_capture, to_scrawl_bundle,
};
use serde_json::json;

const SECRETS: &[&str] = &[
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

fn unsafe_input() -> CompileInput {
    let mut manifest = make_manifest();
    manifest.page.initial_url =
        "https://user:pagepass@app.example.com/search?page_token=page-secret#page-frag".to_owned();
    for target in &mut manifest.targets {
        target.page_url =
            "https://app.example.com/search?target_token=target-secret#target-frag".to_owned();
    }

    let input = TimelineEvent {
        id: "event-input".to_owned(),
        seq: 5,
        at_ms: 5_000,
        kind: TimelineKind::Input,
        target_id: Some("t1".to_owned()),
        payload: payload(&[
            ("fieldKind", json!("text")),
            ("fieldType", json!("search")),
            ("filled", json!(true)),
            ("valueCaptured", json!(false)),
            ("value", json!("input-secret")),
            ("optionLabel", json!("option-secret")),
            ("optionLabels", json!(["list-secret-a", "list-secret-b"])),
        ]),
    };
    let change = TimelineEvent {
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
    };
    let captured = TimelineEvent {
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
    };
    let submit = TimelineEvent {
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
    };
    let navigate = TimelineEvent {
        id: "event-malicious-navigate".to_owned(),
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
    };
    manifest.timeline.push(input.clone());
    manifest.timeline.push(change);
    manifest.timeline.push(captured);
    manifest.timeline.push(submit);
    // A duplicate event is data, not a sanitization concern; it must survive.
    manifest.timeline.push(navigate);
    manifest.timeline.push(input);
    manifest.capture_warnings = vec!["kept warning".to_owned()];

    CompileInput {
        manifest,
        frames: None,
        viewport: Some(viewport()),
        options: Some(CompileOptions {
            max_keyframes: Some(6),
            ..CompileOptions::default()
        }),
    }
}

fn event<'a>(manifest: &'a highlite_compiler::HighliteManifest, id: &str) -> &'a TimelineEvent {
    manifest
        .timeline
        .iter()
        .find(|event| event.id == id)
        .expect("event")
}

#[test]
fn every_public_compiled_view_scrubs_uncaptured_values_and_url_parts() {
    let input = unsafe_input();
    let compiled = compile_capture(&input);
    let scrawl = serde_json::to_string(
        &to_scrawl_bundle(&compiled, &ScrawlExportOptions::default()).expect("scrawl export"),
    )
    .expect("scrawl JSON");

    let views = [
        (
            "bundle",
            serde_json::to_string(&compiled).expect("bundle JSON"),
        ),
        (
            "manifest",
            serde_json::to_string(&compiled.manifest).expect("manifest JSON"),
        ),
        (
            "analysis",
            serde_json::to_string(&compiled.analysis).expect("analysis JSON"),
        ),
        (
            "report",
            serde_json::to_string(&compiled.report).expect("report JSON"),
        ),
        ("summary", compiled.summary.clone()),
        ("scrawl", scrawl),
    ];

    for (name, text) in &views {
        for secret in SECRETS {
            assert!(!text.contains(secret), "{name} leaked {secret}:\n{text}");
        }
    }

    // The raw input remains untouched so the capture on disk is still evidence.
    assert!(input.manifest.page.initial_url.contains("page-secret"));
    assert_eq!(
        event(&input.manifest, "event-input").payload["value"],
        json!("input-secret")
    );

    // Sanitized values are still useful and keep the capture's own contract.
    assert_eq!(
        compiled.manifest.page.initial_url,
        "https://app.example.com/search"
    );
    assert_eq!(
        compiled.manifest.targets[0].page_url,
        "https://app.example.com/search"
    );
    assert_eq!(
        event(&compiled.manifest, "event-submit").payload["action"],
        json!("https://app.example.com/submit")
    );
    assert_eq!(
        event(&compiled.manifest, "event-malicious-navigate").payload["to"],
        json!("https://app.example.com/new")
    );
    let sanitized_input = event(&compiled.manifest, "event-input");
    assert!(!sanitized_input.payload.contains_key("value"));
    assert!(!sanitized_input.payload.contains_key("optionLabel"));
    assert!(!sanitized_input.payload.contains_key("optionLabels"));
    assert_eq!(
        event(&compiled.manifest, "event-captured").payload["value"],
        json!("captured-ok")
    );
    assert!(
        compiled.summary.contains("captured-ok"),
        "captured values must remain available to the agent"
    );
    assert!(
        compiled
            .manifest
            .timeline
            .iter()
            .filter(|event| event.id == "event-input")
            .count()
            == 2,
        "sanitization must not deduplicate timeline events"
    );
    assert_eq!(compiled.manifest.capture_warnings, vec!["kept warning"]);
}

#[test]
fn report_and_summary_sanitize_when_called_directly() {
    let input = unsafe_input();
    let compiled = compile_capture(&input);
    let report = highlite_compiler::build_capture_report(&input.manifest, &[], &[], &[]);
    let summary = highlite_compiler::build_handoff_summary(
        &input.manifest,
        &[],
        &input.manifest.transcript,
        &[],
        &[],
        &report,
    );

    for (name, text) in [
        (
            "direct report",
            serde_json::to_string(&report).expect("report JSON"),
        ),
        ("direct summary", summary),
        (
            "direct scrawl",
            serde_json::to_string(
                &to_scrawl_bundle(&compiled, &ScrawlExportOptions::default())
                    .expect("scrawl export"),
            )
            .expect("scrawl JSON"),
        ),
    ] {
        for secret in SECRETS {
            assert!(!text.contains(secret), "{name} leaked {secret}:\n{text}");
        }
    }
    assert_eq!(
        report.page.initial_url,
        "https://app.example.com/search".to_owned()
    );
}
