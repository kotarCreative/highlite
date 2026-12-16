//! Bounded, sanitized session context published beside selected frames.
//!
//! The context is a derived view of the canonical compiler's sanitized report
//! and selected-frame metadata. It contains recorded page/environment context,
//! ordered browser actions, narration, annotations, and frame metadata. Raw
//! manifest payloads, storage paths, credentials, audio/video, and unselected
//! frames never appear here.

use highlite_compiler::{
    AnnotationKind, CaptureReport, CompiledBundle, ReportAction, ReportContext, ViewportRect,
};
use serde::{Deserialize, Serialize};

use crate::artifacts::PublicFrame;

pub const SESSION_CONTEXT_SCHEMA_VERSION: u32 = 1;

const MAX_ACTIONS: usize = 300;
const MAX_NARRATION: usize = 300;
const MAX_CONTEXT_ENTRIES: usize = 100;
const MAX_NOTES: usize = 50;
const MAX_ANNOTATIONS: usize = 100;
const MAX_PAGE_TITLE_CHARS: usize = 300;
const MAX_URL_CHARS: usize = 1_000;
const MAX_CONTEXT_NAME_CHARS: usize = 100;
const MAX_CONTEXT_VALUE_CHARS: usize = 2_000;
const MAX_NOTE_CHARS: usize = 1_000;
const MAX_ACTION_CHARS: usize = 1_000;
const MAX_LABEL_CHARS: usize = 300;
const MAX_SELECTOR_CHARS: usize = 300;
const MAX_FIELD_CHARS: usize = 64;
const MAX_VALUE_CHARS: usize = 500;
const MAX_OPTION_CHARS: usize = 200;
const MAX_OPTION_LABELS: usize = 16;
const MAX_NARRATION_CHARS: usize = 2_048;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextPage {
    pub initial_url: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextEntry {
    pub scope: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextTarget {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextField {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextValue {
    pub captured: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub option_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub option_labels: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextSubmit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub submitter_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextAction {
    pub seq: u64,
    pub at_ms: u64,
    pub kind: String,
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<SessionContextTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<SessionContextField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<SessionContextValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub submit: Option<SessionContextSubmit>,
    pub frame_indexes: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextNarration {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContextAnnotation {
    pub at_ms: u64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub schema_version: u32,
    pub duration_ms: u64,
    pub page: SessionContextPage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<ViewportRect>,
    pub environment: Vec<SessionContextEntry>,
    pub context: Vec<SessionContextEntry>,
    pub notes: Vec<String>,
    pub limitations: Vec<String>,
    pub actions: Vec<SessionContextAction>,
    pub narration: Vec<SessionContextNarration>,
    pub annotations: Vec<SessionContextAnnotation>,
    pub frames: Vec<PublicFrame>,
}

fn bounded_text(value: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    let mut pending_space = false;
    for character in value.chars() {
        if character.is_control() || character.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            if count >= max_chars {
                break;
            }
            out.push(' ');
            count += 1;
            pending_space = false;
            if count >= max_chars {
                break;
            }
        }
        if count >= max_chars {
            break;
        }
        out.push(character);
        count += 1;
    }
    out.trim_end().to_owned()
}

fn optional_text(value: &str, max_chars: usize) -> Option<String> {
    let value = bounded_text(value, max_chars);
    (!value.is_empty()).then_some(value)
}

fn context_entries(entries: &[ReportContext]) -> Vec<SessionContextEntry> {
    entries
        .iter()
        .take(MAX_CONTEXT_ENTRIES)
        .map(|entry| SessionContextEntry {
            scope: bounded_text(&entry.scope, MAX_CONTEXT_NAME_CHARS),
            value: bounded_text(&entry.value, MAX_CONTEXT_VALUE_CHARS),
        })
        .collect()
}

fn context_action(
    action: &ReportAction,
    frame_by_id: &std::collections::HashMap<&str, usize>,
) -> SessionContextAction {
    let mut frame_indexes: Vec<usize> = action
        .evidence
        .keyframe_ids
        .iter()
        .filter_map(|id| frame_by_id.get(id.as_str()).copied())
        .collect();
    frame_indexes.sort_unstable();
    frame_indexes.dedup();

    SessionContextAction {
        seq: action.seq,
        at_ms: action.at_ms,
        kind: action.kind.as_str().to_owned(),
        action: bounded_text(&action.action, MAX_ACTION_CHARS),
        target: action.target.as_ref().map(|target| SessionContextTarget {
            tag: target
                .tag
                .as_deref()
                .and_then(|v| optional_text(v, MAX_LABEL_CHARS)),
            role: target
                .role
                .as_deref()
                .and_then(|v| optional_text(v, MAX_LABEL_CHARS)),
            label: target
                .label
                .as_deref()
                .and_then(|v| optional_text(v, MAX_LABEL_CHARS)),
            selector: target
                .selector
                .as_deref()
                .and_then(|v| optional_text(v, MAX_SELECTOR_CHARS)),
        }),
        field: action.field.as_ref().map(|field| SessionContextField {
            kind: bounded_text(&field.kind, MAX_FIELD_CHARS),
            input_type: field
                .input_type
                .as_deref()
                .and_then(|v| optional_text(v, MAX_FIELD_CHARS)),
        }),
        value: action.value.as_ref().map(|value| SessionContextValue {
            captured: value.captured,
            text: value
                .text
                .as_deref()
                .and_then(|v| optional_text(v, MAX_VALUE_CHARS)),
            option_label: value
                .option_label
                .as_deref()
                .and_then(|v| optional_text(v, MAX_OPTION_CHARS)),
            option_labels: value.option_labels.as_ref().map(|labels| {
                labels
                    .iter()
                    .take(MAX_OPTION_LABELS)
                    .map(|label| bounded_text(label, MAX_OPTION_CHARS))
                    .collect()
            }),
            checked: value.checked,
            filled: value.filled,
        }),
        submit: action.submit.as_ref().map(|submit| SessionContextSubmit {
            method: submit
                .method
                .as_deref()
                .and_then(|v| optional_text(v, MAX_FIELD_CHARS)),
            action: submit
                .action
                .as_deref()
                .and_then(|v| optional_text(v, MAX_URL_CHARS)),
            submitter_label: submit
                .submitter_label
                .as_deref()
                .and_then(|v| optional_text(v, MAX_LABEL_CHARS)),
        }),
        frame_indexes,
    }
}

fn build_from_report(
    report: &CaptureReport,
    compiled: &CompiledBundle,
    frames: Vec<PublicFrame>,
) -> SessionContext {
    let frame_by_id: std::collections::HashMap<&str, usize> = compiled
        .keyframes
        .iter()
        .map(|keyframe| (keyframe.id.as_str(), keyframe.index))
        .collect();

    let actions = report
        .actions
        .iter()
        .take(MAX_ACTIONS)
        .map(|action| context_action(action, &frame_by_id))
        .collect();

    let narration = report
        .narration
        .iter()
        .take(MAX_NARRATION)
        .map(|segment| SessionContextNarration {
            start_ms: segment.start_ms,
            end_ms: segment.end_ms,
            text: bounded_text(&segment.text, MAX_NARRATION_CHARS),
        })
        .collect();

    let annotations = compiled
        .manifest
        .annotations
        .iter()
        .take(MAX_ANNOTATIONS)
        .map(|annotation| SessionContextAnnotation {
            at_ms: annotation.at_ms,
            kind: match annotation.kind {
                AnnotationKind::Freehand => "freehand",
                AnnotationKind::Circle => "circle",
                AnnotationKind::Arrow => "arrow",
                AnnotationKind::Highlight => "highlight",
            }
            .to_owned(),
        })
        .collect();

    SessionContext {
        schema_version: SESSION_CONTEXT_SCHEMA_VERSION,
        duration_ms: compiled.manifest.duration_ms,
        page: SessionContextPage {
            initial_url: bounded_text(&report.page.initial_url, MAX_URL_CHARS),
            title: bounded_text(&report.page.title, MAX_PAGE_TITLE_CHARS),
        },
        viewport: report.viewport.or(compiled.manifest.viewport),
        environment: context_entries(&report.environment),
        context: context_entries(&report.context),
        notes: report
            .notes
            .iter()
            .take(MAX_NOTES)
            .map(|note| bounded_text(note, MAX_NOTE_CHARS))
            .collect(),
        limitations: report
            .limitations
            .iter()
            .take(MAX_NOTES)
            .map(|note| bounded_text(note, MAX_NOTE_CHARS))
            .collect(),
        actions,
        narration,
        annotations,
        frames,
    }
}

pub fn build_session_context(
    compiled: &CompiledBundle,
    frames: Vec<PublicFrame>,
) -> SessionContext {
    build_from_report(&compiled.report, compiled, frames)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> SessionContext {
        SessionContext {
            schema_version: SESSION_CONTEXT_SCHEMA_VERSION,
            duration_ms: 12_000,
            page: SessionContextPage {
                initial_url: "https://app.example.test/settings".to_owned(),
                title: "Settings".to_owned(),
            },
            viewport: Some(ViewportRect {
                x: 0.0,
                y: 0.0,
                width: 1280.0,
                height: 720.0,
            }),
            environment: vec![SessionContextEntry {
                scope: "environment".to_owned(),
                value: "desktop 1280x720".to_owned(),
            }],
            context: vec![SessionContextEntry {
                scope: "page".to_owned(),
                value: "settings form".to_owned(),
            }],
            notes: vec!["Observed actions only.".to_owned()],
            limitations: vec!["Narration timing is approximate.".to_owned()],
            actions: vec![SessionContextAction {
                seq: 1,
                at_ms: 1_500,
                kind: "click".to_owned(),
                action: "Clicked button “Save”".to_owned(),
                target: Some(SessionContextTarget {
                    tag: Some("button".to_owned()),
                    role: Some("button".to_owned()),
                    label: Some("Save".to_owned()),
                    selector: Some("#save".to_owned()),
                }),
                field: None,
                value: None,
                submit: None,
                frame_indexes: vec![1],
            }],
            narration: vec![SessionContextNarration {
                start_ms: 1_000,
                end_ms: 2_000,
                text: "The save button does nothing.".to_owned(),
            }],
            annotations: vec![SessionContextAnnotation {
                at_ms: 1_600,
                kind: "circle".to_owned(),
            }],
            frames: vec![PublicFrame {
                index: 1,
                timestamp_ms: 1_500,
                caption: "Clicked Save".to_owned(),
                transcript: "The save button does nothing.".to_owned(),
            }],
        }
    }

    #[test]
    fn shared_fixture_matches_the_session_context_contract() {
        let raw = include_str!("../../../fixtures/contracts/v1/session-context.json");
        let suite: serde_json::Value = serde_json::from_str(raw).unwrap();
        assert_eq!(suite["contract"], "session-context");
        assert_eq!(suite["version"], 1);
        let valid = suite["valid"].as_array().unwrap();
        assert!(!valid.is_empty());
        for case in valid {
            let context: SessionContext = serde_json::from_value(case["context"].clone()).unwrap();
            assert_eq!(serde_json::to_value(&context).unwrap(), case["context"]);
        }
        let expected = fixture();
        assert_eq!(serde_json::to_value(expected).unwrap(), valid[0]["context"]);
    }

    #[test]
    fn bounds_untrusted_text_without_splitting_characters() {
        let value = format!("  a\u{0000}\n 😀{}  ", "x".repeat(50));
        let bounded = bounded_text(&value, 4);
        assert_eq!(bounded, "a 😀x");
        assert_eq!(bounded_text("  one\n two  ", 100), "one two");
    }
}
