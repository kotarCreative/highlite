# Prompt-authored session workflows

Implemented locally as the replacement for the two authoring modes. This document does not describe deployed behavior.

## Author, review, enable

1. An owner or admin writes a prompt, selects a model, and chooses MCP connections. Generation sees only the prompt and eligible tool descriptions and schemas. It does not receive recordings or invoke MCP tools to draft the workflow.
2. The model proposes a bounded, structured workflow using general steps: call an eligible MCP tool, branch on a condition, ask the model for a decision, or stop. The server validates the plan and its argument sources against the selected connections. The flowchart renders that same plan, showing each branch, data source, model step, and exact external operation. The model does not supply executable JavaScript or a separate flowchart.
3. The admin can refine the prompt and regenerate the draft. Draft changes do not affect the active revision. **Approve & enable** publishes the exact reviewed plan and its connection grants. A stale preview or changed grant requires fresh review. Retire the two old automation modes rather than migrating or replaying them.

## Execute with OpenCode Code Mode

Deterministically compile the approved plan into a script and run it through the existing `@opencode/codemode` dependency in the automation executor, reusing its isolated Worker setup. Do not add an alternate evaluator or an in-process fallback. Keep generated scripts free of imports, unrestricted network access, credentials, and database bindings. The executor must fail closed if the approved plan or isolation setup cannot be verified.

Code Mode contains the script; the existing Convex broker authorizes its effects. The broker must enforce live authorization, the approved tool and argument constraints, call and write budgets, and no retry after an uncertain write. Support eligible reads and explicitly approved writes across MCP services according to each connection's pinned modes or permission preset, including destructive tools only under Full access; reject unsupported tools or schemas rather than guessing. Runtime data must not select tools, re-route writes to a different destination, or widen grants. A model step has no tool access and returns a bounded, validated value for a declared branch; it cannot rewrite the plan. A run that never reaches a model step makes no model call.

Only eligible new portal recordings that finish processing successfully trigger each enabled automation, once per capture and automation. Preserve existing disclosure, evidence minimization, pause, retention, and workspace-wide fan-out/rate limits. Keep recording text, tool inputs/outputs, and model responses out of workflow storage and logs.

Judge steps receive bounded captions/narration automatically and may call fixed broker-backed read-only session context tools on demand for sanitized recorded browser interactions, narration, page context, annotations, frame metadata, and selected screenshots. The isolated sandbox itself never receives artifact credentials or raw media. Judge reasons may carry bounded multiline Markdown (up to 8,000 characters) for content-generation steps, with multiline Markdown allowed in tool arguments. Approved MCP write steps may also bind a top-level scalar field from an earlier MCP JSON result and selected-frame attachment parts (`base64`, `sha256`, `filename`); opaque frame argument markers are resolved only in the Convex broker from the private artifact reader.

Plans can chain multiple reads, judgments, branches, and writes. The current single-sandbox runner supports up to 64 graph steps and budgets each run for up to 20 combined MCP and judgment calls, including at most 8 judgments and 10 writes. Workspace-added bearer-token and OAuth MCP connections follow their configured permission preset (Read-only reads; legacy non-destructive writes; Full access including destructive tools), while the operator-reviewed catalog pins its tools and caps writes at one per catalog connection per run. Any plan with a judge requires recording disclosure marker version 4; deterministic plans with writes require version 3; deterministic read-only plans require version 2. Longer runs would require execution across multiple sandboxes; that is not implemented.

## Acceptance example

For “Notify the onboarding team about setup friction,” the chart could show: skip empty input → ask the model whether the session shows setup friction → stop or post to the approved team channel. The same workflow steps should work with other MCP services without adding a new automation mode. Local tests should prove that draft generation performs no tool calls, stale approvals fail, a no-model path makes zero model calls, and the actual Code Mode runner cannot exceed its broker grants.
