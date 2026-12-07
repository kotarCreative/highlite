# Automation executor

Isolated Cloudflare Worker that runs one bounded, model-driven automation
session per request. It is deliberately separate from the portal Worker and the
Convex deployment.

## Boundary

- `POST /run` is server-to-server only. It requires
  `Authorization: Bearer $HIGHLITE_AUTOMATION_EXECUTOR_KEY`; the comparison is
  timing-safe. The body is bounded JSON and is validated before any isolate is
  created.
- Each request calls `WorkerLoader.load()` for a fresh sandbox with
  `globalOutbound: null` and per-run CPU/subrequest ceilings. The reviewed
  bundle is generated from `sandbox/entry.ts` and the canonical
  `convex/lib/automationModel.ts` by `build.mjs`.
- The sandbox receives only the model selection, prompt, bounded recording
  text, and reviewed tool descriptions. It has no executor key, broker URL,
  permit, provider credential, or general network access.
- The only child capability is `env.BROKER` (`model`, `tool`, `live`). Its
  `WorkerEntrypoint` props are only `{ runId, permit }`. The broker posts to the
  fixed operator endpoint with the host key and returns provider JSON, a tool
  result, or a liveness answer. It rejects redirects and bounds every request
  and response.
- The broker bridge uses `redirect: 'manual'` and rejects any 3xx response.
  Workers rejects `redirect: 'error'`, so `manual` plus an explicit status check
  is the no-redirect contract that works in both the local runtime and at the
  edge.
- The response is only `{ "status": "done" | "failed" | "uncertain" | "stopped" }`.
  No model text, prompt, recording text, permit, key, or upstream error is
  returned.

## `/run`

```json
{
  "runId": "…",
  "permit": "…",
  "model": { "providerId": "openai", "config": { "defaultModel": "…" } },
  "prompt": "…",
  "recordingText": "…",
  "tools": [{ "name": "mcp_0_create_issue", "description": "…", "inputSchema": {} }]
}
```

`providerId` is `openai` or `anthropic`. `config` is non-secret; keys that look
like credentials are rejected. A malformed or oversized request is `400`; bad
auth is `401`; missing or malformed executor configuration is `503`.

## Broker

The executor posts to `$HIGHLITE_AUTOMATION_BROKER_URL`, which must be exactly
`https://<deployment>.convex.site/api/session-automation/broker` (loopback HTTP
is accepted only for local tests). The body is:

```json
{ "runId": "…", "permit": "…", "op": "model", "input": { } }
{ "runId": "…", "permit": "…", "op": "tool", "name": "…", "args": { } }
{ "runId": "…", "permit": "…", "op": "live" }
```

`model` returns provider JSON as the response body. `tool` returns
`{ "ok": true, "text": "…" }` or `{ "ok": false, "uncertain": true|false }`.
`live` returns `{ "ok": true|false }`. Transport, status, timeout, redirect, or
shape failures are converted conservatively: tool failures are `uncertain`,
liveness failures stop the session, and model failures end the turn without a
response.

## Reviewed action scripts (prototype)

`POST /actions/run` is a separate, additive path for an approved explicit
business action that should not pay for a model turn on every recording. It
runs a reviewed [CodeMode](https://www.npmjs.com/package/@opencode/codemode)
script against a version-pinned tool grant. Two actions are shipped:

- `issue-triage` v1, read-only: searches for a possible duplicate issue and
  returns a small recommendation. It cannot create, edit, comment on,
  transition, or delete anything.
- `issue-create` v1, one reviewed write: creates exactly one issue from a
  signed destination plus bounded recording text. The script calls only the
  logical `issues.create` tool; the host derives the destination, fixed title,
  and body and replaces any script-supplied arguments before the broker write.

This executor package does not provide a trigger, UI, action approval workflow,
result delivery, or Convex schema. It exists to prove the runner boundary and
the cost shape; any production opt-in path lives on the Convex side under its
own review and calls this endpoint with a signed grant.

### One model call, many scripted runs (local demo)

The local smoke also demonstrates the intended cost shape without a live model:

1. One injected/mock model call receives the explicit user instruction and
   returns strict JSON only:
   `{ "actionId": "issue-triage", "actionVersion": 1, "input": { "summary": "…" } }`.
2. `src/action-selection.ts` rejects malformed JSON, unknown actions or
   versions, extra keys, and any attempt to supply `tools`, `source`, `code`,
   `grant`, or `model` data. It can only select an action already reviewed in
   `src/codemode-actions.ts`.
3. The selected action and version are reused across several captures. After
   the single selection call, every run makes zero model requests.

The smoke reports the selector count and the total model calls side by side.
This is a local parser/demo, not a model integration: there is no live
selection, no action generation, and no new runtime or HTTP route.

### Boundary and grants

- The request names an `actionId` and `actionVersion`. Source code is resolved
  from the reviewed `src/codemode-actions.ts` catalog; the body cannot supply,
  replace, or generate runner code.
- `issue-triage` grants must be named by `readOnlyTools` and must set
  `readOnly: true`. `issue-create` grants must be exactly one tool named by
  `writeTools` and must set `readOnly: false`. A write tool on the read action,
  a read tool on the write action, an extra tool, or an unknown action is
  rejected with `400` before a sandbox is loaded.
- The read grant keeps the original versioned authority: SHA-256 and HMAC-SHA256
  over the sorted logical name/alias pairs. The write grant uses the shared
  `convex/lib/reviewedActionPlan.ts` basis instead: the fixed action id/version,
  destination, run id, permit, recording input, and sorted
  name/alias/read-only authority. Both use the same SHA-256/HMAC-SHA256 protocol
  and shared executor key. The signature proves the grant came from the holder
  of that key; the key itself never enters the sandbox.
- The digest and signature are integrity/authentication tags, not a deployment
  approval signature: Convex must still derive the grant from the approved
  catalog and persist it with the run.
- The sandbox sees only the reviewed source, bounded input, and logical tool
  names/descriptions/schemas. It never sees the Convex alias, run id, permit,
  destination, executor key, broker URL, model selection, provider credential,
  or a `model` capability. `CodeModeBroker` has only `tool` and `live`.
- The broker requires the logical name to match the host-side grant and the
  required read-only bit. For the write action it ignores every script argument,
  derives the canonical destination/title/body from host-side signed props, and
  only then forwards the alias. Read-only, write-once, and call-count checks are
  repeated in the sandbox runtime, the executor broker, and the Convex broker.
- The write action is one write per run. The sandbox limit is one tool call, the
  host-side broker rejects a second write, and no path retries after a clean or
  uncertain failure.
- Each run gets a fresh Dynamic Worker with `globalOutbound: null` and bounded
  CPU/subrequests. The interpreter has no imports, `eval`, timers, filesystem,
  process, or network. Tool results and script return values never leave the
  sandbox; the response is only `{ "status", "toolCalls" }`.
- The `readOnly` bit is redundant defence in depth, not the source of truth.
  It ultimately comes from the Convex/MCP tool description. For any deployment,
  derive grants from the operator catalog's pinned tools, where possible; MCP
  annotations are server-provided hints and are not a security boundary for an
  admin-added server.
- An action failure is `failed`; a transport/host failure is `uncertain`; a
  revoked activation stops before load as `stopped`. No path retries
  automatically.

### `/actions/run`

The original read action keeps its object `input` and read-only grant:

```json
{
  "runId": "…",
  "permit": "…",
  "actionId": "issue-triage",
  "actionVersion": 1,
  "input": { "summary": "…" },
  "grant": {
    "version": 1,
    "digest": "<sha256 of the canonical authority>",
    "signature": "<hmac-sha256 of the canonical authority with the executor key>",
    "tools": [
      {
        "name": "issues.search",
        "alias": "mcp_0_search_issues",
        "description": "Search existing issues. Read-only.",
        "inputSchema": { "type": "object" },
        "readOnly": true
      }
    ]
  }
}
```

The reviewed write action uses a top-level `destination` and a string `input`
(recording text) with exactly one `readOnly: false` tool:

```json
{
  "runId": "…",
  "permit": "…",
  "actionId": "issue-create",
  "actionVersion": 1,
  "destination": "owner/repo",
  "input": "bounded captions and narration",
  "grant": {
    "version": 1,
    "digest": "<sha256 of the shared write basis>",
    "signature": "<hmac-sha256 of the shared write basis with the executor key>",
    "tools": [
      {
        "name": "issues.create",
        "alias": "mcp_0_create_issue",
        "description": "Create one reviewed issue.",
        "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        "readOnly": false
      }
    ]
  }
}
```

`convex/lib/reviewedActionPlan.ts` is the shared, pure contract for the write:
`REVIEWED_ISSUE_ACTION`, `reviewedIssueArgs(destination, recordingText)`, and
`signReviewedIssueGrant(key, { runId, permit, input, destination, grant })`.
The signature binds the fixed action id/version, destination, run id, permit,
recording input, and sorted tool authority, so changing any of them invalidates
the grant and replaying it on another run fails. The helper returns `null` for
blank text or an invalid/blank destination. The executor verifies the same
basis and uses `reviewedIssueArgs` again to replace script arguments before a
write; the script never supplies the destination, title, or body.

Bad auth is `401`, missing configuration is `503`, and malformed, stale,
wrongly signed, write-capable read grants, read-capable write grants,
out-of-catalog, or altered write input is `400`. The response is `200` with
`{ "status": "completed" | "failed" | "uncertain" | "stopped", "toolCalls": 0 }`.

### Cost evidence

`smoke/codemode-runtime.mjs` runs the real executor in local workerd against a
synthetic, loopback-only model/MCP broker. It executes both the issue-triage
action and the reviewed issue-create write, checks the broker never sees the
logical names, the signed destination is the only destination written, altered
write authority is rejected, and then runs the unchanged `/run` path for
comparison. On this machine, five synthetic read runs produced:

| Path               |    Median | Model requests | Tool calls |
| ------------------ | --------: | -------------: | ---------: |
| `/actions/run`     | ~95-105ms |              0 |          5 |
| `/run` (synthetic) |  ~10-12ms |             10 |          5 |

The synthetic model responds immediately, so the local latency difference is
interpreter startup, not production cost. The useful result is that the action
path makes **zero model requests** and sends **zero prompt/recording bytes** to
a provider. A real provider round trip dominates that local overhead. The smoke
is a benchmark harness, not a claim about provider pricing or production
latency.

### Dependency and build

The CodeMode runtime is pinned in this app's `package.json`
(`@opencode/codemode@2.4.5`, `effect@4.1.0`) and generated into
`src/codemode-runtime.txt` plus `src/codemode-runtime.meta.json`. A clean
checkout should run the workspace install before rebuilding it. `build.mjs
--check` can verify a committed artifact offline by matching the recorded
dependency versions and source/bundle hashes; rebuilding after a source change
needs the installed package (or `HIGHLITE_CODEMODE_NODE_PATH` pointing at a
temporary install).

### Explicitly not shipped

- No Convex action draft, approval, enable/pause, run table, trigger, UI, or
  result/evidence delivery. The endpoint is not called by the portal. No
  Convex-side grant persistence or dispatch is shipped; the HMAC contract and
  shared signing helper are documented so a future opt-in implementation can
  use them.
- No arbitrary write-capable action, ticket edit, comment, transition, or
  general tool scripting. The only write is the reviewed `issue-create` action
  with one `issues.create` tool and one attempt. There is no shell, code
  execution, filesystem, offensive-security, or egress tool on either action.
- No live model selection, model integration, or generation/repair of action
  code; the selection demo uses one injected mock response and can select only
  the read action. No runtime code upload and no self-modification.
- No live provider or MCP run, deployment, or production validation. The
  numbers above are local synthetic measurements.

## Configuration

Set these on the executor Worker, never in this repository:

| Name                               | Kind   | Meaning                                                |
| ---------------------------------- | ------ | ------------------------------------------------------ |
| `HIGHLITE_AUTOMATION_EXECUTOR_KEY` | secret | High-entropy bearer key shared with the Convex action. |
| `HIGHLITE_AUTOMATION_BROKER_URL`   | var    | Exact operator Convex broker URL.                      |

The corresponding Convex deployment values are
`HIGHLITE_AUTOMATION_EXECUTOR_KEY` and `HIGHLITE_AUTOMATION_EXECUTOR_URL`
(the executor's `https://…/run` URL).

## Local checks

```sh
node build.mjs                    # regenerate both static artifacts
node build.mjs --check            # fail if either artifact is stale
node test/run.mjs                 # bounded protocol/broker/action tests, mocked fetch
node smoke/runtime.mjs            # real local Miniflare/workerd smoke for /run
node smoke/codemode-runtime.mjs   # real local action smoke + synthetic benchmark
../../../node_modules/.bin/tsc --noEmit -p tsconfig.json
```

The two smoke scripts use the installed workspace Miniflare and a loopback
broker only. They contact no provider, MCP server, cloud account, or remote
host, and they deploy nothing.

`smoke/runtime.mjs` runs the real `src/index.ts` in the installed local
Miniflare/workerd runtime with a real `worker_loaders` binding. It starts a
loopback HTTP broker that returns only synthetic OpenAI-shaped JSON, completes a
model-only run and a tool-call run, checks `401`/`400`, and loads a probe
Dynamic Worker with `globalOutbound: null` to prove global `fetch()` is denied.
It contacts no provider, uses no account credentials, and deploys nothing. It
requires the workspace's installed Miniflare package and fails with a clear
message if it cannot find it.

A Wrangler dry run is allowed and does not publish:

```sh
../node_modules/.bin/wrangler deploy --dry-run --config ./wrangler.jsonc \
  --outdir .wrangler/dry-run
```

Do not deploy this Worker, create cloud resources, or put real values in
Wrangler configuration as part of a code change.
