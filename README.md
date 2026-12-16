# Highlite

Highlite is an embeddable browser SDK for capturing narrated, visually contextual web interactions. It is an independent prototype; it does not claim compatibility with Kit Langton's Scrawl format.

Start with [Architecture](docs/architecture.md) for the system map, capture and processing
lifecycles, design decisions, retention/recovery, and safe rollout order.

## Status

The repository is being built in milestones. The current slice includes the typed timeline, a floating Shadow DOM toolbar with one-at-a-time permission prompts, microphone and permission-based frame capture, click/scroll/SPA-route context, semantic form activity (coalesced text edits, select/checkbox/radio changes and submits), DOM targets, four annotation tools that fade after two seconds, deterministic Markdown, ZIP export, an authenticated relay that compiles uploads, and an interactive analytics demo. The canonical compiler is the Rust crate [`crates/highlite-compiler`](crates/highlite-compiler); it selects keyframes, aligns narration by clause, plans DOM-target crops, transcribes audio in the compile step, burns annotations into cropped frames, renders a contact sheet, and writes an agent bundle with an ordered action report next to the handoff summary. It is checked against shared golden fixtures in [`fixtures/`](fixtures). See [the implementation notes](docs/implementation-notes.md) for browser constraints and progress, and the [bug-report pipeline contract](docs/bug-report-pipeline.md) for the future report generator seam.

The configuration portal lives in [`apps/portal`](apps/portal). It persists workspace and per-origin embed settings in Convex. On **Stop & upload**, the portal embed sends temporary raw source directly to private Convex storage, not through the portal Worker or the legacy relay. See [the portal guide](apps/portal/README.md) for Better Auth Organizations, Convex, and Cloudflare Workers setup, and [the integrations guide](docs/integrations.md) for workspace-scoped encrypted provider connections.

The [signed-out landing trial](apps/portal/README.md#public-landing-page) lets a visitor annotate
and narrate a recording, then see the compiler’s frames and transcript in the same tab. Its
compiler round trip is ephemeral; there is no saved trial session to retrieve later.

## Development

Requires Node.js 22 or newer, pnpm 12, and a Rust toolchain with Cargo. Install dependencies with `pnpm install`. The `prepare` script configures the local Git hooks.

The [Tests workflow](.github/workflows/tests.yml) runs automatically on pull requests and
pushes to `main`. Two jobs run in parallel: `pnpm check` for the workspace and
`pnpm --filter @highlite/portal embed:verify` for the Rust WASM build, fixture comparisons,
and inline worker tests. New commits cancel outdated runs. Use **Actions → Tests** to inspect
failures, rerun a failed job, or start a run on a branch.

- `pnpm dev` — build workspace packages and start the demo
- `pnpm --filter @highlite/portal dev` — run the configuration portal (see [portal setup](apps/portal/README.md))
- `pnpm check` — formatting, lint, typecheck, tests, and Rust checks
- `pnpm build` — build workspace packages in dependency order
- `pnpm build:rust` — build the compiler CLI in release mode
- `pnpm bundle <capture-dir> --out <bundle-dir>` — transcribe, render, and write an agent bundle
- `pnpm relay -- --env-file ./relay.env` — run the authenticated relay that accepts and compiles session ZIPs
- `pnpm test:e2e` — build and run the browser smoke test, then the SDK → Rust compiler e2e (`CHROMIUM_PATH` can override `/usr/bin/chromium`)
- `pnpm test:compiler:e2e` — build the SDK and compiler, then compile a real browser capture through the Rust CLI
- `pnpm test:providers` — exercise shared provider configuration through the CLI and the relay's loopback routes
- `pnpm test:recipes` — exercise automatic Jira drafting, review, and publication against local fake AI/Jira endpoints
- `pnpm test:opencode` — exercise OpenCode routing against a fake authenticated CLI, fake AI, and a real relay
- `pnpm build:macos` — build the native menu bar app and bundled relay (macOS only)
- `pnpm verify:macos` — statically check the app on Linux, or build, test, bundle, and verify it on macOS
- `pnpm test:parakeet` — opt-in: run a real Parakeet transcription through `bundle` (see below)

The compiler CLI reads a `CompileInput` JSON object on stdin:

```sh
cargo run -p highlite-compiler -- compile --pretty < fixtures/capture.json
cargo run -p highlite-compiler -- scrawl --pretty < fixtures/capture.json
```

To produce the folder an agent reads, point `bundle` at an unpacked capture. It transcribes
narration, crops and annotates frames, writes the contact sheet, and prints the handoff
summary:

```sh
# English-first: NVIDIA Parakeet through parakeet.cpp
cargo run -p highlite-compiler -- bundle ./capture --out ./capture-bundle \
  --transcribe parakeet --parakeet-model ./tdt_ctc-110m-q8_0.gguf

# Or Whisper via whisper.cpp
cargo run -p highlite-compiler -- bundle ./capture --out ./capture-bundle \
  --transcribe whisper --model ~/.local/share/whisper/ggml-base.en.bin
```

The bundle contains `summary.md`, `report.json`, `contact-sheet.png`, `frames/frame-XX.png`,
`scrawl.json`, `bundle.json`, `analysis.json`, and `manifest.json`. Use
`--transcribe off` when the manifest already has a transcript. See the
[compiler README](crates/highlite-compiler/README.md) for backends and options.

### macOS setup

On macOS, the setup script installs missing Homebrew/Rust prerequisites (including
`cmake` for the relay's TLS stack), builds the SDK, compiler, and relay, downloads
`parakeet-cli` and an English Parakeet model, and optionally runs the real ASR e2e:

```sh
bash scripts/setup-macos.sh --install-prereqs --verify
```

Use `--model 0.6b` for the larger `tdt-0.6b-v2` model, `--skip-build` to reuse existing
builds, and `--force` to re-download the engine/model. Homebrew and the Xcode command
line tools must already be installed; the script prints the Homebrew command if it is
missing. Downloads are cached under `~/.cache/highlite/parakeet`.

### Parakeet e2e

`pnpm test:parakeet` runs a real Parakeet model through the whole pipeline:
capture manifest → `ffmpeg` → `parakeet-cli` → transcript alignment → cropped and
annotated frames → contact sheet. It needs a local binary and model:

```sh
export HIGHLITE_PARAKEET_BIN=/path/to/parakeet-cli
export HIGHLITE_PARAKEET_MODEL=/path/to/tdt_ctc-110m-q8_0.gguf
pnpm test:parakeet
```

The script downloads the small parakeet.cpp speech fixture on first use and caches it
under `~/.cache/highlite/asr/`. Set `HIGHLITE_ASR_AUDIO` to use your own WAV, or
`HIGHLITE_REQUIRE_ASR=1` to make missing configuration fail instead of skipping. This is
deliberately outside the default `pnpm check` and `pnpm test:e2e`; no model is required for
normal development.

## Embed

```ts
import { createHighlite } from '@highlite/sdk';

const capture = createHighlite({
  ui: 'floating',
  capture: { microphone: true, frames: 'prompt', interactions: true, formValues: false },
  privacy: { redactSelectors: ['[data-private]', 'input[type="password"]'] },
  onComplete: async (bundle) => {
    console.log(bundle.manifest, bundle.summary);
  },
});

// Call from a user gesture. Permissions are requested one at a time; the
// browser's share picker opens with the current tab preselected.
await capture.start();
capture.mark('Retention metric selected');
const bundle = await capture.stop();
await capture.export(); // Downloads a ZIP with manifest, summary, context and media.
await capture.destroy();
```

`capture.frames` defaults to `'prompt'`; use `'none'` to avoid requesting display capture or inject a `FrameProvider`. Permission denial is non-fatal, but the bundle will clearly report unavailable visual evidence. `ui: 'headless'` omits the toolbar and sends permission requests directly; with the floating UI each permission gets its own modal and browser prompt before recording begins. If microphone access was already granted for the origin, the microphone step is skipped and recording starts with audio as soon as the remaining steps are confirmed. A controller can record consecutive sessions by calling `start()` again after `stop()` or `cancel()`; each session gets a fresh id and its own timeline, annotations, targets, and files, while `export()` returns the most recently completed bundle. The generated IIFE is `packages/sdk/dist/highlite.iife.js` and exposes the explicit `window.Highlite` namespace.

### Form activity and report context

With `capture.interactions` enabled, Highlite records semantic form actions instead of raw keystrokes:

- text-like fields produce coalesced `input` events (one action per typing burst, plus a flush at stop),
- selects (including every selected option of a `<select multiple>`), checkboxes, and radios produce `change` events,
- form submissions produce `submit` events with the form label and submitter label,
- a submit-button click blocked by native validation is retained as a click instead of being lost,
- associated `<label>`, `aria-labelledby`, `aria-label`, and other accessible hints become target labels,
- private and hidden descendants are removed from labels and target excerpts.

Clicks on captured non-submit fields are suppressed so the action list does not duplicate them with a click plus an input/change. A submit click is held until submission either succeeds (only `submit` is kept) or is blocked (the click is kept). Field values are **excluded by default**; an action still records the field type, label, and whether text was entered. To include supported ordinary values, opt in explicitly:

```ts
createHighlite({ capture: { formValues: true } });
```

Even with opt-in, password, hidden, and file inputs, fields named or autocompleted like secrets (`current-password`, `new-password`, `one-time-code`, `cc-*`, token/API-key/OTP-like names), inputs inside `redactSelectors`, and inputs inside `disableSelectors` are excluded entirely. A sensitive-looking label such as “API token” keeps the action but omits its value. Highlite never reads values from neighbouring text, labels, or implicit form serialization.

At session start the SDK records a bounded `environment` context event (browser family and major version, coarse platform, viewport size), not a full user-agent fingerprint. App versions use the existing context channel, for example after `start()`:

```ts
capture.context('app.version', '1.4.2');
```

The compiler reports environment/context separately from user actions. See [the bug-report pipeline contract](docs/bug-report-pipeline.md) for `report.json`, evidence links, and generator limitations.

For a script-tag integration, serve that built file from your own static asset host:

```html
<script defer src="/assets/highlite.iife.js"></script>
<script>
  window.addEventListener('load', () => {
    window.Highlite.createHighlite({
      ui: 'floating',
      capture: { microphone: true, frames: 'prompt', interactions: true },
      onComplete: (bundle) => console.log('Capture ready', bundle),
    });
  });
</script>
```

The asset URL above is an example path, not a published CDN endpoint.

## Relay server

`crates/highlite-relay` accepts a session ZIP, compiles it with the canonical compiler,
and exposes the resulting bundle instead of requiring a browser download. It separates
ingest and read bearer tokens, checks optional `Host`/`Origin` allowlists, bounds upload
and extraction sizes, rejects unsafe ZIP paths, and limits compile concurrency.

```sh
cp crates/highlite-relay/relay.env.example relay.env
chmod 600 relay.env
# edit relay.env
pnpm relay -- --env-file ./relay.env
```

All settings live in the env file. `--env-file` can be repeated, process environment
variables override the file, and `--bind` / `--data-dir` remain as operational
overrides. Compiler behavior is env-backed too: keyframe budget and gaps, crop and
coverage selection, spoken cues, annotation burning, and contact-sheet output.

Point the SDK at the ingest endpoint:

```ts
const capture = createHighlite({
  relay: {
    endpoint: 'https://relay.example.com/v1/sessions',
    token: import.meta.env.VITE_HIGHLITE_INGEST_TOKEN,
  },
});
```

The uploaded ZIP is compiled synchronously. `POST /v1/sessions` returns the session
metadata; `GET /v1/sessions/{id}` returns status and summary; and
`GET /v1/sessions/{id}/bundle.zip` serves the compiled bundle. Read endpoints require
the read token and are intentionally not exposed to the browser. Set
`HIGHLITE_RELAY_WEBHOOK_URL` and `HIGHLITE_RELAY_WEBHOOK_SECRET` to send signed
`session.ready` / `session.failed` webhooks to a consumer, or poll the status endpoint
instead. See the [relay README](crates/highlite-relay/README.md) for payloads, signature
verification, and deployment details.

The demo reads `VITE_HIGHLITE_RELAY_URL` and `VITE_HIGHLITE_RELAY_TOKEN` from `.env`
(copy `.env.example`) and uploads automatically when they are set.

The relay serves no HTML UI and has no `--ui` flag or `HIGHLITE_RELAY_UI` setting. Startup
prints the listener address and data directory; it never prints a token or tokenized URL.
Review sessions through
the authenticated read routes, and run pipelines defined in `<data-dir>/pipelines.json` when
`HIGHLITE_RELAY_ALLOW_PIPELINES=true`; pipelines require a loopback bind and receive the
compiled bundle paths in their environment. See the
[relay README](crates/highlite-relay/README.md) for the pipeline format and run states,
CORS allowlists, and hosting guidance. The portal remains configuration-only and this
repository deploys neither the relay nor the portal. For an operator-run staging setup,
including a systemd relay unit, Caddy TLS proxy sample, isolation checklist, smoke test,
rollback, and backup guidance, see [the deployment runbook](docs/deployment.md) and
[`deploy/relay`](deploy/relay).

Configure shared AI provider connections with `pnpm relay providers connect <name>
--kind openai --model <model-id>` (hidden key prompt), or the relay's loopback provider
routes. OpenAI, Anthropic, and OpenAI-compatible/local endpoints are supported.
Credentials live in the OS user config folder, separate from sessions; use
`HIGHLITE_CONFIG_DIR` or `--config-dir` to override it. Connections can be listed,
updated, removed, and selected as the default without a relay restart. This currently
does not verify credentials at setup time. The Jira recipe uses these connections for
LLM requests. See
[provider setup and storage](crates/highlite-relay/README.md#ai-provider-connections).

Configure the first built-in flow through the relay's loopback HTTP routes or the native
macOS recipe editor: a custom prompt analyzes new
compiled sessions with the default AI provider and prepares a Jira Cloud issue. Choose
**Review first** to edit and approve each draft, or **Publish automatically** to create
issues without a review step. Sharing images with the AI provider and uploading selected
capture images to Jira are separate opt-ins; Jira credentials are stored in the same
private central config folder. See [the Jira recipe guide](docs/jira-recipe.md)
for setup, data sharing, and failure handling.

### Native macOS app and OpenCode routing

`apps/macos` is a Swift Package Manager menu bar app that supervises the relay and opens
its dashboard. It supports explicit still captures and, on macOS 15+, screen recordings;
still-capture review offers the browser's freehand, circle, arrow, and highlight
annotations in a bar at the bottom of the image, while screen recording shows the same
tools in a floating live bar over the selected window or display and adds captured
strokes as annotated keyframes in review; recording uses the macOS 15 system picker for
one window or display, never system audio, and adds microphone narration only after an
explicit opt-in. Saves go to the local relay without embedding a site; it requires macOS 14+ and
the macOS 15 SDK (Xcode 16+) to compile, plus Swift 5.9+ and Cargo. Build it with
`pnpm build:macos`; `pnpm verify:macos` runs static package checks on Linux and the full
Swift build/test plus bundle/signature verification on macOS. The bundle is ad-hoc signed,
**not notarized**, and builds for the host architecture only.

Relay read/ingest tokens are kept in Keychain, and the active values are written to the
private `0600` relay env file the child process requires. AI provider and Jira
credentials remain the relay's existing private plaintext config files, and OpenCode
authentication stays with the OpenCode CLI. The initial relay environment allowlists the
local demo origin (`http://localhost:5173`) for browser ingest. See
[the macOS app guide](docs/macos-app.md) for lifecycle, credentials, and limitations.

The `opencode` recipe routes fresh captures to existing OpenCode sessions. The relay
ranks eligible sessions from bounded metadata, creates a pending suggestion, and sends
nothing until you confirm the stored prompt preview. It never creates sessions and never
auto-submits. See [the OpenCode recipe guide](docs/opencode-recipe.md). Exercise it with
`pnpm test:opencode` (fake authenticated CLI, fake AI, real relay).

Run `pnpm dev` and open the demo to try the analytics walkthrough. Its local preview shows the exact manifest and summary assembled by the SDK; it does not upload captures.

## Keyboard shortcuts

A session starts in annotation mode so you can draw immediately. Switch back to normal page interaction with **Interact with page** or `Ctrl+V`.

While a Highlite session is recording, hold **Ctrl** (Control on macOS) and press one of these keys. Requiring Ctrl means ordinary typing never triggers a session action. Shortcuts are ignored inside inputs, textareas, selects, and contenteditable fields.

| Key      | Action                                                  |
| -------- | ------------------------------------------------------- |
| `Ctrl+V` | Interact with the page                                  |
| `Ctrl+F` | Freehand annotation                                     |
| `Ctrl+C` | Circle annotation                                       |
| `Ctrl+A` | Arrow annotation                                        |
| `Ctrl+H` | Highlight annotation                                    |
| `Ctrl+M` | Mark the current moment                                 |
| `Ctrl+D` | Discard the Highlite session (asks for confirmation)    |
| `Ctrl+S` | Stop and assemble the bundle                            |
| `Esc`    | Leave annotation mode or close the discard confirmation |

`Esc` does not require a modifier. Note that several Ctrl combinations overlap browser shortcuts (copy, select all, find, save, bookmark, history), which Highlite consumes while a session is recording; browser-reserved ones such as Ctrl+H History may never reach the page.

## Capture limitations

- Screenshots only exist when a user-approved frame provider supplies actual pixels. Ordinary page DOM APIs are not treated as screenshots.
- The built-in provider expects the current browser tab so annotation positions match the page viewport. Where the browser reports a window or screen selection, Highlite rejects it. Where available, Highlite preselects the current tab and hides monitor options; the user still confirms the share in the browser prompt. Browsers that do not report the selected surface, including Firefox, are accepted; Firefox window or display captures are cropped to the page viewport before saving still frames so annotations stay aligned.
- Captured pixels are **not automatically redacted**. Review the shared surface and avoid capturing sensitive content.
- Highlite does not record raw keystrokes or implicit form serialization. It records coalesced field activity; field values are omitted unless `capture.formValues` explicitly opts in, and sensitive fields are always excluded. Query strings are omitted from URLs unless explicitly enabled.
- Cross-origin iframes, closed shadow roots, and browser chrome are outside ordinary DOM inspection.
- The browser records narration audio; transcription happens in the compiler step. With the
  local whisper.cpp backend no capture data leaves the machine. A configured custom or hosted
  transcriber is responsible for its own network behavior.

Commit messages are checked against Conventional Commits, and the pre-commit hook runs `pnpm check`.
