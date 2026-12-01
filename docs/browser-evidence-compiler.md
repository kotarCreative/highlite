# Browser evidence compiler (v2 embed)

> This document describes the standalone/browser compiler and the superseded portal
> local-compile plan. Today's portal embed uploads raw source; its optional
> [server-side processor](../apps/portal/README.md#processing-portal-recordings) is separate
> from both the browser compiler and the legacy relay.

Highlite's v2 browser embed compiles a finished capture on the user's machine with the
canonical Rust compiler, [`crates/highlite-compiler`](../crates/highlite-compiler/README.md),
built to WebAssembly. The portal generates this v2 snippet. The retired `/embed/v1.js`
runtime is no longer served or built; there is no v1 raw downloader, test, or browser
compatibility branch.

**Status:** local, in-browser compile by default, with opt-in explicit relay delivery of the
approved compiled ZIP. The portal has no compile endpoint, upload or ingest proxy, backend
compiler, or capture-artifact storage, and this slice ships no Cloudflare or other hosted
deployment. A v2 site may opt into sending its browser-compiled ZIP directly from the browser
to an operator-run relay; see [Optional relay delivery](#optional-relay-delivery). The existing
portal also provides an authenticated, read-only Sessions view through a transient Worker read
gateway to one dedicated relay per deployment; see
[Workspace Sessions view](#workspace-sessions-view). The
[hosted architecture report](./hosted-architecture.svg) describes a broader future workflow;
it is contextual, not a claim about this implementation.

## Versioned paths

| Runtime        | Snippet | What it does                                                                     |
| -------------- | ------- | -------------------------------------------------------------------------------- |
| `/embed/v2.js` | Yes     | Captures with the SDK, compiles locally with WASM, and exports the compiled ZIP. |

`apps/portal/src/embed-v2.ts` is the only portal browser entry. The former `/embed/v1.js`
path is retired: its entry, raw downloader, bundle, and tests are gone, and the portal does
not serve or provide a compatibility branch for them. Keep `/v2` as a versioned static path:
publish a new path for a breaking change instead of repurposing it, and never introduce an
unversioned `latest` artifact. A v2 compile failure keeps the local **raw** fallback and its
labels; it never becomes a v1 runtime and is never presented as compiled. The relay's
`/v1/sessions` route remains for standalone SDK, desktop/native, and manual raw clients,
outside the browser embed.

## Data flow

1. The host loads `/embed/v2.js` from the portal origin. The runtime reads the publishable
   key from the generated script tag and fetches public embed metadata from
   `/api/embed-config`.
2. Capture starts only from an explicit user gesture through the standalone SDK. The SDK's
   existing microphone opt-in, frame-permission flow, form-value policy, and memory-only
   capture behavior still apply.
3. On stop, the runtime assembles the raw capture in memory. Captured pixels exist only when
   the user approved display capture; the browser still chooses the tab, window, or screen.
4. **After stop**, the runtime lazily loads the WebAssembly compiler into a Blob Worker. The
   worker source is inlined, so the runtime does not ship a second JS asset; its only fetch
   is the fixed public wasm URL. The compiler is not part of the initial page load and
   cannot start a capture or observe the page. The processor passes its effective byte limits
   to the worker; the worker rejects over-limit buffers before allocating and again before
   returning bytes.
5. The worker invokes the canonical Rust compiler. Keyframe selection, crop planning,
   annotation burning, the ordered report, and the handoff summary stay in Rust; the browser
   runtime does not reimplement those rules in JavaScript.
6. The runtime feeds the compiled result back into the SDK's existing bundle and ZIP export,
   then opens a review overlay. The browser processor marks only a fully successful result
   as **compiled**; a compiled marker includes the compiler name and version taken from the
   compiler's existing provenance. The SDK marks its normal unprocessed bundle and its
   processor-error fallback as **raw**. The marker is runtime bundle metadata, not a new
   compiler schema or ZIP entry. The review labels the result from that bundle marker, not
   from transient progress, so a fallback bundle cannot be relabeled as compiled. The review
   shows only the images that the SDK will put in the ZIP, ordered from the final local
   bundle, plus save locally or discard, and an explicit Send when the site opted into relay
   delivery and the configured `/v2/sessions` route accepts a compiled bundle. The ZIP is
   prepared in memory (without downloading) behind the overlay; nothing is downloaded until
   the user activates the native save link. Nothing is sent to the portal, Convex, a relay, or
   a compile service unless the site opted into relay delivery and the user explicitly
   activates Send (see below).
7. When the site configured `data-highlite-relay-endpoint` and
   `data-highlite-relay-token`, the review adds one explicit **Send capture** action after
   the local preview and comments. The endpoint path must be `/v2/sessions`, and Send is
   offered only for a compiled bundle; a raw fallback stays local. Send posts the reviewed
   capture directly to the operator's relay; no portal or Convex route is involved. Nothing is
   sent on stop, and there is no automatic upload or retry. The relay stores
   the exact approved compiled ZIP, with the optional `comments.txt`, verbatim under its
   separate v2 data namespace and returns only `{ sessionId, status: 'ready' }`; it does not
   recompile, re-render, transcribe, or add relay-side recipe, pipeline, or contact-sheet
   output. The local ZIP and the stored v2 bundle are the same approved bytes.

The review also offers one optional general-comments field. Non-empty text is written to
`comments.txt` as UTF-8 plain text in the saved raw or compiled ZIP; on an explicit Send it
is part of the uploaded compiled ZIP. Empty or whitespace-only input is omitted. The notes
stay in memory until save or an explicit Send and are never sent to the portal or Convex.
`comments.txt` is an extra file in the saved or sent ZIP, not a compiler output, manifest
field, or bundle marker, and the compiler schema is unchanged. Because the review save owns
that name, the browser archive mapping treats `comments.txt` as reserved and renames a media
artifact that would otherwise collide.

The current portal embed no longer applies legacy public embed metadata as session labels.
Host pages may instead call `window.highlite.addVar(key, value)`; the embed snapshots those
bounded labels once at a deliberate Stop & upload and sends them in the
`X-Highlite-Session-Metadata` request header. They are not part of the ZIP, manifest, or
compiler input. The SDK's static `metadata(scope, values)` API and its legacy `context` wire
format remain unchanged for standalone callers.

The browser compiler is not the full CLI `bundle` pipeline. It does not run speech-to-text,
`ffmpeg`, native transcriber processes, or video generation. If the manifest already contains
a transcript, compilation can use it; otherwise narration remains captured audio and
producing a transcript is a separate compiler/CLI step. An existing audio or video file named
by the manifest is copied into the ZIP, not transcoded.

## Optional relay delivery

Relay delivery is a v2 site opt-in and an explicit user action. It never routes a capture
through the portal or Convex:

```html
<script
  defer
  src="https://portal.example.com/embed/v2.js"
  data-highlite-key="pk_your_publishable_key"
  data-highlite-relay-endpoint="https://relay.example.com/v2/sessions"
  data-highlite-relay-token="v2_ingest_only_token"
></script>
```

- **Compiled bundle only for `/v2/sessions`.** With both attributes present, the review adds
  **Send capture** after the local preview and optional comments, only when the bundle carries
  the compiled processing marker. Stopping the capture uploads nothing, and there is no
  automatic upload or retry. If browser compilation is unsupported or fails, the review keeps
  the **Raw capture — not compiled** label and **Save raw ZIP** local export and offers no
  Send; the raw fallback is never uploaded. Without both attributes, the
  review stays local-only with save and discard.
- **Exact endpoint and TLS.** `data-highlite-relay-endpoint` must be an exact
  `https://…/v2/sessions` URL for compiled delivery. Plain HTTP is supported only for a
  loopback relay used in development. The relay must serve TLS for any non-loopback host. The
  v2 embed has no `/v1/sessions` compatibility branch; that relay route remains for
  standalone SDK, desktop/native, and manual raw clients.
- **Verbatim payload, no re-render on `/v2/sessions`.** Send uploads the exact compiled ZIP
  the review approved, including the optional `comments.txt`. The relay stores those bytes
  verbatim in its separate v2 data namespace and does not recompile, re-render, transcribe, or
  regenerate frames, annotations, reports, summaries, or contact sheets. The ingest response
  is only `{ sessionId, status: 'ready' }` and carries no summary, bundle URL, read link, or
  comments. The local ZIP and the stored bundle are the same bytes.
- **Ingest-only browser token.** `data-highlite-relay-token` is browser-visible by design and
  must authenticate only the ingest route. Use the relay's existing ingest credential
  (`HIGHLITE_RELAY_INGEST_TOKEN(S)`); it is the same ingest role as v1, so no second ingest
  setting is needed. It must never be the relay's read token, an admin token, or a portal
  credential. V2 reads use the relay read token and reject a read token whose value is also
  listed for ingest; keep ingest and read roles separate. Legacy v1 relay clients keep their
  historical shared-token behavior, but that is not a v2 or browser promise. The embed must
  never receive or use a relay read token, admin token, or portal token, and must not list
  sessions or render a read link. Operators read sessions through the relay's authenticated
  HTTP read routes, or through the portal's authenticated Sessions view when that deployment
  configures its read gateway.
- **Read access is server-side.** The relay's v2 list, detail, bundle, and frame routes
  require the read token plus exact Origin and Host allowlist checks. The embed never calls
  them. The portal gateway keeps the read token in Worker server code and exposes only
  authenticated, same-origin, `no-store` reads; the browser never receives the relay URL,
  token, or a direct read link.
- **Comment containment.** Reviewer comments are carried only by the explicit Send, only in
  the uploaded ZIP's `comments.txt`. They may appear only in the authenticated v2 session
  detail and the downloadable bundle, never in v2 list or ingest responses, and never in a
  webhook (v2 has no webhook path).
- **Isolation from v1 workflows.** V2 sessions are not inputs to recipes, providers,
  pipelines, webhooks, ASR, or the relay's compiler settings. Those remain v1 relay behavior
  for standalone SDK, desktop, and native clients; the portal does not reimplement them. The
  portal Sessions view is v2-only: it never lists or links v1 sessions, so a browser-compiled
  v2 ZIP is never presented as a relay-recompiled v1 session. No relay-served UI exists.
- **Relay policy.** The relay must allow the exact embedding origins
  (`HIGHLITE_RELAY_ALLOWED_ORIGINS`) and exact hosts (`HIGHLITE_RELAY_ALLOWED_HOSTS`) on
  ingest and v2 reads, and keep ingest and read credentials separate: v2 ingest uses the
  existing ingest token, v2 reads use the read token and reject a read token also listed for
  ingest. Existing upload, uncompressed-size, and file-count bounds apply, and the relay caps
  each pretty-printed manifest or view at the browser compiler's compiled-output bound rather
  than the smaller compact compile-input bound. A large or 4K capture may need the operator to
  raise the existing upload and uncompressed limits; the accepted archive size stays bounded,
  and the 24-frame and 32 MiB PNG limits remain fixed by the browser compiler. Do not add a
  v2-only compile, ASR, or pipeline setting.
- **Visible failure.** A rejected, unreachable, timed-out, or misconfigured relay reports a
  failure and leaves the review open with a retry action. In send mode the review offers Send
  and discard, not a local save link; a local save is present only when no relay is configured
  or for a v2 raw fallback kept local. Do not retry automatically, switch endpoints, proxy
  through the portal, or use the relay's `/v1/sessions` raw path, and do not relabel the local
  bundle.
- **No portal involvement in ingest.** The public config DTO stays `{ metadata }` and never
  carries a relay endpoint, token, or upload capability. Convex stores no relay configuration,
  gateway credential, or capture. The Sessions gateway's endpoint, read token, and Better Auth
  organization pin live only in Worker server configuration. A relay is operator-run, not a
  hosted or cloud deployment from this repository.
- **Not compiler attestation.** A stored v2 ZIP is whatever the browser uploaded. Relay
  storage, a compiled marker, or a manifest value does not prove that the canonical compiler
  produced it, and must not be described as attestation or provenance verification.

The relay-side route, authorization, and storage contract is documented in the
[relay README](../crates/highlite-relay/README.md) and covered by its route tests. Those tests
and the portal relay tests do not prove an end-to-end browser deployment.

## Workspace Sessions view

The existing portal provides one authenticated, read-only Sessions view for a workspace. It
is not a separate app, service, hostname, or relay-served UI. The portal Worker acts as a
transient read gateway to exactly one dedicated v2 relay per deployment:

```mermaid
sequenceDiagram
  participant U as Browser (portal)
  participant W as Portal Worker gateway
  participant A as Better Auth / Convex
  participant R as Dedicated v2 relay

  U->>W: GET list / detail / frame / bundle
  W->>A: verify session + live member row + active org
  A-->>W: allow only if member of pinned org
  W->>R: GET /v2/... with read token (server-side)
  R-->>W: bytes or JSON
  W-->>U: no-store response (no token, no relay URL)
```

- **Read-only v2.** The view lists v2 sessions and opens detail, frames, and the bundle
  download through four same-origin routes: `/api/sessions`, `/api/sessions/{id}`,
  `/api/sessions/{id}/frames/{n}`, and `/api/sessions/{id}/bundle.zip`. It has no upload,
  send, delete, compile, re-render, ASR, pipeline, webhook, or `/v1/sessions` route. The
  embed's direct Send to `/v2/sessions` is unchanged and never goes through the gateway.
- **Every read revalidates.** Each list, detail, frame, and bundle request validates the
  Better Auth session server-side, loads the current member row, and requires the active
  organization to equal the configured Better Auth organization ID
  (`HIGHLITE_RELAY_VIEWER_ORG_ID`). The browser's `workspace` query is an equality assertion
  checked against that pin, never a tenant selector. No role or authorization decision is
  cached.
- **Roles.** Any current member (member, admin, or owner) can view and download. Owner/admin
  additionally manage sites and team invitations, including inviting new admins; only an
  owner can grant or change the `owner` role, enforced by Better Auth's native creator-role
  protection. Site keys and private site configuration are owner/admin-only. Roles come
  only from the current Better Auth member row; there is no Convex role mirror, duplicated
  permission list, or trusted client role. The public `{ metadata }` DTO is unchanged and
  remains the only unauthenticated embed read.
- **No storage, no cache.** Session JSON, manifests, comments, frames, and ZIP bytes stream
  through the Worker and are never written to Convex, R2, KV, D1, or the cache API. Every
  gateway response is `Cache-Control: no-store`; there are no signed or long-lived read URLs.
- **The token stays server-side.** `HIGHLITE_RELAY_READ_TOKEN` is read only by Worker server
  code. It never appears in the browser bundle, HTML, JSON, cookies, URLs, logs, Convex, the
  embed, or an error. `HIGHLITE_RELAY_V2_ENDPOINT` is the relay's exact `/v2/sessions` read
  URL, and `HIGHLITE_RELAY_VIEWER_ORG_ID` is the Better Auth organization ID of the one
  workspace the deployment serves; all three are non-`VITE_` Worker configuration.
- **Fail closed.** Missing, partial, or malformed configuration returns a generic unavailable
  response. A non-member, absent member row, or different active organization gets no data
  and no relay request (401/403), a missing relay session is 404, and relay or configuration
  failure is a generic 503; upstream status text is never echoed.
- **One workspace per relay.** The relay's v2 storage is dedicated to the pinned workspace by
  deployment configuration. Do not point two organizations at one relay, add a per-session
  tenant field, or claim cross-workspace isolation the relay cannot prove.
- **No public viewer or automatic auth linking.** Sessions routes require an authenticated
  current member; there are no anonymous links or thumbnails and no mapping of relay sessions
  to Better Auth users. Membership still comes only from the plugin's invitation flow.
- **Local-only in this repository.** Nothing here deploys the portal, gateway, or relay, and
  no real endpoint or token is committed. Test the view locally against a loopback test relay
  with placeholder configuration; do not create cloud resources or set production values.

## Output

The v2 result is the SDK ZIP with a local, agent-readable evidence set:

```text
manifest.json       the compiled manifest, with selected frame paths rewritten
summary.md          the compiler's handoff summary
report.json         the ordered report-ready action list
analysis.json       the compiler's analysis, when present
frames/frame-NN.png selected, cropped frames with annotations burned in
audio.* / video.*   media named by the manifest, when present
comments.txt        optional reviewer comments, UTF-8 plain text when non-empty
```

The optional `comments.txt` is added by the review save or explicit Send path to whichever ZIP
is saved or sent, raw or compiled. It is not a compiler output and contains only what the
reviewer typed. The v2 relay stores the uploaded compiled ZIP verbatim, so its detail and
bundle contain the same evidence as the local ZIP; comments stay in the stored bundle and
authenticated detail, not in v2 lists, ingest responses, or webhooks. The relay's
`/v1/sessions` route remains for standalone SDK, desktop/native, and manual raw clients and is
not part of the browser embed.

The runtime prunes the media list to files that actually exist in the capture, flattens
manifest media paths to safe flat names, and renames a media artifact that collides with a
reserved archive name; `comments.txt` is reserved for the review's general comments. Capture
paths never become ZIP paths unchecked. It does not write `bundle.json`, `scrawl.json`, or
`contact-sheet.png` in this browser path. The review overlay names the result
`highlite-session-compiled.zip` only when the bundle carries the compiled processing marker,
and `highlite-session-raw.zip` with **Raw capture — not compiled** otherwise. A surfaced
compile failure produces the SDK's local fallback bundle, which the SDK marks **raw** and
which therefore has no compiled marker. The retired v1 runtime, its raw
`highlite-session.zip` download, and its labels are not part of the portal.

The v2 review overlay is a Shadow DOM dialog. It shows the final image Blobs from the local
bundle through Blob object URLs (no remote image URLs) in one horizontal, scroll-snapped row
in capture order, so any number of screenshots stays on a single line. Native horizontal
swipe/scroll is the primary navigation; only when that row actually overflows do
**Previous**/**Next** controls appear. The named rail is keyboard-operable with arrow,
Home, and End keys and joins the dialog's focus loop, while arrow keys in the comments field
keep their text-caret behavior. It proposes the save as a native download link so transient
user activation is not required, and keeps discard available
while the ZIP is preparing, ready, or failed. A compiled review shows no state badge and no
ready or saved confirmation; it keeps only concise preparing progress while save is
unavailable, a preparation failure with retry, and the required **Raw capture — not
compiled** label when the bundle lacks the compiled marker. The optional general-comments
field explains only that its text is saved as `comments.txt`, without local/privacy
boilerplate. Escape discards and closes the review, and focus returns to the control that
opened it. A discard clears the SDK's stopped bundle and revokes every preview and ZIP object
URL, so a stale review or late ZIP build cannot resurface.

See [`agent-bundle.md`](./agent-bundle.md) for the canonical bundle fields and reading order.
The browser output is not a promise of every native bundle feature. Missing visual evidence
is reported as missing rather than fabricated, and a compile failure is never presented as a
successful compiled bundle: the SDK export remains available as a **raw** ZIP, and the
review copy says so.

## Failure semantics

A secure context is required: HTTPS, or `http://localhost`, `http://127.0.0.1`, or
`http://[::1]` for development. An unsupported origin must fail before capture is offered.

WASM asset loading, worker creation, WebAssembly instantiation, CSP rejection, and compiler
errors are surfaced to the user as a known failure. The review overlay is explicit that the
ZIP is the raw capture, not a compiled bundle: the badge reads **Raw capture — not compiled**,
the notice repeats that it is not a compiled bundle, and the save link reads **Save raw ZIP**
with the `highlite-session-raw.zip` filename. Do not:

- label the raw capture or ZIP as compiled after a failure;
- silently switch to another runtime, a JavaScript compiler, a remote compiler, or the
  relay's v1 raw path;
- hide a CSP or browser-support failure behind a generic success state;
- omit a selected frame and call the result complete.

The processor enforces bounded limits in `EMBED_COMPILER_LIMITS`: the compile input, frame
source, rendered frame, and output byte counts are capped; the current frame budget is 24;
compilation has a 45-second timeout, each frame render has a 20-second timeout, and the whole
capture has an absolute 60-second deadline. It merges any limit overrides once, checks input
sizes before transfer, and checks returned bytes after transport. In particular, the
compiled bundle is decoded and parsed only after its byte count is within
`maxCompiledOutputBytes`. The `CompileRunner` is transport only: JSON strings and byte arrays
in, bytes out, with no JSON parsing and no second copy of the limits. The worker receives the
same effective byte limits and rejects over-limit input, source, and output buffers, while
the Rust ABI keeps its own independent hard ceilings as a backstop; those ceilings do not
replace the browser policy. Each operation gets only the time left before the capture
deadline, so 24 frames cannot add up to many minutes. A limit or timeout is a visible failure,
not a partial success. Keep the limits in that module as the single owner.

Relay delivery has its own failure boundary. A raw fallback has no Send. A rejected,
unreachable, timed-out, or misconfigured relay is a visible upload failure; the review
stays open with a retry action and does not build a local ZIP in send mode. Do not change the
bundle label. Only an explicit user Send starts a request: do not retry automatically, upload
to a different endpoint, proxy an upload through the portal, or fall back to another
transport. A relay that rejects the token or origin is fixed on the relay, not worked around
in the embed.

A host that cannot run the v2 compiler must use a raw standalone-SDK integration. The portal
no longer offers a v1 runtime, and the v2 path must not fall back to one.

## CSP and asset delivery

The embed runs on the customer's origin, so the customer's response policy governs the
runtime. A v2 host needs exact CSP origins, never `*` (the only wildcard is the public
compiler asset's CORS header, described below):

```http
# Customer page response
Content-Security-Policy:
  script-src 'self' https://portal.example.com 'wasm-unsafe-eval';
  connect-src 'self' https://portal.example.com;
  worker-src blob:;
```

- `script-src` must allow the portal origin for `/embed/v2.js`.
- `'wasm-unsafe-eval'` is the narrow CSP permission that lets the page compile WebAssembly.
  Do **not** recommend or add `unsafe-eval`; a host that cannot allow
  `'wasm-unsafe-eval'` cannot run the portal's v2 compilation and must use a raw
  standalone-SDK integration instead.
- `worker-src blob:` is required because the compiler runs in a worker created from a Blob.
  Do not add `blob:` to `script-src` just for the worker.
- `connect-src` must allow the portal origin for `/api/embed-config` and the
  `/embed/compiler-v2.wasm` asset fetch. When v2 relay delivery is enabled, it must also allow
  the exact relay origin used by `data-highlite-relay-endpoint`; add only that origin, never
  `*` and never a portal upload proxy. The host does not need a direct Convex or Better
  Auth connection for the embed; the portal route performs that lookup server-side.
- Relay delivery also needs the relay's exact `Origin` and `Host` allowlists on ingest and v2
  reads, TLS for any non-loopback endpoint, and an ingest-only browser token. The ingest
  bridge is direct from browser to relay; there is no same-origin ingest proxy in the portal.
  Use the relay's existing `HIGHLITE_RELAY_INGEST_TOKEN(S)` rather than a second ingest
  setting. Read tokens and the v2 list, detail, bundle, and frame routes stay server-side
  (relay client or portal read gateway), and v2 reads reject a read token that is also listed
  for ingest.
- The `/embed/compiler-v2.wasm` response is served with `application/wasm`,
  `Access-Control-Allow-Origin: *` (no credentials),
  `Cross-Origin-Resource-Policy: cross-origin`, and cache revalidation
  (`Cache-Control: public, max-age=0, must-revalidate`). The path is stable across compiler
  versions, so do not serve it as immutable; the worker fetches it with `cache: 'no-cache'`
  so a new build is not pinned by an old page. That wildcard is only for the fixed public
  compiler asset; it is public code, not capture data. Keep the public config route's
  exact-origin rule separate. The portal ships the production headers in `public/_headers`,
  uses `no-cache` explicitly in Vite dev, and mirrors the revalidation and CORS headers in
  Vite preview because the preview server also does not read `_headers`.
- The source SDK and the v2 review overlay inject inline Shadow DOM styles. Use an
  appropriate `style-src` strategy (for example hashes that cover both style sheets, or a
  scoped policy); do not broadly recommend `unsafe-inline`. A hash-based policy pins exact
  stylesheet bytes, including the review overlay's general comments textarea styles, so a
  site that pins hashes must recompute them from the updated runtime styles on upgrade. This
  adds no new directive and no literal hash here.
- A nonce-only host must put the nonce on the v2 script tag. The generated snippet does not
  include one, and a nonce does not replace `'wasm-unsafe-eval'` or `worker-src blob:`.

If the host frames the portal itself, the portal README's `frame-src` and `frame-ancestors`
rules still apply. They are separate from the embed script and compiler worker.

## Build requirements

A working v2 build requires the Rust `wasm32-unknown-unknown` target in addition to the
normal Rust toolchain:

```sh
rustup target add wasm32-unknown-unknown
```

If Rust comes from a distribution package, install the distribution's
`wasm32-unknown-unknown` standard-library package instead. `build`, `embed:build`,
`embed:verify`, and `deploy:dry-run` need the target. `dev` warns and can start with the JS
bundles only, but v2 cannot compile without the target.

The browser ABI lives in [`crates/highlite-compiler-wasm`](../crates/highlite-compiler-wasm/README.md).
It builds without `wasm-bindgen`:

```sh
cargo build -p highlite-compiler-wasm --target wasm32-unknown-unknown --release
```

The raw artifact is `target/wasm32-unknown-unknown/release/highlite_compiler_wasm.wasm`;
the portal publishes it as the fixed, public `/embed/compiler-v2.wasm`. The crate README
also shows the isolated-toolchain command used when the repository build must not change a
global Rust setup.

`apps/portal/scripts/build-embed.mjs` builds the v2 JS runtime, then
`apps/portal/scripts/build-wasm.mjs` builds the selected workspace cdylib and copies it to
`public/embed/compiler-v2.wasm`. `--skip-wasm` or `HIGHLITE_ALLOW_MISSING_WASM=1` builds only
the JS bundle for layout work; that is not a working v2 compiler. `CARGO` selects the cargo
binary, and `HIGHLITE_WASM_PACKAGE` overrides the wasm crate only when necessary.

Root typechecks and tests, including `pnpm check`, do not build the browser compiler and do
not require the target. Keep it that way: ordinary unit tests use a fake compiler, and the
real-WASM check is opt-in:

```sh
pnpm --filter @highlite/portal embed:verify
```

`scripts/verify-wasm.mjs` builds the WASM and checks real-compiler golden parity: the
`fixtures/capture.json` bundle and keyframes, the `fixtures/form-capture.json` report, absence
of a sensitive form-fixture marker from the compiled output, and a PNG render. The portal's
generated v2 runtime, source map, and WASM asset are build outputs; do not commit or
hand-edit them.

No command in this document publishes a Worker, creates cloud resources, or deploys the
portal.

## Module seams

Treat the browser compiler as a deep module: a small surface that owns a decision, with
policy, lifecycle, and edge adapters behind it.

- **One compiler owner.** The canonical Rust crate owns frame selection, crop planning,
  annotation rendering, report ordering, and summary text. The v2 JavaScript runtime
  orchestrates loading and I/O only. Do not fork compiler rules into JavaScript or a second
  implementation.
- **One orchestration interface.** `apps/portal/src/lib/embed-compiler.ts` exposes an SDK
  `Processor`: raw capture in, compiled bundle or `EmbedCompileError` out. Lazy WASM
  loading, Blob Worker creation and termination, buffer transfer, input validation, archive
  path rewriting, output mapping, and the compiled processing marker stay behind it.
  `EMBED_COMPILER_LIMITS` owns the byte, frame, and timeout bounds; the processor merges
  overrides and enforces input and returned-byte limits, including compiled output before
  parse.
- **Adapters at the edge.** The `CompileRunner` interface isolates the worker transport: it
  moves JSON strings and byte arrays across the boundary and returns bytes without parsing
  or applying policy. `createWorkerCompileRunner` owns the Blob Worker and the Rust ABI in
  `apps/portal/src/lib/embed-worker-source.ts`; the processor passes it the effective byte
  limits, and the worker rejects over-limit buffers before allocation and return.
  `crates/highlite-compiler-wasm` owns the exported `highlite_input`/`highlite_aux`/
  `highlite_run` ABI and its independent hard ceilings. Components and UI code consume the
  compile result or stable status, not worker messages or `WebAssembly` objects.
- **Shared policy stays shared.** Origin, public-key, and metadata rules remain owned by
  `apps/portal/convex/lib/embedPolicy.ts` and adapted by `apps/portal/src/lib/embed.ts`. The
  compiler does not get a second copy of origin, key, or snippet rules.
- **Status is presentation and readiness only.** `apps/portal/src/lib/embed-compile-status.ts`
  owns the phase and message vocabulary. The processor reports status; the v2 review session
  (`apps/portal/src/lib/embed-review.ts`) may use it to decide when a bundle is ready to open.
  The raw fallback label comes from the bundle's processing marker, never from a transient
  phase; a compiled review carries no state badge and no ready or saved confirmation. A
  status listener or UI failure must never break compilation.
- **Relay send is a v2 review edge adapter.** It owns the explicit Send decision, exact
  `/v2/sessions` endpoint handling, the browser-visible ingest-only token, and the direct
  upload of the reviewed compiled capture. It must not move compilation, capture storage,
  session listing, or v1 recompilation into the portal, must never accept a read or admin
  token, and must keep relay configuration out of the public config DTO and Convex.
- **No pass-through layer.** Do not add a wrapper that only forwards a capture or renames a
  worker message. A new layer needs policy, lifecycle, error translation, or boundary
  isolation.
- **Test through the interface.** Orchestration tests use a fake compiler and assert the
  public result: lazy load after stop, success mapping, known error, worker termination, and
  no upload on stop. Real-WASM tests call the same interface with the shared fixtures.

## Testing

Normal portal tests must not require the WASM target. Cover the boundary with:

- a fake compiler for lazy-load timing, success output, worker/WASM/instantiation failure,
  secure-context rejection, an over-limit compiled payload before parse, and the rule that a
  failure never produces a compiled claim;
- review tests through `createEmbedReviewSession`: compile-gated opening, exact ordered frame
  Blobs and preview URLs, marker-driven raw fallback label and filenames, zero-frame state,
  the optional `comments.txt` general-comments file (empty/whitespace-only omitted, no
  upload without Send), discard and URL cleanup, failed ZIP retry, and stale ZIP completion
  after discard;
- relay tests with a fake relay/fetch: absent attributes upload nothing and keep the local
  review; a configured `/v2/sessions` endpoint adds Send only for a compiled bundle and never
  uploads on stop; a raw fallback keeps local save and offers no Send. Send posts the exact
  bytes plus optional `comments.txt` to the configured endpoint with the
  ingest-only token and treats `{ sessionId, status: 'ready' }` as the whole success response
  without exposing a read link; rejection, timeout, or misconfiguration surfaces with retry,
  send mode exposes no local save link, and nothing is retried or downgraded to another path.
  Relay-side tests cover verbatim storage, distinct-token read authorization on v2 list,
  detail, bundle, and frame routes, comments containment,
  and isolation from v1 recipes, providers, pipelines, and webhooks; they do not prove an
  end-to-end browser deployment.
- the opt-in `embed:verify` check (`scripts/verify-wasm.mjs`), which builds the WASM and
  checks real-compiler golden parity: compile `fixtures/capture.json` and assert the canonical
  bundle and keyframes; compile `fixtures/form-capture.json` and assert its report; assert
  that a sensitive marker placed in the form fixture never appears in the compiled output;
  and render a PNG. Extend it for parity work; PNG bytes need not match if encoders differ,
  but the evidence must.
- a browser smoke test over a loopback secure context that loads `/embed/v2.js` under the
  documented CSP, confirms the compiler loads only after stop, and confirms a blocked
  `worker-src`/`'wasm-unsafe-eval'` policy surfaces a failure rather than a silent fallback.

`convex-test` is a mock; it does not exercise browser CSP, workers, or WebAssembly. Smoke-test
the real host page before calling browser compilation done.

## Privacy and security

- **No automatic capture upload.** The portal serves code, public configuration, and
  authenticated read responses only. Captures, frames, audio, manifests, transcripts, form
  values, and compiled artifacts are never uploaded to Convex or a portal route. They leave
  the browser only when the site operator opted
  into relay delivery and the user explicitly activates Send: `/v2/sessions` receives the
  approved compiled ZIP and rejects a raw fallback. The raw fallback stays local. Nothing
  uploads on stop, and the portal Sessions gateway never accepts an upload.
- **Relay credentials are ingest-only and browser-visible.** The embed may hold only the
  site's ingest-only token from `data-highlite-relay-token`, which is the relay's existing
  `HIGHLITE_RELAY_INGEST_TOKEN(S)` role. Never put a relay read token, admin token, portal
  token, or session read link in the embed; operators read sessions through the relay's
  authenticated HTTP read routes or the portal's authenticated Sessions view, and neither the
  relay nor the embed serves that view. V2 reads require a read token that is not also an
  ingest value, so keep those roles separate. Do not log the ingest token or copy it into
  embed metadata.
- **No browser ASR.** The browser compiler does not transcribe narration. Do not imply that
  v2 produces a transcript when the manifest has none.
- **Stills are not pixel-redacted.** `formValues: false` only stops form-value collection; it
  does not blur, mask, or redact captured pixels. The user must review the chosen surface.
- **Structured value and URL policy, not generalized PII detection.**
  `crates/highlite-compiler/src/sanitize.rs` is the single enforcement point. It derives a
  sanitized manifest copy without modifying the raw capture: form values and option labels
  are removed unless the event is marked `valueCaptured`, and known URL fields drop
  credentials, query strings, and fragments. Free-form labels, selectors, transcript text,
  and context values are left alone. This is deterministic structured-data hygiene, not PII
  classification, anonymization, or a guarantee about what is visible in pixels.
- **Legacy public metadata is public; host labels are private queue metadata.** Existing
  site metadata is still returned to unauthenticated browsers for its exact origin, so never
  put secrets, tokens, user data, or capture content there. Host labels from
  `window.highlite.addVar` are held in memory, snapshotted once at a deliberate Stop & upload,
  and stored only on that workspace's queued row for current members. Treat the labels as
  untrusted text, avoid secrets, and send a username only under the host's own disclosure.
  Labels are never in the public config response or the capture ZIP.
- **Memory only until download or explicit Send.** Reloading or navigating away can discard
  an unexported or undownloaded session. Discard in the review overlay releases the SDK
  bundle and revokes preview/ZIP object URLs immediately. Do not add background persistence
  or automatic upload.
- **Reviewer comments are memory-only until save or Send.** General comments stay in the
  overlay's local state, become `comments.txt` only in the ZIP the user saves or the compiled
  ZIP the user explicitly sends, are omitted when empty or whitespace-only, and are never sent
  to the portal or Convex. On a v2 relay Send they appear only in the stored bundle and
  authenticated session detail, not in v2 lists, ingest responses, or webhooks. They are not
  compiler input or evidence beyond the reviewer's own text.
- **Relay storage is not attestation.** A v2 relay stores the exact bytes the browser
  uploaded. Do not treat a stored compiled marker, manifest, or summary as proof that the
  canonical compiler produced the ZIP; authenticity needs a separate signed-artifact or
  verifier design.
- **No deployment or hosting.** Do not add a compiler service, portal artifact host, CDN
  domain, hosted relay, production key, or cloud resource as part of this work. A relay is
  operated by the site owner outside this repository's deployment scope.

## Open launch risks

These remain open or explicitly future; do not present them as solved:

- WASM asset size, instantiation time, and memory use on low-end, mobile, and Safari devices.
- Browser support for Blob Workers, `'wasm-unsafe-eval'`, and the CSP combinations above.
- Cross-origin WASM delivery: MIME type, CORS readability, caching, and version skew between
  the v2 runtime and the compiler asset.
- Hosts that cannot relax CSP enough for WebAssembly; the supported answer is a raw
  standalone-SDK integration, not a portal v1 runtime or an automatic downgrade.
- No speech-to-text, `ffmpeg`, native transcriber, video transcoding, contact-sheet
  generation, or other full CLI `bundle` behavior in the browser.
- No generalized PII detection, image redaction, retention policy, or artifact-level privacy
  enforcement. Relay-delivered compiled ZIPs are operator-side data; their retention and
  access need a separate requirement.
- V1 relay compatibility parity: the relay's `/v1/sessions` route remains for standalone SDK,
  desktop, and native clients and still recompiles with the relay's own ASR, frame, and
  contact-sheet settings, so it can differ from the browser preview. It is not a browser or
  portal path. V2 stores the approved compiled ZIP verbatim, so re-render divergence is not
  the v2 issue; trust is.
- V2 integrity and attestation: the relay stores browser-supplied bytes, so a compiled marker
  or manifest is not proof of canonical compilation. Verifying authenticity needs a separate
  signed-artifact design that does not exist yet.
- Browser-visible ingest tokens: any visitor to the embedding origin can read and reuse the
  token. Sites need rotation, an ingest-only credential kept separate from read/admin access,
  exact origin/host allowlists, TLS, ingress limits, and operator-side retention decisions.
- Sessions view scope: the portal gateway is a single-workspace, single-relay read proxy, not
  a multi-tenant isolation boundary. The relay's `v2/` data is assumed to belong to the pinned
  workspace by deployment; there is no per-session tenant proof, and a relay shared by several
  workspaces would leak across them. Retention, access, and deletion of the stored ZIP remain
  the relay operator's responsibility.
- Portal gateway operations: every session read depends on live Better Auth and the pinned
  organization, so a session or membership outage makes the view unavailable rather than
  falling back to cached data. No uptime, load, or large-ZIP streaming behavior has been
  validated beyond local tests.
- No cross-browser compatibility matrix or production deployment validation yet.
- The SDK's existing limitations still apply: no cross-origin iframe contents, closed shadow
  roots, browser chrome, or automatic pixel redaction.
