# Browser evidence compiler (v2 embed)

Highlite's v2 browser embed compiles a finished capture on the user's machine with the
canonical Rust compiler, [`crates/highlite-compiler`](../crates/highlite-compiler/README.md),
built to WebAssembly. The portal generates this v2 snippet by default. The older
`/embed/v1.js` runtime remains the legacy **raw** path: it captures with the browser SDK and
exports the SDK ZIP without compiling in the browser.

**Status:** local, in-browser compile. This slice has no portal compile endpoint, capture
upload, backend compiler, capture-artifact storage, or Cloudflare deployment. The
[hosted architecture report](./hosted-architecture.svg) describes a broader future workflow;
it is contextual, not a claim about this implementation.

## Versioned paths

| Runtime        | Default snippet | What it does                                                                     |
| -------------- | --------------- | -------------------------------------------------------------------------------- |
| `/embed/v2.js` | Yes             | Captures with the SDK, compiles locally with WASM, and exports the compiled ZIP. |
| `/embed/v1.js` | No              | Captures and exports the raw SDK ZIP; no browser compile step.                   |

The source entries are `apps/portal/src/embed-v2.ts` for v2 and
`apps/portal/src/embed.ts` for the legacy raw runtime. Both are versioned static paths.
Publish a new path for a breaking change instead of repurposing an existing version, and
never introduce an unversioned `latest` artifact.
Existing v1 snippets keep their raw behavior. v1 has no compile status or review overlay;
its download control always presents a raw ZIP named `highlite-session.zip`, and the
compiled/raw vocabulary below applies only to v2. A host that cannot meet the v2 CSP uses
v1 deliberately; the v2 runtime must not fall back to v1 and call the result compiled.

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
   bundle, plus two decisions: save the ZIP locally or discard. The ZIP is prepared in
   memory (without downloading) behind the overlay; nothing is downloaded until the user
   activates the native save link. Nothing is sent to the portal, Convex, a relay, or a
   compile service.

The review also offers one optional general-comments field. Non-empty text is written to
`comments.txt` as UTF-8 plain text in whichever raw or compiled ZIP is saved; empty or
whitespace-only input is omitted. The notes stay in memory until save and are never uploaded.
`comments.txt` is an extra file in the saved ZIP, not a compiler output, manifest field, or
bundle marker, and the compiler schema is unchanged. Because the review save owns that name,
the browser archive mapping treats `comments.txt` as reserved and renames a media artifact
that would otherwise collide. The legacy v1 path has no review overlay or comments field, so
its ZIP and labels are unchanged.

The runtime delegates public embed metadata to the SDK's supported
`metadata(scope, values)` API when it binds a session. The SDK writes the same legacy
`context` event chunks for scope `embed` that earlier captures used, so the capture wire
format and existing consumers are unchanged; the runtime does not keep a second metadata
encoder.

The browser compiler is not the full CLI `bundle` pipeline. It does not run speech-to-text,
`ffmpeg`, native transcriber processes, or video generation. If the manifest already contains
a transcript, compilation can use it; otherwise narration remains captured audio and
producing a transcript is a separate compiler/CLI step. An existing audio or video file named
by the manifest is copied into the ZIP, not transcoded.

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

The optional `comments.txt` is added by the review save path to whichever ZIP is saved, raw
or compiled. It is not a compiler output and contains only what the reviewer typed.

The runtime prunes the media list to files that actually exist in the capture, flattens
manifest media paths to safe flat names, and renames a media artifact that collides with a
reserved archive name; `comments.txt` is reserved for the review's general comments. Capture
paths never become ZIP paths unchecked. It does not write `bundle.json`, `scrawl.json`, or
`contact-sheet.png` in this browser path. The review overlay names the result
`highlite-session-compiled.zip` only when the bundle carries the compiled processing marker,
and `highlite-session-raw.zip` with **Raw capture — not compiled** otherwise. A surfaced
compile failure produces the SDK's local fallback bundle, which the SDK marks **raw** and
which therefore has no compiled marker. The legacy v1 runtime keeps its existing
`highlite-session.zip` download behavior and never uses the compiled/raw review labels.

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
- silently switch to v1, a JavaScript compiler, or a remote compiler;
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

A host that wants the legacy raw path can install `/embed/v1.js` explicitly. That is a
different integration choice, not a fallback the v2 runtime may make on its own.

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
  `'wasm-unsafe-eval'` cannot run v2 compilation and should use v1 explicitly.
- `worker-src blob:` is required because the compiler runs in a worker created from a Blob.
  Do not add `blob:` to `script-src` just for the worker.
- `connect-src` must allow the portal origin for `/api/embed-config` and the
  `/embed/compiler-v2.wasm` asset fetch. The host does not need a direct Convex or Better
  Auth connection for the embed; the portal route performs that lookup server-side.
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

`apps/portal/scripts/build-embed.mjs` builds both JS runtimes, then
`apps/portal/scripts/build-wasm.mjs` builds the selected workspace cdylib and copies it to
`public/embed/compiler-v2.wasm`. `--skip-wasm` or `HIGHLITE_ALLOW_MISSING_WASM=1` builds only
the JS bundles for layout work; that is not a working v2 compiler. `CARGO` selects the cargo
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
- **No pass-through layer.** Do not add a wrapper that only forwards a capture or renames a
  worker message. A new layer needs policy, lifecycle, error translation, or boundary
  isolation.
- **Test through the interface.** Orchestration tests use a fake compiler and assert the
  public result: lazy load after stop, success mapping, known error, worker termination, and
  no upload. Real-WASM tests call the same interface with the shared fixtures.

## Testing

Normal portal tests must not require the WASM target. Cover the boundary with:

- a fake compiler for lazy-load timing, success output, worker/WASM/instantiation failure,
  secure-context rejection, an over-limit compiled payload before parse, and the rule that a
  failure never produces a compiled claim;
- review tests through `createEmbedReviewSession`: compile-gated opening, exact ordered frame
  Blobs and preview URLs, marker-driven raw fallback label and filenames, zero-frame state,
  the optional `comments.txt` general-comments file (empty/whitespace-only omitted, no
  upload), discard and URL cleanup, failed ZIP retry, and stale ZIP completion after discard;
- a v1 regression test proving the legacy runtime still exports the raw SDK ZIP, keeps its
  raw-only labels, and is not relabeled as compiled;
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

- **No capture upload.** The portal serves code and public configuration only. Captures,
  frames, audio, manifests, transcripts, form values, and compiled artifacts never go to
  Convex, a portal route, a relay, or a storage bucket in this slice.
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
- **Public metadata is public.** Embed metadata is returned to unauthenticated browsers and
  can appear in the capture. Never put secrets, tokens, user data, or capture content there.
  The runtime passes it to the SDK's `metadata(scope, values)` API, which writes the legacy
  `embed` context chunks; metadata rules and the wire format stay owned by the SDK and embed
  policy, not a portal-side encoder.
- **Memory only until download.** Reloading or navigating away can discard an unexported or
  undownloaded session. Discard in the review overlay releases the SDK bundle and revokes
  preview/ZIP object URLs immediately. Do not add background persistence or upload.
- **Reviewer comments are memory-only until save.** General comments stay in the overlay's
  local state, become `comments.txt` only in the ZIP the user saves, are omitted when empty or
  whitespace-only, and are never sent to the portal, Convex, a relay, or a compile service.
  They are not compiler input or evidence beyond the reviewer's own text.
- **No deployment or hosting.** Do not add a compiler service, artifact host, CDN domain,
  production key, or cloud resource as part of this work.

## Open launch risks

These remain open or explicitly future; do not present them as solved:

- WASM asset size, instantiation time, and memory use on low-end, mobile, and Safari devices.
- Browser support for Blob Workers, `'wasm-unsafe-eval'`, and the CSP combinations above.
- Cross-origin WASM delivery: MIME type, CORS readability, caching, and version skew between
  the v2 runtime and the compiler asset.
- Hosts that cannot relax CSP enough for WebAssembly; the supported answer is an explicit v1
  install, not an automatic downgrade.
- No speech-to-text, `ffmpeg`, native transcriber, video transcoding, contact-sheet
  generation, or other full CLI `bundle` behavior in the browser.
- No generalized PII detection, image redaction, retention policy, or artifact-level privacy
  enforcement. Those need a separate requirement if artifact hosting or ingest is accepted.
- No cross-browser compatibility matrix or production deployment validation yet.
- The SDK's existing limitations still apply: no cross-origin iframe contents, closed shadow
  roots, browser chrome, or automatic pixel redaction.
