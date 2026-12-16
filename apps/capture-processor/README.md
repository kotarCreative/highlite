# Capture processor

`apps/capture-processor` is the optional, private, workspace-pinned processor for portal
recordings. It polls the Convex raw-source queue, treats every uploaded ZIP as untrusted,
compiles it with the canonical [`highlite-compiler`](../../crates/highlite-compiler), and
publishes only selected frame PNGs, bounded sanitized session-context JSON, and their
captions/narration to a persistent private directory. A separate read surface serves those
artifacts to the portal Worker and the server-side judge context broker.

It is not the portal, not the legacy relay, and not a browser path. The queue processor does not
receive raw uploads from browsers, does not expose Convex storage, and does not publish raw
source, full bundles, audio, video, or public links. The crate also builds a separate isolated
[ephemeral render binary](#ephemeral-compile-endpoint-separate-binary) that accepts one anonymous
raw ZIP per request and stores nothing. The first queue deployment covers one Convex deployment
and one Better Auth organization.

## What it does

1. Atomically claims one eligible job with `POST /api/capture-upload/claim` and the processor
   bearer token. The response carries a per-job lease token, expiry, and persisted attempt
   number.
2. Downloads that one bounded source ZIP at a time from
   `GET /api/capture-upload/source?id=<sessionId>` with the same lease token.
3. Extracts it under hard limits with no symlinks, traversal, duplicates, or encrypted entries.
4. Transcribes recorded narration locally with Parakeet when the source has microphone audio but no
   transcript. Empty ASR output remains empty; the processor never invents narration.
5. Compiles with the canonical compiler and atomically publishes only `frames/`,
   `processor.json`, and bounded sanitized `context.json`.
6. Acknowledges the terminal `processed` or `failed` outcome with the lease token only after
   publication (or a definitive input rejection). A transient failure is reported as `retry`
   with a bounded class, and Convex persists the next-attempt deadline.

A source without narration still compiles. `processor.json` then reports
`transcriptAvailable: false` and every frame has an empty `transcript`.

### Job lifecycle, leases, and retries

Convex owns the durable lifecycle. Every claim runs in one serializable mutation, so two
processors cannot claim the same row. The returned lease token is required on the source read
and on the outcome while that lease is live. An expired token is stale even before another
claim replaces it. After a retry releases the lease, the last token remains as a stale marker:
a tokenless or expired-token source/outcome is rejected during backoff. Only a row that has
never been claimed may still use the legacy tokenless protocol.

- **Recovery.** A processor crash, lost outcome response, or restarted process leaves the row
  queued with its source. After the lease expires the next claim recovers it. If a complete
  artifact directory was already published, the processor re-acknowledges `processed` without
  downloading or compiling again.
- **Persisted backoff.** An explicit transient report stores a retry count, a bounded failure
  class, and `processorNextAttemptAt`. The first wait is 15 seconds and doubles per explicit
  failure up to one hour. The deadline lives on the Convex row, so restarting the processor
  does not reset it. Lost acknowledgements and expired-lease reclaims do not consume this
  budget.
- **Finite retries.** After five explicit transient failures the row becomes terminal
  `failed`, removes the raw source, and stops retrying. This bound applies only to real
  job-specific failure reports; it is not spent by a crash or a lost response.
- **Terminal classification.** Invalid archives/manifests, unavailable manifest audio, and
  malformed or oversized ASR output are terminal `failed`. Source extraction I/O, ASR spawn,
  timeout or non-zero exit, and artifact publication failures are transient `retry` classes.
  The provider's stderr, transcript text, paths, and raw error strings are never sent to Convex.
- **Idempotency.** A repeated terminal report for the same row is accepted as a duplicate and
  does not delete or rewrite the source a second time. Only the first `processed` transition
  dispatches session automation, as before.
- **Malformed rows.** A queued row with an invalid capture ID or unsafe expiry is skipped by
  both atomic claim and the legacy work list, so one bad row cannot stall the others.
- **Artifact safety.** A stale, expired-token, or gone server answer never deletes a locally
  valid publication. Only local expiry reaping removes it; a recovered claim can still
  re-acknowledge a complete published result.
- **Expiry and quota.** Expiry, the 20-live-slot cap, private storage, and cleanup are
  unchanged. An expired row is never claimable; the raw source is removed only on a terminal
  outcome or expiry cleanup.

The older read-only `GET /api/capture-upload/work` route remains available for an older
processor during a rollout. It does not claim or lease a row, and it hides rows inside a
persisted retry deadline or a live claim.

### Rollout and compatibility

1. Deploy the Convex change first. It only adds optional row fields and the `/claim` route;
   existing `/work`, `/source`, and `/outcome` callers keep working against unclaimed rows.
2. Upgrade the processor next. It switches to `/claim` and sends the lease header. Do not run an
   old and a new processor against the same organization at the same time: the old one does not
   understand leases, and its outcome can be rejected as stale after a new claim.
3. Verify one synthetic recording end to end. A row claimed by an old processor has no lease, so
   its legacy outcome is still accepted until the new processor claims it. Once claimed, only
   the matching lease can complete or read it.
4. There is no browser change. The embed still uploads one raw ZIP to the same Convex route and
   receives the same queued response. No new environment variable is required.

Rows written before this change have no lifecycle fields and are treated as immediately
eligible with attempt count zero. An upgrade does not need a data migration, and a rollback to
the old processor can still use `/work` and legacy outcomes for rows that are not currently
claimed.

The claim, outcome, lease, retry, artifact, and upload wire values are covered by the versioned
shared fixtures in [`fixtures/contracts/v1/`](../../fixtures/contracts/v1/). Those fixtures are
additive within `v1`: both sides must keep accepting the documented field set while a mixed
processor and portal rollout is possible. A changed status, header, class, frame bound, or
response shape needs a new fixture version and a two-sided rollout.

## Artifact read contract

The read surface is served by the processor, normally behind an operator's TLS reverse proxy.

| Route                                 | Response                                                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /recordings/{id}`                | `{"frames":[{"index":1,"timestampMs":12000,"caption":"marked","transcript":"Look here"}],"transcriptAvailable":true}`                       |
| `GET /recordings/{id}/context`        | bounded sanitized session context (`page`, `durationMs`, `environment`/`context`, `notes`, `actions`, `narration`, `annotations`, `frames`) |
| `GET /recordings/{id}/frames/{index}` | `image/png` bytes for that exact index                                                                                                      |

`{id}` must match `^cap_[A-Za-z0-9_-]{20,64}$`. Frame indexes are **one-based** and match the
compiler's frame numbering and the existing relay convention. Unknown or expired recordings
return an opaque `404`. Every response is `Cache-Control: no-store`, `Pragma: no-cache`, and
`X-Content-Type-Options: nosniff`.

Authentication is independent of the Convex processor token:

- `Authorization: Bearer <HIGHLITE_CAPTURE_ARTIFACT_TOKEN>` is required.
- Any request carrying an `Origin` header is rejected.
- No CORS headers are emitted.
- The token is compared in constant time.
- The service is single-tenant. The portal Worker must pin the organization and keep the
  artifact token server-side; it must never appear in a snippet, browser bundle, or `VITE_`
  value.

Artifacts expire at the source's original seven-day deadline (`expiresAt` from the queue).
Expired directories are not served and are reaped by the same hourly reaper that removes stale
temporary directories. Convex removes the raw ZIP when the processor reports a terminal
outcome; the processor removes raw/bundle/audio/video files before publishing.

## Ephemeral compile endpoint (separate binary)

The crate also builds `highlite-capture-render`, an isolated service for one-shot native
compilation. It shares the queue processor's extraction, ASR, and canonical compiler pipeline,
but it has no Convex queue, no artifact directory, and no credentials. Every request is
extracted, transcribed, compiled, rendered, and answered from a request-scoped temporary
directory that is removed before the response is written.

| Route              | Request                                              | Response                                                                                |
| ------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /compile`    | one raw capture ZIP, `Content-Type: application/zip` | `{"frames":[{"image":"data:image/png;base64,...","caption":"..."}],"transcript":"..."}` |
| `OPTIONS /compile` | browser preflight for the configured portal origin   | `204` with CORS headers for that exact origin                                           |

- `image` is a base64 PNG data URL of the compiler's rendered selected frame, including captured
  annotations. Frames keep the canonical compiler order and cap (24). `caption` is the canonical
  compiler caption. `transcript` joins the compiled transcript segments with single spaces and is
  empty when the source has no narration.
- Output is bounded to the signed-out landing page's trial compiler contract
  (`apps/portal/src/features/landing/trial-compiler.ts`): at most 24 frames, 3 MiB of characters
  per image data URL, 18 MiB across all frame data, 500 caption characters, 40,000 transcript
  characters, and 24 MiB of serialized response. Oversized output fails with
  `response_too_large` instead of returning partial data.
- The request body is bounded to 50 MiB by default (configurable down to 1 KiB, never above the
  archive limit). The archive is treated as anonymous, untrusted browser output and goes through
  the same traversal, entry-type, decompressed-size, file-count, and manifest-media checks as the
  queue path.
- The endpoint is anonymous: no bearer token, session, Convex access, or relay access. It binds
  loopback by default; a non-loopback bind requires
  `HIGHLITE_EPHEMERAL_ALLOW_NON_LOOPBACK=1`. Put TLS and rate limiting at the proxy when exposing
  it beyond a single trusted caller.
- `HIGHLITE_EPHEMERAL_PORTAL_ORIGIN` is the one exact browser origin allowed to call it (for
  example `https://highlite.example`). When set, `OPTIONS /compile` and `POST /compile` require
  that exact `Origin`; the preflight returns `204` with `Access-Control-Allow-Origin` set to it,
  `Access-Control-Allow-Methods: POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type,
  Accept`, and `Access-Control-Max-Age: 600`, and the POST response also echoes the origin. No
  credentials are allowed. A different origin, or any `Origin` when this value is unset, returns
  `403` before the body is processed. POSTs with no `Origin` remain available for trusted
  server-to-server callers.
- Every response, including errors, is `Cache-Control: no-store`, `Pragma: no-cache`, and
  `X-Content-Type-Options: nosniff`. Nothing is written to the artifact directory or any other
  durable location.
- Status codes: `200` success, `204` allowed preflight, `400` invalid archive/manifest, `403`
  disallowed `Origin`, `405` preflight requested a method other than POST, `413` body over the
  configured limit, `415` missing or non-ZIP content type, `500` internal render/transcription
  failure or an output bound, `503` no render permit, and `504` the configured wall-clock timeout
  elapsed.
- Rendering is limited by `HIGHLITE_EPHEMERAL_MAX_CONCURRENCY` (default 2). A permit is owned by
  the blocking compile task, so a timed-out request keeps its slot until its temporary files are
  gone. The HTTP timeout does not kill the local child process; for this binary the effective ASR
  timeout is the smaller of `HIGHLITE_EPHEMERAL_TIMEOUT_SECONDS` and
  `HIGHLITE_CAPTURE_ASR_TIMEOUT_SECONDS`, so ASR cannot outlive the request bound.
- The binary requires the same local `highlite-compiler` and Parakeet model as the processor. It
  does not need the Convex site, processor token, artifact token, or artifact directory.

Build and run it separately from the queue processor:

```sh
cargo build --release -p capture-processor --bin highlite-capture-render

HIGHLITE_COMPILER_BIN="$PWD/target/release/highlite-compiler" \
HIGHLITE_PARAKEET_BIN=/opt/parakeet/parakeet-cli \
HIGHLITE_PARAKEET_MODEL=/opt/parakeet/model.gguf \
HIGHLITE_EPHEMERAL_BIND=127.0.0.1:8790 \
HIGHLITE_EPHEMERAL_PORTAL_ORIGIN=https://portal.example \
./target/release/highlite-capture-render
```

`HIGHLITE_EPHEMERAL_WORK_DIR` optionally selects an absolute temporary root; it defaults to the
operating system temporary directory. Each request creates and drops a `highlite-render-*`
directory there. A crashed process can leave a temporary directory behind for the operating
system's normal temp cleanup; no request content is retained by the service. See
[`capture-render.env.example`](./capture-render.env.example) for placeholder configuration.

## Configuration

All values are server-side environment variables. There are no browser values and no `VITE_`
names.

| Variable                                          | Required | Meaning                                                                    |
| ------------------------------------------------- | -------- | -------------------------------------------------------------------------- |
| `HIGHLITE_CAPTURE_PROCESSOR_TOKEN`                | yes      | Convex queue/source/outcome bearer; 32-512 URL-safe characters             |
| `HIGHLITE_CAPTURE_CONVEX_SITE`                    | yes      | Exact Convex `.site` origin, HTTPS (loopback HTTP allowed for local tests) |
| `HIGHLITE_CAPTURE_ARTIFACT_TOKEN`                 | yes      | Independent artifact-read bearer; must differ from the processor token     |
| `HIGHLITE_CAPTURE_ARTIFACT_DIR`                   | yes      | Absolute private persistent directory; `chmod 700`                         |
| `HIGHLITE_CAPTURE_ARTIFACT_BIND`                  | no       | `IP:port`, default `127.0.0.1:8789`                                        |
| `HIGHLITE_CAPTURE_ARTIFACT_ALLOW_NON_LOOPBACK`    | no       | Set to `1` to bind a non-loopback address                                  |
| `HIGHLITE_CAPTURE_POLL_INTERVAL_SECONDS`          | no       | Default `15`, 1-3600                                                       |
| `HIGHLITE_CAPTURE_ARTIFACT_REAP_INTERVAL_SECONDS` | no       | Default `3600`, 60-86400                                                   |
| `HIGHLITE_CAPTURE_LANGUAGE`                       | no       | Optional ASR language hint                                                 |
| `HIGHLITE_COMPILER_BIN`                           | no       | Canonical compiler path or name; defaults to `highlite-compiler` on PATH   |
| `HIGHLITE_CAPTURE_ASR_TIMEOUT_SECONDS`            | no       | Default `600`, 1-86400                                                     |
| `HIGHLITE_PARAKEET_BIN`                           | no       | Local parakeet.cpp binary; otherwise discovered on PATH                    |
| `HIGHLITE_PARAKEET_MODEL`                         | yes      | Local Parakeet GGUF model                                                  |
| `HIGHLITE_FFMPEG`                                 | no       | Optional ffmpeg path used by the compiler adapters                         |

The ephemeral render binary uses the shared compiler/ASR variables above plus:

| Variable                                | Required | Meaning                                                                 |
| --------------------------------------- | -------- | ----------------------------------------------------------------------- |
| `HIGHLITE_EPHEMERAL_BIND`               | no       | `IP:port`, default `127.0.0.1:8790`                                     |
| `HIGHLITE_EPHEMERAL_ALLOW_NON_LOOPBACK` | no       | Set to `1` to bind a non-loopback address                               |
| `HIGHLITE_EPHEMERAL_MAX_CONCURRENCY`    | no       | Default `2`, 1-32                                                       |
| `HIGHLITE_EPHEMERAL_TIMEOUT_SECONDS`    | no       | Default `600`, 1-3600                                                   |
| `HIGHLITE_EPHEMERAL_MAX_REQUEST_BYTES`  | no       | Default 50 MiB, 1 KiB up to the archive's compressed-source bound       |
| `HIGHLITE_EPHEMERAL_PORTAL_ORIGIN`      | no       | One exact browser origin allowed by CORS; unset rejects browser origins |
| `HIGHLITE_EPHEMERAL_WORK_DIR`           | no       | Absolute existing temp root; defaults to the OS temporary directory     |

Startup fails closed for a missing/weak/reused token, a non-absolute or group/world-accessible
artifact directory, a bare-site URL with a path/query/credentials, a non-loopback plain-HTTP
Convex origin, or a non-loopback artifact bind without the explicit opt-in. The render binary
fails closed for a relative or missing work directory, a non-loopback bind without its own
explicit opt-in, or a malformed/credentialed/pathed portal origin.

Install `parakeet-cli` and `ffmpeg` on the processor host and configure the local Parakeet model
and compiler binary before startup. Remove any legacy transcription mode override from the
service environment when upgrading. Already processed recordings cannot be backfilled from
deleted audio.

There is no generic ASR command backend or remote transcription endpoint. The processor runs
Parakeet through the canonical compiler CLI, with a strict timeout and a
sanitized environment.

## Build and run

From the repository root:

```sh
cargo build --release -p capture-processor
```

Build the compiler binary for local transcription:

```sh
cargo build --release -p highlite-compiler
```

Example local run:

```sh
install -d -m 700 /tmp/highlite-capture-processor

HIGHLITE_CAPTURE_PROCESSOR_TOKEN="$LOCAL_CONVEX_PROCESSOR_TOKEN" \
HIGHLITE_CAPTURE_ARTIFACT_TOKEN="$LOCAL_ARTIFACT_READ_TOKEN" \
HIGHLITE_CAPTURE_CONVEX_SITE="http://127.0.0.1:3211" \
HIGHLITE_CAPTURE_ARTIFACT_DIR="/tmp/highlite-capture-processor" \
HIGHLITE_CAPTURE_ARTIFACT_BIND="127.0.0.1:8789" \
HIGHLITE_COMPILER_BIN="$PWD/target/release/highlite-compiler" \
HIGHLITE_PARAKEET_BIN=/opt/parakeet/parakeet-cli \
HIGHLITE_PARAKEET_MODEL=/opt/parakeet/model.gguf \
HIGHLITE_FFMPEG=/usr/bin/ffmpeg \
./target/release/highlite-capture-processor
```

Generate each local token independently with `openssl rand -hex 32`. Use the same
processor token in local Convex and the same artifact read token in the local Worker.

For a real deployment, run one instance as an unprivileged account with its own private,
capacity-limited directory. Put the read route behind TLS and point the portal Worker at it:

- `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` — processor HTTPS origin (loopback HTTP only for local work)
- `HIGHLITE_CAPTURE_ARTIFACT_TOKEN` — the same read token
- `HIGHLITE_CAPTURE_ARTIFACT_ORG_ID` — the same Better Auth organization ID as the processor pin

Do not share a data directory, token, Convex deployment, or organization pin between
environments. Do not point the processor at the legacy relay.

## Safety properties

- **Untrusted archive.** The source must be a real ZIP starting at offset 0. It is bounded to
  50 MiB compressed, 256 MiB decompressed, 2,048 files, 4,096 entries, and 64 MiB per file.
  Absolute paths, `..`, backslashes, control characters, duplicate names, symlinks, devices,
  encryption, and unsupported compression methods are rejected.
- **No arbitrary executable.** Uploaded content is never executed. The only child process is
  the configured canonical compiler `transcribe` adapter, with fixed arguments, a cleared
  environment, and a wall-clock timeout. It runs in its own process group so ffmpeg/ASR
  descendants are killed on timeout, and stderr is drained without being logged or retained.
- **No path escape.** Manifest frame/media paths are canonicalized and must stay inside the
  extracted capture before the compiler reads them. Extracted trees and published trees are
  checked for symlinks and non-regular entries.
- **Atomic publication.** Output is assembled in a hidden temporary directory under the
  artifact root, reduced to `frames/` plus `processor.json` and `context.json`,
  permission-hardened, fsynced, and renamed into place. A published directory is never modified
  in place. Re-processing the same session ID reuses a complete unexpired directory and only
  repeats the acknowledgement.
- **Single sequential instance.** Startup takes an exclusive lock on
  `<artifact-dir>/.processor.lock`; a second instance on the same directory fails. One job is
  downloaded, compiled, published, and acknowledged at a time.
- **Bounded read surface.** Only the three routes above exist. There is no directory listing,
  health route, raw export, bundle download, or public URL. The read handler maps a numeric
  index to a validated stored path instead of joining user input into the filesystem.
- **No sensitive logs.** The processor logs only the opaque session ID and a generic failure
  class. Tokens, URLs, titles, transcript text, selectors, and stderr are not logged.

## Tests

The crate has unit and integration-style tests for:

- secret/ID validation and secure URL/bind/directory configuration;
- ZIP traversal, absolute paths, backslashes, symlinks, duplicate names, schema mismatch,
  manifest media escapes, and compressed/decompressed caps;
- artifact DTO shape, one-based frame lookup, expiry, removal, and reaping;
- bearer/Origin enforcement, no-store headers, no CORS, and opaque 404s;
- bounded child-process success, timeout/group kill, non-zero exit, and output caps;
- the full claim → extract → compile → publish → acknowledge path with a fake queue,
  including idempotent re-acknowledgement and no-narration behavior;
- claim recovery after a lost outcome write, a stale outcome that preserves a published
  artifact, transient ASR retry classification, and terminal invalid-ASR classification;
- the shared versioned claim, outcome, recovery, and artifact fixtures in
  `fixtures/contracts/v1/`, parsed by the same codecs used in production, so the Rust producer
  and the portal consumer cannot drift while still passing their own tests;
- the ephemeral endpoint's data-URL frame shape, empty/narration transcript, no-store headers,
  configured-origin CORS/preflight, Origin/content-type/oversize/invalid-input rejection,
  landing-contract output bounds, concurrency exhaustion, timeout, and removal of the
  request-scoped temporary directory.

Run:

```sh
cargo test -p capture-processor
cargo clippy -p capture-processor --all-targets -- -D warnings
cargo fmt -p capture-processor -- --check
```

## Current gaps

- This repository does not deploy or host the processor, and no hosted end-to-end run is
  claimed. The portal Worker's read routes and org pin are outside this crate.
- The read service has no built-in rate limiter; keep it loopback/private, require TLS at the
  proxy, and add proxy-level bounds if exposed beyond one Worker.
- ASR environment failures (spawn, timeout, non-zero exit) and artifact publication failures
  are transient and keep retrying with bounded backoff for at most five explicit failures.
  Invalid archives/manifests, unavailable audio, and malformed or oversized ASR output are
  terminal `failed`. An operator should watch the queue if a capture is known to be corrupt at
  the image level.
- The claim lease is one hour and is not renewed mid-job. Keep the configured ASR timeout below
  that bound. A longer job can be reclaimed and do duplicate work, but stale outcome protection
  prevents the first worker from overwriting the second worker's state.
- One processor and one artifact directory serve one organization. It is not a multi-tenant
  service.
