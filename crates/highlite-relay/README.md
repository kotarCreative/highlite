# highlite-relay (Rust)

Authenticated relay with two capture paths. The **v2** path accepts an approved,
browser-compiled ZIP, stores it verbatim in a separate `v2/` data namespace, and serves it to
authenticated read clients without recompiling, re-rendering, or transcribing it. The
**v1 compatibility** path accepts a raw session ZIP, compiles it with the canonical compiler,
and stores a downloadable agent bundle; existing SDK and native clients keep that behavior
unchanged.

There is no relay in a v2 embed by default. A site opts in with
`data-highlite-relay-endpoint` targeting `/v2/sessions`, sends only after an explicit review
action, and receives only `{ sessionId, status: 'ready' }`. The stored ZIP is the browser's
output, not proof that the canonical compiler produced it.

A workspace can review stored v2 sessions through the portal's authenticated, read-only
Sessions view. That view is a server-side read client for one dedicated relay per deployment:
the portal Worker holds the read token, revalidates Better Auth membership on every request,
and never exposes the token or a direct read link to the browser. The relay itself still
serves no HTML UI or dashboard, and the portal view is not multi-tenant.

The v2 routes below are the implemented route contract, backed by the route tests in
`reviewed_sessions.rs`. Those tests cover stored bytes, authorization, status codes, frames,
comments, and v1 isolation; they are not an end-to-end browser-to-relay verification. See
[Verification](#verification).

## Run

Copy the example configuration and replace the secrets:

```sh
cp crates/highlite-relay/relay.env.example relay.env
chmod 600 relay.env
# edit relay.env
highlite-relay --env-file ./relay.env
```

With the workspace scripts:

```sh
pnpm relay -- --env-file ./relay.env
```

`--env-file` is repeatable; later files override earlier ones. Process environment
variables override the file, and the `--bind` / `--data-dir` command-line overrides take
precedence over both. `HIGHLITE_RELAY_ENV_FILE` can provide a default path.

The relay has no HTML UI and no `--ui` flag or `HIGHLITE_RELAY_UI` setting. Startup prints
the listener address and data directory, never a token or tokenized URL. Session review is an
authenticated HTTP read, or the portal's authenticated Sessions view when that deployment
configures its gateway; see [Local access and hosting](#local-access-and-hosting).

The config file is ordinary dotenv syntax. See
[`relay.env.example`](relay.env.example) for every supported setting, including limits,
v1 webhooks, and optional v1 relay-side transcription.

V2 compiled-capture ingest uses the relay's existing ingest credentials:
`HIGHLITE_RELAY_INGEST_TOKEN` authorizes both `/v1/sessions` and `/v2/sessions`, so there is no
second ingest setting or token to provision. Reads use `HIGHLITE_RELAY_READ_TOKEN`; keep the
two roles separate, because v2 reads reject a read token whose value also appears in the
ingest list. The v2 path uses the same listener, data directory, Host/Origin allowlists, and
upload size bound, but its sessions live under the separate `v2/` namespace and are never
compiled, transcribed, or run through recipes, providers, pipelines, or webhooks.

A relay used by the portal Sessions view must be dedicated to that one workspace. The portal
pins its relay endpoint, read token, and Better Auth organization server-side; do not share
one relay's `v2/` data between workspaces or treat a session's source label as a tenant
boundary. The relay read token stays server-side in the portal Worker and is never part of
the embed or browser request. The gateway streams list, detail, frame, and bundle reads with
`no-store`, revalidates membership on every request, and writes none of that data to portal
storage.

```sh
# A production deployment can layer a base file with a secret file.
highlite-relay --env-file ./relay.env --env-file /run/secrets/highlite-relay.env
```

## Compiler settings

These settings apply only to the v1 `/v1/sessions` compatibility path, which compiles a raw
upload. The v2 route never invokes the compiler, transcriber, frame renderer, or bundle
writer, so these values do not affect v2 storage or downloads. The relay passes env-backed
options into `compile_capture` and `write_bundle`. Unset values keep the compiler's normal
behavior.

| Env var                              | Default                    | Effect                         |
| ------------------------------------ | -------------------------- | ------------------------------ |
| `HIGHLITE_RELAY_MAX_KEYFRAMES`       | duration-based 6–12 budget | Override the keyframe cap      |
| `HIGHLITE_RELAY_MIN_GAP_MS`          | `500`                      | Minimum gap between keyframes  |
| `HIGHLITE_RELAY_CLAUSE_GAP_MS`       | `1500`                     | Narration clause gap           |
| `HIGHLITE_RELAY_CROP_PADDING_PX`     | `24`                       | Padding around planned crops   |
| `HIGHLITE_RELAY_CROP`                | `true`                     | Crop frames to targets         |
| `HIGHLITE_RELAY_COVERAGE`            | `true`                     | Coverage-based frame selection |
| `HIGHLITE_RELAY_SPEECH_CUES`         | `true`                     | Spoken-cue frame selection     |
| `HIGHLITE_RELAY_CUE_WINDOW_MS`       | `1200`                     | Spoken-cue search window       |
| `HIGHLITE_RELAY_BURN_ANNOTATIONS`    | `true`                     | Burn annotations into frames   |
| `HIGHLITE_RELAY_CONTACT_SHEET`       | `true`                     | Write `contact-sheet.png`      |
| `HIGHLITE_RELAY_CONTACT_SHEET_WIDTH` | `1600`                     | Contact sheet width in pixels  |

`HIGHLITE_RELAY_COMPILED_AT` is intentionally not exposed; the compiler uses the
manifest's creation time.

## Endpoints

### V2 browser-compiled sessions

| Method | Path                           | Auth   | Purpose                                 |
| ------ | ------------------------------ | ------ | --------------------------------------- |
| POST   | `/v2/sessions`                 | ingest | Store an approved compiled ZIP verbatim |
| GET    | `/v2/sessions`                 | read   | List v2 sessions                        |
| GET    | `/v2/sessions/{id}`            | read   | Stored metadata, source, and comments   |
| GET    | `/v2/sessions/{id}/bundle.zip` | read   | Download the exact stored ZIP           |
| GET    | `/v2/sessions/{id}/frames/{n}` | read   | Read frame `n` (1-based) as a PNG       |

The v2 list, detail, bundle, and frame routes require the read token **and** the exact
`Origin`/`Host` checks. The embed never receives a read link or calls them. The frame route
accepts only a positive decimal `n` up to the session's frame count, returns `image/png` with
`no-store` and `nosniff`, and returns `404` for zero, a non-number, an out-of-range index, or a
missing session. Names are never used to locate a frame.

```sh
curl -X POST http://127.0.0.1:8787/v2/sessions \
  -H "Authorization: Bearer $HIGHLITE_RELAY_INGEST_TOKEN" \
  -H "Content-Type: application/zip" \
  --data-binary @highlite-session-compiled.zip

curl -H "Authorization: Bearer $HIGHLITE_RELAY_READ_TOKEN" \
  http://127.0.0.1:8787/v2/sessions/<session-id>

curl -H "Authorization: Bearer $HIGHLITE_RELAY_READ_TOKEN" \
  -o highlite-session-compiled.zip \
  http://127.0.0.1:8787/v2/sessions/<session-id>/bundle.zip
```

A successful first v2 POST returns `201 Created` with exactly:

```json
{ "sessionId": "…", "status": "ready" }
```

It returns no summary, status URL, bundle URL, frame list, comments, or credentials. A
duplicate POST for an already published session id returns `200 OK` with the same two fields
and keeps the first stored ZIP and comments; concurrent duplicates converge on one first
session. Wrong content types, malformed archives, or failed validation return a `4xx` before
anything is published. The relay stores the request bytes verbatim and does not compile,
re-render, transcribe, or rewrite them, so status is `ready` at ingest.

A v2 ZIP may contain one optional `comments.txt` at its root. The relay accepts it only when
it is valid UTF-8 and at most 8 KiB, omits blank or whitespace-only comments, and exposes the
comments only in the authenticated v2 detail response and the downloadable bundle. V2 lists,
ingest responses, and webhooks never include them; v2 has no webhook path. The root name is
reserved for the optional comments entry, so a stored media artifact using that name is
rejected rather than allowed to collide with it.

The v2 validator also bounds the archive before storing it. The global
`HIGHLITE_RELAY_MAX_UPLOAD_MB` compressed-body limit (64 MiB by default),
`HIGHLITE_RELAY_MAX_UNCOMPRESSED_MB` declared-size aggregate (256 MiB), and
`HIGHLITE_RELAY_MAX_FILES` apply to v2. Inside those aggregates, one `manifest.json`, `web/`
view, `report.json`, `analysis.json`, or `summary.md` member may be up to 64 MiB, matching the
browser compiler's compiled-output bound, and one rendered frame may be up to 32 MiB. The
browser SDK pretty-prints the manifest and views, so the relay does not apply the smaller
8 MiB compact compile-input bound to those members. The stored summary is clamped to 131,072
characters (128 Ki), and `comments.txt` keeps its 8 KiB limit. These per-member caps are relay
constants, not settings. The 24-frame selection and 32 MiB rendered-frame limits are fixed by
the supported browser compiler, not relay settings.

Large or 4K captures can exceed the default aggregates. Raise
`HIGHLITE_RELAY_MAX_UPLOAD_MB` and `HIGHLITE_RELAY_MAX_UNCOMPRESSED_MB` together for that
deployment; the accepted archive size stays bounded by the configured values, and the
per-member caps still bound each read and allocation. An archive above the configured
aggregates, or one whose pretty-printed members expand past a per-member cap, is rejected
rather than stored partially.

### V1 compatibility

| Method | Path                                 | Auth   | Purpose                           |
| ------ | ------------------------------------ | ------ | --------------------------------- |
| POST   | `/v1/sessions`                       | ingest | Upload `application/zip` capture  |
| GET    | `/v1/sessions`                       | read   | List stored sessions              |
| GET    | `/v1/sessions/{id}`                  | read   | Status, summary, comments, links  |
| GET    | `/v1/sessions/{id}/bundle.zip`       | read   | Download the compiled bundle      |
| GET    | `/v1/sessions/{id}/runs`             | read   | Pipeline runs for a session       |
| POST   | `/v1/sessions/{id}/pipelines/{name}` | read   | Start a pipeline run              |
| GET    | `/v1/pipelines`                      | read   | Configured pipelines              |
| GET    | `/v1/runs/{id}`                      | read   | Run status, exit code, and output |
| GET    | `/healthz`                           | none   | Liveness check (shared)           |

`/healthz` is shared by both capture paths. The relay serves no HTML page at `/` and no
other UI route.

```sh
curl -X POST http://127.0.0.1:8787/v1/sessions \
  -H "Authorization: Bearer $HIGHLITE_RELAY_INGEST_TOKEN" \
  -H "Content-Type: application/zip" \
  --data-binary @highlite-session.zip

curl -H "Authorization: Bearer $HIGHLITE_RELAY_READ_TOKEN" \
  http://127.0.0.1:8787/v1/sessions/<session-id>

curl -H "Authorization: Bearer $HIGHLITE_RELAY_READ_TOKEN" \
  -o bundle.zip \
  http://127.0.0.1:8787/v1/sessions/<session-id>/bundle.zip
```

V1 remains the raw-capture path for standalone SDK clients, desktop/native clients, and
manual raw uploads. The portal no longer serves a browser v1 runtime.
A successful POST returns the session metadata immediately, or `200` when the same session
was already compiled. Uploads are compiled synchronously; duplicate concurrent uploads for
one session return `409`.

A v1 capture may include one optional `comments.txt` at the ZIP root. The relay accepts it
only when it is valid UTF-8 and at most 8 KiB, and copies its exact contents into the
compiled bundle and download ZIP. Blank or whitespace-only comments are omitted. The ingest
response, session list, and webhook payloads never contain the comments; only the
authenticated `GET /v1/sessions/{id}` detail response exposes them as `comments`. The name is
reserved case-insensitively when owner comments are present, so a capture media artifact using
that name is rejected rather than allowed to collide with the relay-written file. Historical
captures with such media but no owner comments still compile unchanged, and their detail never
exposes that media as comments. A duplicate upload that is already ready keeps the first
successfully compiled session, bundle, and comments.

V2 reuses the ingest token list for ingest and the read token list for reads; it does not add a
third credential. A value that is valid for both lists still works for legacy v1 reads, but v2
reads reject it. Keep ingest and read roles separate, and never give either browser client the
read token.

## Local access and hosting

The relay serves no HTML UI and has no dashboard route. There is no `--ui` flag,
`HIGHLITE_RELAY_UI` setting, or `GET /` page, and startup prints the listener address and
data directory only; it never prints a token or tokenized URL. Review sessions with the
authenticated read routes, the portal's authenticated Sessions view when its gateway is
configured, or an existing native client. The macOS app keeps its native Sessions viewer. The
Linux shell keeps minimal native status and controls, not a relay-served dashboard. The only
in-repository web Sessions viewer is the portal's read-only v2 view; there is no separate
viewer app or hosted dashboard, and the relay must not grow one.

Browser capture access is limited to ingest. Browsers send an `Origin` header, so set
`HIGHLITE_RELAY_ALLOWED_ORIGINS` to the exact embedding origins. With no origin allowlist,
the relay rejects cross-origin browser requests, including ingest; non-browser clients that
send no `Origin` are unaffected. Set `HIGHLITE_RELAY_ALLOWED_HOSTS` to the exact relay hosts
(including the port), and serve TLS for any non-loopback bind. Keep the read token
server-side: the browser embed receives only the ingest token. V2 list, detail, bundle, and
frame reads require the read token plus the exact `Origin`/`Host` checks; the source label
or UI state is never an authorization boundary. If the configured read token is also listed
for ingest, v2 reads return `401` while v1 reads stay usable.

Any Sessions viewer must be an authenticated read client: keep the read token in a server-side
or OS credential store, never give the embed list, detail, bundle, frame, or read-link access,
and label rows by source if a viewer ever shows v1 and v2 sessions together. The portal
Sessions view meets this by keeping the read token in Worker code, exposing only authenticated
same-origin `no-store` reads, and reading only `/v2`. It is single-workspace by deployment: one
dedicated relay and one Better Auth organization, with no per-session tenant field and no
promise of isolation between workspaces sharing a relay. The
[hosted architecture diagram](../../docs/hosted-architecture.svg) is a contextual future
workflow, not a deployment in this repository or a commitment to a hosted dashboard.

For an operator-run staging deployment, the repository includes a template systemd unit, a
Caddy TLS reverse-proxy sample, and a minimal staging env example under
[`deploy/relay`](../../deploy/relay). [The deployment runbook](../../docs/deployment.md)
covers isolated staging/production names and data, exact Host/Origin setup, the ordered
browser → local compile → explicit Send → member Sessions smoke test, rollback, backup, and
security/observability caveats. These are samples and preparation only; this repository does
not deploy or provision the relay.

## AI provider connections

V2 sessions never use provider connections. The following management and recipe behavior is
v1-only.

Configure provider connections once for future recipes, independently of session
storage. Both the CLI and the loopback HTTP routes read and update the same central config
file; changes are visible without restarting the relay. This slice stores connections
and a default model/provider. Saving a connection does **not** verify credentials;
the Jira recipe uses the selected connection when generating a draft.

Supported kinds are `openai`, `anthropic`, and `openai-compatible` (including local
servers). OpenAI and Anthropic use their standard endpoints. Compatible connections
require a base URL; HTTPS is required except for loopback HTTP endpoints. URLs must
not contain embedded credentials, query strings, or fragments.

### CLI

These commands work without a running relay or relay ingest/read tokens:

```sh
# Prompts for a hidden API key; do not put credentials in command arguments.
pnpm relay providers connect work --kind openai --model <model-id>
pnpm relay providers connect personal --kind anthropic --model <model-id>

# Local OpenAI-compatible server without authentication.
pnpm relay providers connect local --kind openai-compatible \
  --base-url http://localhost:11434/v1 --model <model-id> --no-api-key

pnpm relay providers list
pnpm relay providers default local
pnpm relay providers disconnect personal
```

For automation, use `--api-key-stdin` to read a key from a pipe or secret file.
Connection output contains metadata and `hasApiKey`, never the key itself. Connecting
an existing name updates it; CLI connections prompt for a replacement key unless
`--api-key-stdin` or `--no-api-key` is specified. An omitted key preserves an existing
key only when the kind and endpoint are unchanged. `--no-api-key` explicitly clears
any saved key on a compatible connection. Disconnect to remove a connection entirely.

The first connection becomes the default automatically; use `--default` while
connecting, or `providers default <id>`, to change it. Removing the default leaves
no default rather than silently selecting another provider.

### HTTP

Provider HTTP routes require the read token, like local pipeline execution. Treat
that token as local administrative access. HTTP provider management is disabled for
non-loopback binds, and ingest tokens cannot manage providers. Add or edit a connection,
replace its key, choose the default, or disconnect it. Editing never retrieves a saved key:
a blank key preserves it only for the same provider kind and endpoint. Never put an API key
in a URL; send it in the JSON body over loopback. The native macOS app's **Providers**
screen uses these routes.

| Method | Path                            | Purpose                                                               |
| ------ | ------------------------------- | --------------------------------------------------------------------- |
| GET    | `/v1/providers`                 | Metadata only, plus `enabled` and `defaultProvider`                   |
| POST   | `/v1/providers/{id}`            | Save `{ kind, model, baseUrl?, apiKey?, clearApiKey?, makeDefault? }` |
| POST   | `/v1/providers/{id}/default`    | Select the default connection                                         |
| POST   | `/v1/providers/{id}/disconnect` | Remove the connection and its credential                              |

### Central credential storage

The default folder is:

- Linux: `$XDG_CONFIG_HOME/highlite`, or `~/.config/highlite`.
- macOS: `~/Library/Application Support/Highlite`.
- Windows: `%APPDATA%/Highlite`.

Set `HIGHLITE_CONFIG_DIR` or pass `--config-dir <dir>` to either the serving command
or provider CLI commands to override it. The relay also accepts `HIGHLITE_CONFIG_DIR`
in its env file; provider CLI commands do not load relay env files, so export the
same override or pass the flag to both.

`providers.json` contains configuration and **plaintext credentials**, not encrypted
secrets. Keep it out of source control and protect backups. On Unix, the folder must
be private (`0700`) and files private (`0600`); Highlite creates them with these modes
and refuses existing files/folders with broader permissions. On Windows, restrict
the folder's ACL to the relay account. Writes use atomic replacement and a
cross-process lock so concurrent CLI/HTTP updates do not overwrite each other.
Malformed or unsupported config files are not overwritten. Credentials are not
included in capture bundles, provider HTTP responses, or provider CLI output.

## Jira issue recipe

The built-in `jira-issue` recipe is v1-only. It analyzes v1 compiled sessions with a custom
prompt and the default AI provider and can automatically draft issues for new sessions.
Choose **Review first** to edit and approve the draft, or **Publish automatically** to create
the Jira Cloud issue without review. V2 sessions never start it and are not eligible input.
Configure it through the loopback HTTP routes or the native macOS recipe editor; no shell
pipeline is required. It is disabled by default. Jira credentials live in the private central
config folder, separate from captured sessions and run output. AI image sharing and Jira attachment uploads are separate opt-ins;
attachment source files are resolved from a server-owned allowlist of capture PNGs. Ambiguous
issue-creation and attachment-upload failures are never automatically retried.

See [the Jira recipe guide](../../docs/jira-recipe.md) for setup, HTTP endpoints,
credentials, supported models, data sharing, and recovery behavior.

## Pipelines

Pipelines are trusted local commands attached to a v1 compiled session. They are disabled by
default, are never offered for v2 sessions, and never receive a v2 stored ZIP or its
metadata. Enable them with a loopback bind:

```sh
HIGHLITE_RELAY_ALLOW_PIPELINES=true
HIGHLITE_RELAY_PIPELINE_CONCURRENCY=2
# HIGHLITE_RELAY_PIPELINES_FILE=./pipelines.json
```

The config defaults to `<data-dir>/pipelines.json` and is read at startup; restart the
relay after editing it:

```json
{
  "pipelines": [
    {
      "name": "bug-report",
      "description": "Draft a bug report from this session",
      "command": "./scripts/bug-report.sh",
      "cwd": ".",
      "timeoutSeconds": 120,
      "env": { "TEAM": "web" }
    }
  ]
}
```

- `name` (required): 1–64 letters, digits, `-`, or `_`; must be unique.
- `command` (required): run through `/bin/sh -c`, or `cmd /C` on Windows.
- `cwd`: working directory; defaults to the relay's working directory. Relative paths are
  resolved from there.
- `timeoutSeconds`: defaults to `300`. A timed-out command is killed.
- `env`: additional environment variables for the command.

Commands receive absolute paths and the session identity:

| Variable                 | Value                         |
| ------------------------ | ----------------------------- |
| `HIGHLITE_SESSION_ID`    | Session id                    |
| `HIGHLITE_RUN_ID`        | Run id                        |
| `HIGHLITE_BUNDLE_DIR`    | Compiled bundle directory     |
| `HIGHLITE_BUNDLE_ZIP`    | Zipped bundle in `downloads/` |
| `HIGHLITE_SUMMARY_PATH`  | `summary.md`                  |
| `HIGHLITE_MANIFEST_PATH` | `manifest.json`               |
| `HIGHLITE_BUNDLE_JSON`   | `bundle.json`                 |
| `HIGHLITE_REPORT_JSON`   | `report.json`                 |
| `HIGHLITE_SCRAWL_JSON`   | `scrawl.json`                 |
| `HIGHLITE_ANALYSIS_JSON` | `analysis.json`               |

A run can do anything a local shell command can, including posting the summary to an
agent or an issue tracker. Only loopback binds may enable pipelines. The relay also
removes `HIGHLITE_RELAY_INGEST_TOKEN`, `HIGHLITE_RELAY_READ_TOKEN`, and
`HIGHLITE_RELAY_WEBHOOK_SECRET` from the child environment.

`POST /v1/sessions/{id}/pipelines/{name}` returns `202` with a run record. Poll
`GET /v1/runs/{id}` for `queued`, `running`, `succeeded`, or `failed`, plus the exit code
and stdout/stderr (each truncated to 64 KiB). Runs queue up to the configured
concurrency. Anything holding the read token can start a pipeline, so keep the relay
local.

## Consuming sessions

### V2 browser-compiled sessions

The browser only needs the ingest token. Keep the read token on a trusted backend, such as a
read service or the portal's Sessions gateway:

1. The browser's explicit Send receives `{ sessionId, status: 'ready' }`. Forward the
   `sessionId` to your backend, or let the backend read it from the v2 data namespace.
2. The backend calls `GET /v2/sessions/{id}` with `Authorization: Bearer $READ_TOKEN` and the
   operator's origin/host checks. The response carries the stored metadata, source, and
   comments; it does not recompile anything.
3. The backend calls `GET /v2/sessions/{id}/bundle.zip` with the same read token and receives
   the exact approved ZIP bytes the browser uploaded.

The v2 ZIP is the browser's compiled evidence. Its contents depend on the browser bundle and
may include `manifest.json`, `summary.md`, `report.json`, `analysis.json`, selected frames,
media, and optional `comments.txt`; the relay does not guarantee `bundle.json`, `scrawl.json`,
or `contact-sheet.png`. Treat it as stored evidence, not as compiler attestation.

### V1 compatibility sessions

The browser only needs the ingest token. Keep the read token on a trusted backend:

1. The browser receives `relay-uploaded` with `sessionId`, `statusUrl`, `bundleUrl`, and
   the compiled `summary`. Forward the `sessionId` to your backend, or let the backend
   consume it from the shared data directory.
2. The backend calls `GET /v1/sessions/{id}` with `Authorization: Bearer $READ_TOKEN` to
   confirm the session is `ready` and read its summary.
3. The backend calls `GET /v1/sessions/{id}/bundle.zip` with the same read token and
   unpacks the bundle.

The v1 ZIP contains the same agent bundle the CLI writes:

```text
summary.md          paste-ready actions, narration, environment and limitations
report.json         ordered report-ready actions with evidence links
bundle.json         CompiledBundle: keyframes, crops, timeline, annotations, artifacts
scrawl.json         Scrawl v1 subset
analysis.json       capture analysis and warnings
manifest.json       compiled manifest
contact-sheet.png   selected keyframes in one image
comments.txt        optional verbatim owner comments from the capture root
frames/frame-*.png  cropped frames with annotations burned in
audio.*             narration, when present
```

An agent or worker should generally start with `summary.md` (human/LLM context) and then
load `report.json` (ordered observed actions) or `bundle.json` (all structured facts), plus
the referenced frames and audio as needed.

The relay also has an optional v1 webhook, so a consumer can be notified when a v1 session is
compiled instead of polling. V2 sessions never emit webhooks.

## Webhooks

Webhooks are v1-only.

Configure a consumer endpoint and a signing secret in the env file:

```sh
HIGHLITE_RELAY_WEBHOOK_URL=https://consumer.example.com/hooks/highlite
HIGHLITE_RELAY_WEBHOOK_SECRET=replace-with-at-least-32-random-characters
HIGHLITE_RELAY_WEBHOOK_ATTEMPTS=3
HIGHLITE_RELAY_WEBHOOK_TIMEOUT_SECONDS=5
```

The secret must be at least 16 characters; 32+ random characters are recommended.
Webhook URLs must use HTTPS unless they target loopback.

Events:

- `session.ready` — the compiled bundle is available.
- `session.failed` — extraction or compilation failed; the payload contains the error.

Payload:

```json
{
  "event": "session.ready",
  "deliveryId": "webhook-...",
  "occurredAtMs": 1792687057283,
  "sessionId": "8f7f...",
  "session": {
    "sessionId": "8f7f...",
    "status": "ready",
    "receivedAtMs": 1792687057000,
    "bytes": 903,
    "summary": "...",
    "statusUrl": "/v1/sessions/8f7f...",
    "bundleUrl": "/v1/sessions/8f7f.../bundle.zip"
  }
}
```

Headers:

```text
X-Highlite-Event:      session.ready
X-Highlite-Delivery:   webhook-...
X-Highlite-Timestamp:  1792687057
X-Highlite-Signature:  sha256=<hex>
Content-Type:          application/json
```

The signature is HMAC-SHA256 over:

```text
<timestamp>.<raw request body>
```

Verify it against the raw body before parsing JSON, and reject timestamps outside a short
window. Reuse `X-Highlite-Delivery` to de-duplicate retries, which use the same delivery
id. Redirects are not followed.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

const timestamp = request.headers['x-highlite-timestamp'];
const received = request.headers['x-highlite-signature'];
const expected = `sha256=${createHmac('sha256', process.env.HIGHLITE_WEBHOOK_SECRET!)
  .update(`${timestamp}.${rawBody}`)
  .digest('hex')}`;

if (
  !timestamp ||
  !received ||
  Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
  received.length !== expected.length ||
  !timingSafeEqual(Buffer.from(received), Buffer.from(expected))
) {
  throw new Error('Invalid Highlite webhook signature');
}
```

Failed deliveries are retried for network errors, timeouts, `408`, `429`, and `5xx`
responses, with exponential backoff. Delivery state is stored in
`sessions/<id>.json` under `webhook` (`pending`, `delivered`, or `failed`) and pending
deliveries are resumed when the relay restarts. Webhook delivery is asynchronous, so the
upload response does not wait for the consumer.

## SDK configuration (v1 and native clients)

The SDK relay configuration below targets the v1 `/v1/sessions` compatibility path and is
unchanged for existing SDK and native clients. The portal's v2 embed does not use
`relay.autoUpload`; its review Send posts an approved compiled ZIP to `/v2/sessions` only
after an explicit user action.

```ts
const capture = createHighlite({
  relay: {
    endpoint: 'https://relay.example.com/v1/sessions',
    token: import.meta.env.VITE_HIGHLITE_INGEST_TOKEN,
  },
});
```

`relay.autoUpload` defaults to `true`; set it to `false` to upload manually with
`await capture.upload()`. `stop()` still resolves with the local bundle if the relay is
unreachable, and emits `relay-failed`. Successful uploads emit `relay-uploaded`.

The ingest token is visible to the browser. Treat it as a scoped capability, not a
server secret: serve the relay over HTTPS, put it behind a reverse proxy with its own
rate limits/WAF, rotate the token, and configure `HIGHLITE_RELAY_ALLOWED_ORIGINS` and
`HIGHLITE_RELAY_ALLOWED_HOSTS` for the exact frontend and relay hostnames. Keep the read
token on the server side; the browser does not need it. V1 and v2 ingest share this ingest
role by design, while v2 reads require a read token that is not also an ingest value. Never
put the read token in either browser client.

## Security controls

- Bearer tokens for ingest (v1 and v2) and reads, compared in constant time. Keep the ingest
  list separate from the read list; v2 reads reject a value that appears in both. V2 ingest
  fails closed when no ingest token is configured and never falls back to unauthenticated
  ingest. Legacy v1 keeps its historical shared-token behavior.
- Configuration comes from an explicit env file; keep it out of version control and mode
  `0600` because it contains tokens and the webhook secret.
- The v2 route stores the uploaded ZIP verbatim in `v2/` and never compiles, executes,
  transcodes, or runs recipes or pipelines on it. It reads only the optional `comments.txt`
  entry under the documented UTF-8 and 8 KiB bound.
- V2 list, detail, bundle, and frame routes require the read token and exact `Origin`/`Host`
  checks, in addition to the global allowlists.
- V2 sessions are isolated from v1 recipes, providers, pipelines, webhooks, ASR, and compiler
  settings. A source label in any future merged view is presentation, not authorization.
- Pipelines are disabled by default, require a loopback bind, run without relay secrets in
  their environment, and are bounded by a timeout and concurrency limit.
- Optional `Host` allowlist to reduce DNS-rebinding exposure.
- Optional CORS `Origin` allowlist; disallowed browser origins receive `403`.
- Upload size, uncompressed size, file-count, path-depth, and symlink limits. V2 enforces the
  compressed upload bound, the declared uncompressed-size aggregate, the entry-count limit,
  and the per-member caps before storage; v1 extraction keeps its path-depth and symlink
  controls, and v2 also rejects unsafe paths and symlinks.
- ZIP entries are rejected unless they stay inside the extraction directory.
- Session ids are validated before they are used in filesystem paths; v2 ids are validated
  before any `v2/` lookup.
- Compile concurrency is bounded, and duplicate in-flight sessions are rejected.
- Request bodies must be `application/zip`; redirects are not followed by the SDK.
- Webhooks are HMAC-SHA256 signed, timestamped, delivery-id-stamped, and never follow
  redirects; non-loopback endpoints must use HTTPS.
- Uploaded v1 archives are deleted after extraction unless `HIGHLITE_RELAY_KEEP_UPLOADS=true`.
  A v2 upload is the stored bundle, so it is always retained in `v2/`; that setting applies
  only to the v1 extraction input.

The following transcription behavior is v1-only. V2 never runs ASR, `ffmpeg`, or a native
transcriber; its stored ZIP stays exactly as uploaded.

The v1 relay does not transcribe narration by default. An explicit
`HIGHLITE_RELAY_TRANSCRIBER_COMMAND` (or `HIGHLITE_ASR_COMMAND`) always wins: it runs an ASR
command that prints transcript JSON on stdout, for example the same command accepted by
`highlite-compiler bundle --transcribe command`. A broken explicit command fails the upload,
as before. A blank or whitespace-only value counts as unset, so an empty key never disables
the native backend below.

The macOS app can instead manage native Parakeet through the linked compiler library:

```dotenv
HIGHLITE_RELAY_PARAKEET_BIN="/Applications/Highlite Tools/parakeet-cli"
HIGHLITE_RELAY_PARAKEET_MODEL="/Users/you/Library/Application Support/Highlite/Models/parakeet.gguf"
HIGHLITE_RELAY_FFMPEG="/Applications/Highlite Tools/ffmpeg"
```

Set all three keys together. If the set is incomplete, the relay still starts and keeps the
hand-edited values; each narration capture records a warning naming the missing keys instead
of silently skipping transcription. Env-file values are parsed with `dotenvy`, so quote any
value that contains spaces (the installer must do this). Values are passed directly to the
compiler, not a shell command, so quoted paths with spaces are safe. The relay needs no
`highlite-compiler` sidecar and does not depend on `ffmpeg` being on its `PATH` when
`HIGHLITE_RELAY_FFMPEG` is set. `HIGHLITE_RELAY_LANGUAGE` is used as the language hint.

Native Parakeet is best-effort. If the app-managed binary, model, or decoder is missing, or
transcription fails at runtime, the upload still succeeds: the capture and audio are kept and
`captureWarnings` records a clear warning instead of losing the session. Explicit commands
keep their existing fail-the-upload behavior. The relay appends the audio path as a single
argument for commands and applies `audioOffsetMs` to returned timings on either path. Restart
the relay after changing its env file. Existing sessions are not automatically reprocessed.

For the macOS app, edit `~/Library/Application Support/Highlite/relay.env`;
the app preserves this setting when saving its own settings. The app installer writes the
three native Parakeet keys above after it downloads the engine, model, and ffmpeg. Without
them, the bundle keeps the audio and records a warning that narration was not transcribed.

## Storage layout

```text
highlite-relay-data/
  v2/                         separate v2 namespace; never reuse the v1 trees
    sessions/<id>/
      bundle.zip              exact approved browser-compiled ZIP, stored verbatim
      session.json            stored metadata, source, and frame count
      comments.txt            optional comments copied from the uploaded ZIP
    staging/                  transient staging dirs, recovered at startup
  inbox/                      v1 temporary extraction (removed after each upload)
  sessions/<id>.json          v1 status, summary, links, and webhook delivery state
  bundles/<id>/               v1 compiled bundle directory
  downloads/<id>.zip          v1 zipped compiled bundle
  uploads/<id>.zip            v1 original upload, only with HIGHLITE_RELAY_KEEP_UPLOADS
  runs/<run-id>.json          v1 pipeline run status, exit code, and output
```

A v2 upload is written into `v2/staging`, synced, and published with one directory rename to
`v2/sessions/<id>`, so list, detail, bundle, and frame reads never observe a partial session.
Startup removes stale staging directories and leaves published sessions untouched. V2 data
must stay in its own namespace and must not be linked into `bundles/`, `downloads/`,
`sessions/`, or `runs/`. Point `HIGHLITE_RELAY_DATA_DIR` at durable storage and back it up
according to your retention policy. The relay does not expire sessions automatically.

## Verification

Run the existing `cargo test -p highlite-relay` and `pnpm check` checks; use the existing Rust
test harness and local fake services. Do not add a CI job, service, or dependency for v2.

The v2 route tests in `reviewed_sessions.rs`, together with `reviewed_archive.rs`, cover:

- POST stores the request bytes byte-for-byte and returns exactly
  `{ sessionId, status: 'ready' }`, with `201` for the first upload and `200` for a duplicate,
  and no compile, render, transcription, recipe, or pipeline work;
- list, detail, bundle, and frame reads require a distinct read token **and** the exact
  Origin/Host checks, and reject before data access without them;
- the frame route is 1-based and numeric, serves a verified PNG, and rejects zero, names, and
  out-of-range indices;
- `comments.txt` is exposed only in detail and bundle, never in list or ingest responses,
  with the documented UTF-8, 8 KiB, and blank-input rules;
- a pretty-printed manifest or summary above the old compact-input caps is accepted up to the
  documented per-member caps and the summary is clamped for display, while the global
  aggregate limits still reject an oversized archive;
- v2 sessions never appear as v1 sessions or feed recipes, providers, pipelines, webhooks,
  ASR, or compiler settings;
- v1 upload, compile, comments, replay, pipeline, and webhook behavior is unchanged.

These are route and archive tests. They do not test a served UI, do not constitute an
end-to-end browser-to-relay verification, and this document does not claim one. The portal's
Sessions gateway has its own route tests against a fake relay; those do not prove relay
behavior or a deployed portal, and neither side proves a browser-to-relay-to-viewer flow.
