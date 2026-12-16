# Automation executor

Isolated Cloudflare Worker for one reviewed, provider-agnostic workflow plan per
request. It is deliberately separate from the portal Worker and the Convex
deployment.

## Boundary

- `POST /actions/run` is server-to-server only. It requires
  `Authorization: Bearer $HIGHLITE_AUTOMATION_EXECUTOR_KEY`; comparison is
  timing-safe. The body is bounded JSON and is validated before any isolate is
  created.
- A request names the canonical `workflow-plan` v1 action and carries a
  validated versioned plan plus a digest-bound tool grant signed with the shared
  executor key. It never supplies runner source, a model selection, a provider
  credential, or arbitrary tool authority.
- The host compiles the plan to a confined script with
  `convex/automations/workflowPlan.ts`. Each request calls `WorkerLoader.load()` for a
  fresh sandbox with `globalOutbound: null` and per-run CPU/subrequest
  ceilings. The sandbox bundle comes from `sandbox/codemode.ts` and the
  installed `@opencode/codemode`.
- The sandbox receives only logical tool names (`step.sX`), bounded recording
  text, a broker-backed `agent.judge` pseudo-tool with fixed read-only session-context tools, and
  (when the plan has an agent step) an `agent.run` pseudo-tool backed by the broker's bounded
  model loop. It has no executor key, broker URL, permit, provider credential, MCP token, or
  general network access.
- The only child capability is `env.BROKER` (`tool`, `judge`, `agent`, `live`). Its
  props carry the run id, permit, plan, and grant. The broker posts to the fixed
  operator endpoint with the host key; it rejects redirects and bounds every
  request and response.
- The response is only
  `{ "status": "completed" | "skipped" | "failed" | "uncertain" | "stopped", "toolCalls": n }`.
  No model text, prompt, recording text, permit, key, or upstream error is
  returned.

## Plan shape

A plan is a forward-only graph with many ordered, reachable MCP steps, judgments, bounded agent
steps, conditions, and terminal stops within a shared run budget. MCP steps use exact
operator-pinned catalog tools or workspace MCP tools allowed by the connection's permission
preset:

- catalog `read` tools are pinned read-only;
- catalog `write` tools are pinned `automatic` (create-only, never destructive);
- workspace custom/OAuth endpoints follow their preset: Read-only allows reads only, legacy
  non-destructive write allows reads and non-destructive writes, and Full access allows all
  discovered tools including destructive ones;
- each argument is a typed source: recording text, literal, read result text, judgment reason, an earlier MCP result field, or a selected-frame attachment part (`base64`, `sha256`, `filename`). Frame bytes/checksums are resolved by the Convex broker, not the sandbox.

A plan with no judgment step is deterministic and makes no model call at runtime. Convex
independently revalidates the live connection, plan step, argument key/type shape, and write budget
on every broker call. Each write node is claimed once atomically, each reviewed catalog connection
permits one write per connection per run, and workspace writes count against the shared write-step
budget. No write is retried after uncertainty.

The graph may have up to 64 reachable steps, but the shared per-run budget is 20 MCP/judgment
broker calls, 8 judgments, and 10 write steps. These are execution budgets, not per-step-type
caps. An oversized plan is rejected with a clear error rather than truncated, silently shortened,
or segmented. A plan runs in one sandbox: there is no checkpointing or multi-worker segmentation,
so a slow run can still exhaust the single-worker timeout and end without a retry.

## Broker

The executor posts to `$HIGHLITE_AUTOMATION_BROKER_URL`, which must be exactly
`https://<deployment>.convex.site/api/session-automation/broker` (loopback HTTP
is accepted only for local tests). The body is:

```json
{ "runId": "…", "permit": "…", "op": "live" }
{ "runId": "…", "permit": "…", "op": "judge", "input": { "instruction": "…", "text": "…", "context": "…" } }
{ "runId": "…", "permit": "…", "op": "agent", "input": { "stepId": "s0", "text": "…", "context": "…" } }
{ "runId": "…", "permit": "…", "op": "tool", "name": "step.s0", "args": { } }
```

`judge` returns a strict `{ "ok": true, "decision": { "decision": boolean, "reason": "…" } }`
or a generic failure. `agent` runs one bounded model tool loop over the plan step's exact
approved tools and returns `{ "ok": true, "text": "…" }` or
`{ "ok": false, "uncertain": true|false }`. `tool` returns `{ "ok": true, "text": "…" }` or
`{ "ok": false, "uncertain": true|false }`. `live` returns
`{ "ok": true|false }`. Transport, status, timeout, redirect, or shape failures
are conservative: an uncertain write is never retried, and liveness failure
stops the run before loading a sandbox.

## Code Mode containment

The generated script runs in the installed `@opencode/codemode` interpreter. It
has no imports, `eval`, timers, filesystem, process, or network. Tool names are
logical; the host broker holds the real Convex aliases. The sandbox cannot widen
the plan, call an ungranted tool, replay a granted write, or reach another run.

## Configuration

Set these on the executor Worker, never in this repository:

| Name                               | Kind   | Meaning                                                |
| ---------------------------------- | ------ | ------------------------------------------------------ |
| `HIGHLITE_AUTOMATION_EXECUTOR_KEY` | secret | High-entropy bearer key shared with the Convex action. |
| `HIGHLITE_AUTOMATION_BROKER_URL`   | var    | Exact operator Convex broker URL.                      |

The corresponding Convex deployment values are
`HIGHLITE_AUTOMATION_EXECUTOR_KEY` and `HIGHLITE_AUTOMATION_EXECUTOR_URL` (the
executor's `https://…/run` base URL; the action path is derived as
`/actions/run`).

## Local checks

```sh
node build.mjs                    # regenerate the CodeMode runner artifact
node build.mjs --check            # fail if the artifact is stale
node test/run.mjs                 # bounded protocol/broker tests, mocked fetch
../../../node_modules/.bin/tsc --noEmit -p tsconfig.json
```

These checks contact no provider, MCP server, cloud account, or remote host and
deploy nothing. A Wrangler dry run is allowed and does not publish:

```sh
../node_modules/.bin/wrangler deploy --dry-run --config ./wrangler.jsonc \
  --outdir .wrangler/dry-run
```

Do not deploy this Worker, create cloud resources, or put real values in
Wrangler configuration as part of a code change.
