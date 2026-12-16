# Architecture

This is the short map of how Highlite fits together. It covers the current portal embed, the
server-side processor, the standalone compiler/relay path, the read gateways, and the optional
automations boundary. Each section names the code that owns the decision so the guide stays
checkable.

The repository has four runtimes:

| Runtime                      | Owns                                                             | Does not own                                           |
| ---------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------ |
| Browser SDK and portal embed | capture, permissions, annotations, manifest, raw ZIP             | compilation, transcription, durable storage            |
| Portal Worker                | authenticated UI, public embed config, same-origin read gateways | capture intake, compiled artifacts, relay storage      |
| Convex deployment            | tenancy, site config, temporary raw queue, run/outcome metadata  | compiled output, full bundles, raw processor artifacts |
| Rust services                | canonical compiler and optional processor/relay                  | browser capture, tenant identity                       |

## System map

```mermaid
flowchart LR
  Host[Customer page] -->|/embed/v2.js| Embed[Portal embed<br/>raw capture]
  Embed -->|Stop & upload<br/>site capability| Convex[(Convex<br/>temporary raw queue)]
  Convex -->|claim, source, outcome<br/>processor token + lease| Proc[Capture processor<br/>canonical Rust compiler]
  Proc -->|frames + processor.json<br/>private storage| Art[(Processor artifact dir)]
  Portal[Portal Worker] -->|live membership<br/>processed-row check| Convex
  Portal -->|artifact token| Art
  Portal -->|relay read token<br/>legacy path only| Relay[(Dedicated v2 relay)]
  SDK[Standalone SDK / CLI] -->|raw ZIP| Compiler[highlite-compiler]
  Compiler -->|compiled ZIP| Relay
```

The portal embed never sends to the relay, and the relay never receives portal raw uploads.
The Worker admits same-origin GETs through `apps/portal/src/features/read-gateway/server`.
Each feature parses its own paths and selects its own live Convex check. Relay reads require
membership; processed recordings also require a live processed row for that session. Only the
relay can report `not_configured`, after checking membership.

Both readers use `apps/portal/shared/private-read` for endpoint validation, bounded JSON reads,
and streamed binary responses. Each reader supplies its own server-only credential, URL, and
response contract. The Worker and Convex automations use the same recording artifact reader.

## Lifecycles

### Current portal embed and processing

```mermaid
sequenceDiagram
  actor User
  participant B as Browser embed
  participant C as Convex
  participant P as Capture processor
  participant S as Sessions reader

  User->>B: explicit start gesture
  B-->>User: disclosure: Stop & upload ends capture and submits source
  User->>B: Stop & upload
  B->>C: POST /api/capture-upload (zip, Origin, s1 capability, UUID)
  C->>C: resolve site by key + Origin, verify HMAC, reserve slot
  C->>C: store private blob, finalize queued (7-day expiry)
  C-->>B: sessionId + status queued
  P->>C: POST /claim (processor token)
  C-->>P: job + 1-hour lease
  P->>C: GET /source?id=... (lease)
  C-->>P: raw ZIP bytes
  P->>P: extract, transcribe locally, compile, publish frames
  P->>C: POST /outcome processed|failed|retry (lease)
  C->>C: delete raw source on terminal outcome
  C-->>P: 204
  S->>C: canReadProcessed(sessionId) on every read
  S->>P: GET /recordings/{id} or /frames/{n} (artifact token)
  P-->>S: selected frames + narration
```

Relevant code: `apps/portal/src/embed-v2.ts`, `apps/portal/src/lib/embed-upload.ts`,
`apps/portal/convex/captureUploadHttp.ts`, `apps/portal/convex/captureUploads.ts`,
`apps/portal/convex/captures/capturePolicy.ts`, `apps/capture-processor/src/orchestrator.rs`,
`apps/capture-processor/src/artifacts.rs`.

The durable upload state machine is:

```text
reserved --finalize--> queued --terminal outcome--> processed | failed
   |                      |                              |
   +--2 min expiry---------+--7-day expiry----------------+--row expires
```

A resolved upload is idempotent on the browser UUID. A duplicate returns the existing session; a
too-large body is rejected before storage; the per-organization live-slot cap is checked inside
the reservation transaction. A failure after **Stop & upload** is visible and manually retryable
with the same UUID; there is no automatic retry.

### Standalone compiler and legacy relay

```mermaid
flowchart LR
  SDK[SDK / CLI / desktop] -->|raw capture| C[highlite-compiler]
  C -->|compiled bundle| O[Local output or reviewed ZIP]
  O -->|v2 ingest token| R[(Dedicated v2 relay)]
  R -->|v2 read token| G[Portal legacy Sessions gateway]
  G -->|no-store, authenticated| U[Current workspace member]
```

`crates/highlite-compiler` is the only keyframe selector, annotator, reporter, and summarizer.
The browser compiler adapter in `apps/portal/src/lib/embed-compiler.ts` is for standalone
verification and fixture tooling; the current portal `/embed/v2.js` path does not load it. The
relay stores uploaded bytes verbatim and does not attest how they were produced. Its storage,
retention, and backups belong to the operator.

### Optional automation dispatch

Only a terminal `processed` outcome can enqueue a session automation. The run is bound to the
capture's workspace, activation, and disclosure marker, expires with the capture, and has a
five-minute execution deadline. The executor is a fresh Dynamic Worker with no outbound network;
its only binding is the per-run broker in `apps/portal/automation-executor`. Any plan with a
judge requires marker version 4 because judges may pull bounded sanitized session context and
selected screenshots on demand through the Convex broker; deterministic plans with writes require
marker version 3, and deterministic read-only plans require version 2. See
[Session automations](../apps/portal/README.md#automations) and
[isolated executor setup](../apps/portal/README.md#isolated-executor-setup).

## Decisions

### ADR-001: the Rust compiler is canonical

**Status:** accepted.

`crates/highlite-compiler` owns evidence selection, crop/annotation rendering, report and summary
generation, and transcription orchestration. The WASM crate is a buffer-bounded ABI over it.
TypeScript may validate inputs, move bytes, and surface errors, but it must not reimplement
selection, cropping, annotation, report, or summary rules. The browser compiler is not a second
compiler.

### ADR-002: portal upload is raw source, not a compiled bundle

**Status:** accepted.

The portal embed records raw source and sends it once on deliberate **Stop & upload** to the
Convex `/api/capture-upload` route. It does not compile, save a local ZIP, or send to a relay.
Stopping for any other reason, denying permission, cancelling, or unloading uploads nothing. A
failure is visible and manual; there is no background or automatic fallback. This keeps the
portal small and leaves evidence processing in the canonical Rust path.

### ADR-003: upload authority is a site-scoped HMAC capability

**Status:** accepted.

One server-only `HIGHLITE_CAPTURE_SIGNING_SECRET` mints and verifies each site's
`s1_<publicKey>_<mac>` capability over the public key, exact registered origin, and Better Auth
organization. The portal derives the ready-to-paste snippet automatically; there is no per-site
token to create or paste. A removed site or organization revokes its capability immediately.
Rotating the signing key revokes every issued capability but does not delete queued sources.
The public key alone is never an upload credential.

### ADR-004: intake and processing are separate boundaries

**Status:** accepted.

Convex owns the queue, lease, retry deadline, and terminal outcome state. The processor runs
outside Convex, treats every ZIP as untrusted browser output, uses a separate processor token,
and publishes only selected frames plus `processor.json` and bounded sanitized `context.json` to
a private directory. Artifact reads
use a third credential and a pinned organization. The raw ZIP is removed after a terminal
outcome; compiled output and full bundles never enter Convex or the portal Worker. This gives
the processor a narrow, recoverable contract without making Convex an artifact store.

### ADR-005: Better Auth Organizations is the only tenancy source

**Status:** accepted.

Organizations, members, roles, and invitations live in the official Better Auth Convex
component. Convex does not mirror them. Every private tenant read/write validates the live
session and current member row through `apps/portal/convex/lib/tenant.ts`. `expectedOrgId` is
only an equality assertion; it never selects or widens a tenant. Authorization is never taken
from a JWT claim, client value, cached role, or earlier request.

### ADR-006: the legacy Sessions gateway stays read-only and separate

**Status:** accepted.

The legacy Sessions view proxies four same-origin GET routes to one dedicated v2 relay. Every
read revalidates membership and the pinned organization, streams with `Cache-Control: no-store`,
and stores nothing in Convex, R2, KV, D1, or the cache API. The relay read token stays
server-side. The gateway accepts no uploads, comments, or v1 reads, and the portal embed never
feeds it.

### ADR-007: automations execute reviewed plans in isolation

**Status:** accepted.

Admins author a bounded, versioned plan; the server compiles it, and an isolated executor runs
it with no outbound network and only a per-run broker. Catalog read tools are pinned read-only,
catalog writes are create-only and capped at one per connection per run, and workspace MCP tools
follow the connection's Read-only, legacy non-destructive write, or Full access preset. Every
write is reviewed, explicitly approved, claimed once, counted against shared per-run budgets, and
never retried after uncertainty. Bounded captions and narration may leave the private artifact
reader for a configured provider automatically; a judge may also pull bounded sanitized recorded
interaction/page context, narration, annotations, frame metadata, and selected screenshots
through fixed broker-side read-only tools. Audio/video, full bundles, host labels, and raw ZIPs
never leave it, and plans with judges require the version 4 pre-recording disclosure.

## Retention and recovery

| Data or state               | Bound                                                              | Recovery behavior                                                                              |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Browser capture             | memory only before **Stop & upload**                               | reload or navigation can discard an unexported session                                         |
| Upload reservation          | 2 minutes                                                          | expired reservation releases its slot; a late blob is deleted or reaped                        |
| Raw source in Convex        | 7 days per row; 20 live slots per organization; 50 MiB per request | expiry is checked on read; hourly cron removes expired rows and files in bounded batches       |
| Terminal upload row         | status and existing labels remain until the original 7-day expiry  | a repeated terminal outcome is a duplicate; raw source is already gone                         |
| Processor claim             | 1-hour lease                                                       | an expired lease is reclaimable; a newer claim makes the old worker stale                      |
| Transient processor failure | 5 explicit retries; 15 seconds doubling to 1 hour                  | deadline is persisted on the row; restart does not reset it; ceiling becomes terminal `failed` |
| Processor artifacts         | same 7-day deadline as the source                                  | expired directories are not served and are reaped hourly                                       |
| Automation run              | capture expiry; 5-minute run deadline                              | run status and temporary authorization state expire with the capture                           |
| Relay data                  | operator-defined; no automatic expiry                              | back up the whole data tree and env file separately; run a restore drill                       |
| Integration credentials     | until removed                                                      | AES-256-GCM ciphertext; only server actions decrypt                                            |

Recovery rules:

- **Upload retry.** A failed **Stop & upload** stays visible. Reusing the same UUID is
  idempotent; a new UUID is a new source. No automatic retry or fallback path exists.
- **Processor crash or lost response.** The row stays queued. After the lease expires the next
  claim recovers it. If a complete artifact directory was already published, the processor
  re-acknowledges `processed` without downloading or compiling again.
- **Processor volume.** Acknowledged raw sources have already been deleted from Convex, so the
  private artifact volume is the only copy of those frames until their expiry. Preserve it
  across restarts and back it up if artifacts must survive host loss.
- **Site or key change.** Removing a site or organization invalidates its capability
  immediately. Rotating the signing key invalidates every capability; queued sources remain
  readable by the processor under its separate pin.
- **Convex rollback.** Schema changes in the current queue are additive. Do not roll back by
  deleting queue rows, storage, or fields; roll forward with a compatible fix. Export before a
  risky deploy.
- **Worker rollback.** `wrangler rollback` restores code, not secrets, Convex data, or the
  processor. Re-check that the previous version's server-side configuration is still present.

## Safe rollout order

For a change that touches intake, processing, or the read contracts:

1. **Verify and back up.** Run `pnpm check`. Note the current Worker version, Convex deploy, and
   processor binary. Back up the processor env and private artifact directory off-repo.
2. **Convex first.** Deploy additive schema fields and routes before either client uses them.
   Wait for reported index backfills. The old processor can keep using `/work`; the new
   processor uses `/claim`.
3. **Processor second.** Install the tested binary and switch one processor instance to the
   lease protocol. Never run an old and a new processor against the same organization at the
   same time; the old one does not send a lease and can be rejected as stale after a new claim.
4. **Worker third.** If the UI or read gateway changed, build the Worker with the same Convex
   URL pair and deploy it. Update the page CSP only with exact origins: the portal origin and
   the exact Convex `.site` origin; no wildcard, relay origin, or compiler worker directive for
   the raw-upload flow.
5. **Configuration last.** Set `HIGHLITE_CAPTURE_SIGNING_SECRET` and the independent processor
   and artifact credentials before issuing snippets. Existing sites derive their capability
   automatically; no per-site migration is needed. Rotate a key only deliberately.
6. **Verify.** Use a short synthetic capture: queued intake, one processor outcome, authorized
   detail/frame reads, a non-member denial, and no-store responses. Record the versions and the
   smoke result in the [production record](../deploy/production/README.md).

A Worker-only UI change skips steps 2 and 3: run `pnpm check`, the production dry run, deploy the
Worker, and verify the rendered route. A processor-only change still deploys Convex-compatible
code first if the wire contract changed. Roll back in reverse order: Worker, processor, then
Convex code; do not roll back by deleting data or secrets.

## Code map

| Concern                                 | Canonical owner                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Capture lifecycle and bundle assembly   | `packages/sdk/src`, `packages/core/src`                                                           |
| Portal browser entry                    | `apps/portal/src/embed-v2.ts`, `apps/portal/src/lib/embed-runtime.ts`                             |
| Raw upload client                       | `apps/portal/src/lib/embed-upload.ts`                                                             |
| Upload HTTP edge                        | `apps/portal/convex/captureUploadHttp.ts`                                                         |
| Upload policy and queue state           | `apps/portal/convex/captures/capturePolicy.ts`, `apps/portal/convex/captureUploads.ts`            |
| Site capability                         | `apps/portal/convex/captures/captureCapability.ts`                                                |
| Canonical compiler                      | `crates/highlite-compiler`                                                                        |
| Server processor                        | `apps/capture-processor`                                                                          |
| Legacy relay                            | `crates/highlite-relay`                                                                           |
| Tenant helper                           | `apps/portal/convex/lib/tenant.ts`                                                                |
| Same-origin reads and private transport | `apps/portal/src/features/read-gateway`, `apps/portal/shared/private-read`                        |
| Legacy Sessions gateway                 | `apps/portal/src/features/sessions/server`                                                        |
| Processed recording reader              | `apps/portal/src/features/recordings/server`, `apps/portal/convex/captures/recordingArtifacts.ts` |
| Automations and plans                   | `apps/portal/convex/automations`                                                                  |
| Isolated executor                       | `apps/portal/automation-executor`                                                                 |

Related guides: [portal](../apps/portal/README.md),
[browser evidence compiler](browser-evidence-compiler.md),
[capture processor](../apps/capture-processor/README.md),
[relay](../crates/highlite-relay/README.md),
[deployment runbook](deployment.md), and the
[production record](../deploy/production/README.md).
