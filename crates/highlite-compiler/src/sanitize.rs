//! Deterministic output sanitization for captured data.
//!
//! The raw capture on disk is the evidence. Public bundle artifacts are derived
//! views of it and must not contain values the capture did not explicitly mark as
//! captured, nor URL credentials, query strings, or fragments. This module is the
//! single place that enforcement lives, and it runs before any artifact is derived.
//!
//! Scope is deliberately narrow: this is not PII detection. It enforces the
//! capture manifest's own `valueCaptured` contract for form events and strips the
//! non-address parts of known URL fields. Free-form labels, selectors, transcript
//! text, and context values are left alone because the capture surface owns those
//! decisions.

use serde_json::Value;

use crate::model::{HighliteManifest, TimelineEvent, TimelineKind};

/// Payload keys that carry a form field's value. They are present only when the
/// manifest marks the event `valueCaptured: true`.
const FIELD_VALUE_KEYS: [&str; 3] = ["value", "optionLabel", "optionLabels"];

/// Payload keys that are URLs rather than free-form text.
const URL_PAYLOAD_KEYS: [&str; 5] = ["to", "from", "action", "url", "href"];

fn is_form_value_event(kind: TimelineKind) -> bool {
    matches!(kind, TimelineKind::Input | TimelineKind::Change)
}

/// Remove user-info, query strings, and fragments while preserving the shape that
/// makes a URL an address (scheme, authority, port, and path).
///
/// This function is idempotent and leaves clean URLs byte-for-byte unchanged.
pub fn sanitize_url(value: &str) -> String {
    let (prefix, rest) = if let Some(index) = value.find("://") {
        (&value[..index + 3], &value[index + 3..])
    } else if let Some(rest) = value.strip_prefix("//") {
        ("//", rest)
    } else {
        return value.split(['?', '#']).next().unwrap_or(value).to_owned();
    };

    let rest = rest.split(['?', '#']).next().unwrap_or(rest);
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    // Drop any user-info component so credentials cannot enter an artifact. A
    // password may itself contain `@`, so keep only the final authority segment.
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    format!("{prefix}{authority}{path}")
}

/// A human-facing URL with the scheme removed and a bare `/` path trimmed.
///
/// Reports, summaries, and Scrawl exports show this form. It still runs through
/// [`sanitize_url`], so credentials, queries, and fragments cannot reappear.
pub fn display_url(value: &str) -> String {
    let sanitized = sanitize_url(value);
    let rest = sanitized
        .split_once("://")
        .map_or(sanitized.as_str(), |(_, rest)| rest);
    match rest.find('/') {
        Some(index) if &rest[index..] == "/" => rest[..index].to_owned(),
        Some(_) => rest.to_owned(),
        None => rest.to_owned(),
    }
}

fn sanitize_event(event: &mut TimelineEvent) {
    if is_form_value_event(event.kind) {
        let captured = event
            .payload
            .get("valueCaptured")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !captured {
            for key in FIELD_VALUE_KEYS {
                event.payload.remove(key);
            }
        }
    }

    for key in URL_PAYLOAD_KEYS {
        let Some(Value::String(value)) = event.payload.get_mut(key) else {
            continue;
        };
        let clean = sanitize_url(value);
        if clean != *value {
            *value = clean;
        }
    }
}

/// Return a sanitized copy of a manifest.
///
/// The caller's manifest is never modified. Array order, duplicate entries, and
/// capture warnings are preserved exactly; only unsafe field values and URL parts
/// are removed.
pub fn sanitize_manifest(manifest: &HighliteManifest) -> HighliteManifest {
    let mut sanitized = manifest.clone();
    sanitized.page.initial_url = sanitize_url(&sanitized.page.initial_url);
    for target in &mut sanitized.targets {
        target.page_url = sanitize_url(&target.page_url);
    }
    for event in &mut sanitized.timeline {
        sanitize_event(event);
    }
    sanitized
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Page;
    use serde_json::json;

    fn manifest_with_event(event: TimelineEvent) -> HighliteManifest {
        HighliteManifest {
            schema_version: "0.1.0".to_owned(),
            session_id: "session".to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
            page: Page {
                initial_url: "https://user:pass@app.example.com/page?token=secret#frag".to_owned(),
                title: "Page".to_owned(),
            },
            viewport: None,
            duration_ms: 1_000,
            timeline: vec![event],
            targets: Vec::new(),
            annotations: Vec::new(),
            transcript: Vec::new(),
            keyframes: Vec::new(),
            artifacts: Default::default(),
            audio_offset_ms: None,
            video_offset_ms: None,
            capture_warnings: vec!["keep".to_owned(), "keep".to_owned()],
        }
    }

    fn event(kind: TimelineKind, payload: Value) -> TimelineEvent {
        TimelineEvent {
            id: "event".to_owned(),
            seq: 0,
            at_ms: 0,
            kind,
            target_id: None,
            payload: payload
                .as_object()
                .expect("payload object")
                .clone()
                .into_iter()
                .collect(),
        }
    }

    #[test]
    fn strips_credentials_query_and_fragment_but_keeps_the_address() {
        assert_eq!(
            sanitize_url("https://user:pass@app.example.com:8443/search?token=x#result"),
            "https://app.example.com:8443/search"
        );
        assert_eq!(
            sanitize_url("//user:pass@example.com/a?b#c"),
            "//example.com/a"
        );
        assert_eq!(sanitize_url("/relative?b#c"), "/relative");
        assert_eq!(
            sanitize_url("https://app.example.com/clean"),
            "https://app.example.com/clean"
        );
    }

    #[test]
    fn display_url_drops_the_scheme_and_bare_path() {
        assert_eq!(
            display_url("https://app.example.com/search?token=x"),
            "app.example.com/search"
        );
        assert_eq!(display_url("https://app.example.com/"), "app.example.com");
        assert_eq!(display_url("/search?token=x"), "/search");
    }

    #[test]
    fn removes_only_uncaptured_form_values_and_keeps_captured_ones() {
        let mut captured = event(
            TimelineKind::Input,
            json!({ "fieldKind": "text", "valueCaptured": true, "value": "kept" }),
        );
        captured.id = "captured".to_owned();
        let mut hidden = event(
            TimelineKind::Change,
            json!({
                "fieldKind": "select",
                "valueCaptured": false,
                "value": "hidden",
                "optionLabel": "hidden-label",
                "optionLabels": ["hidden-a", "hidden-b"]
            }),
        );
        hidden.id = "hidden".to_owned();
        let missing = event(
            TimelineKind::Change,
            json!({
                "fieldKind": "text",
                "value": "missing-flag",
                "optionLabel": "missing-label"
            }),
        );

        let mut manifest = manifest_with_event(captured);
        manifest.timeline.push(hidden);
        manifest.timeline.push(missing);
        manifest.timeline.push(manifest.timeline[1].clone());

        let sanitized = sanitize_manifest(&manifest);

        assert_eq!(sanitized.timeline[0].payload["value"], json!("kept"));
        for event in &sanitized.timeline[1..3] {
            assert!(!event.payload.contains_key("value"));
            assert!(!event.payload.contains_key("optionLabel"));
            assert!(!event.payload.contains_key("optionLabels"));
        }
        assert_eq!(sanitized.timeline.len(), 4, "duplicates must be preserved");
        assert_eq!(sanitized.capture_warnings, manifest.capture_warnings);
        assert_eq!(sanitized.page.initial_url, "https://app.example.com/page");
    }

    #[test]
    fn sanitizes_known_url_fields_without_touching_context_values() {
        let mut navigate = event(
            TimelineKind::Navigate,
            json!({
                "from": "https://u:p@app.example.com/a?x=1#f",
                "to": "https://u:p@app.example.com/b?y=2#f",
                "source": "pushState"
            }),
        );
        navigate.id = "nav".to_owned();
        let submit = event(
            TimelineKind::Submit,
            json!({ "action": "https://u:p@app.example.com/submit?token=x#f" }),
        );
        let context = event(
            TimelineKind::Context,
            json!({ "scope": "feature", "value": "https://app.example.com/a?token=keep" }),
        );

        let mut manifest = manifest_with_event(navigate);
        manifest.timeline.push(submit);
        manifest.timeline.push(context);

        let sanitized = sanitize_manifest(&manifest);

        assert_eq!(
            sanitized.timeline[0].payload["from"],
            json!("https://app.example.com/a")
        );
        assert_eq!(
            sanitized.timeline[0].payload["to"],
            json!("https://app.example.com/b")
        );
        assert_eq!(
            sanitized.timeline[1].payload["action"],
            json!("https://app.example.com/submit")
        );
        assert_eq!(
            sanitized.timeline[2].payload["value"],
            json!("https://app.example.com/a?token=keep"),
            "context values are not a URL field and must not be pattern-matched"
        );
    }

    #[test]
    fn is_idempotent() {
        let manifest = manifest_with_event(event(
            TimelineKind::Input,
            json!({ "valueCaptured": false, "value": "hidden" }),
        ));
        let once = sanitize_manifest(&manifest);
        let twice = sanitize_manifest(&once);
        assert_eq!(once, twice);
    }
}
