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
node build.mjs            # regenerate src/sandbox-bundle.ts
node build.mjs --check    # fail if the checked-in bundle is stale
node test/run.mjs         # bounded protocol/broker tests, mocked fetch
node smoke/runtime.mjs    # real local Miniflare/workerd runtime smoke
../node_modules/.bin/tsc --noEmit -p tsconfig.json
```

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
