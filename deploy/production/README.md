# Highlite production deployment

This is the record of the live installation. Read it before
looking for hosts, rebuilding artifacts, or planning a deployment. Update it after a
successful rollout. The [generic runbook](../../docs/deployment.md) has staging examples;
its placeholder names and relay configuration are not the production topology.

## Live targets

| Component                 | Target                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Portal and `/embed/v2.js` | Cloudflare Worker `highlite-portal` at `https://highlite-portal.kotarcreative.workers.dev`; no custom domain                   |
| Automation executor       | **Homebox**, user unit `highlite-automation-executor-local.service` at `127.0.0.1:8791`; server-to-server `POST /actions/run`  |
| Executor ingress          | Homebox user unit `highlite-automation-executor-tunnel.service`, a Cloudflare Quick Tunnel to `127.0.0.1:8791`                 |
| Convex                    | Production `useful-salamander-394`; use the paired public URLs in [`portal.env.example`](portal.env.example) for Worker builds |
| Capture processor         | **Homebox**, user unit `highlite-capture-processor-test.service`; this is the live service despite the `-test` suffix          |
| Processor ingress         | Homebox user unit `highlite-capture-test-tunnel.service`, a Cloudflare Quick Tunnel to `127.0.0.1:8789`                        |
| Landing trial compiler    | **Homebox**, user unit `highlite-landing-trial.service` bound to `127.0.0.1:8790`; same host as the processor                  |
| Landing trial ingress     | Homebox user unit `highlite-landing-trial-tunnel.service`, a Cloudflare Quick Tunnel to `127.0.0.1:8790`                       |

**Executor override (updated 2026-12-07):** production Convex dispatch points at a loopback
workerd instance exposed through a Quick Tunnel; see
[Guided Code Mode automations release](#guided-code-mode-automations-release--2026-12-07) and
[Local executor production trial](#local-executor-production-trial--2026-12-06). The new Convex
backend derives `POST /actions/run` from the recorded `.../run` base URL. The old Cloudflare
executor Worker is not compatible with the new Convex protocol and is not a rollback target
unless Convex is also rolled back.

The browser uploads raw captures directly to Convex. Homebox polls the production queue,
runs the canonical compiler and local Parakeet, and serves authenticated recording artifacts
to the Worker. The legacy relay is not in this path.

The portal does not ship a v1 embed or a relay Send path. Standalone desktop and SDK clients
still use the relay's `/v1/sessions` routes for raw capture ingest and compilation. The relay's
v2 ingest stores already-compiled bundles; it is not a drop-in replacement for those clients.

## Homebox operator notes

- Homebox is the `homebox.tail184250.ts.net` machine; when you are already on it, use
  `systemctl --user` locally. Its sshd is not enabled, and neither the unit nor its files need
  sudo. The unit reads `~/.local/share/highlite-capture-test/processor.env`; its runner is
  `run-processor.sh` and its binaries are under `processor-bin/` in the same directory. The old
  on-host staging note describes the installation before production credentials were configured.
  The unit description still says "local isolated staging": use the unit name, not that text.
- Keep that environment file private (mode `0600`). The handoff only records paths and
  setting names. Worker reader bindings are `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN`,
  `HIGHLITE_CAPTURE_ARTIFACT_TOKEN`, and `HIGHLITE_CAPTURE_ARTIFACT_ORG_ID`. Processor queue
  credentials and organization pins stay in their existing server-side environment stores;
  never copy values into Git.
- Parakeet uses the pinned CPU CLI **v0.6.1** and `tdt_ctc-110m-q8_0.gguf` from model revision
  `07a08a3a405d20c5434b9a1442f6e6cf571f57ad` (SHA-256
  `614feee3a990cf0e672b0314f4da0c80ae8da9094507f5ccb7c42e43b5fc5a12`). The binary and model
  are installed at `~/.cache/highlite/parakeet/`; the private env file names them. The current
  code always uses Parakeet for audio without an existing transcript, so the
  service environment no longer has a transcription mode setting.
- For a processor upgrade, back up the current binaries and private env off-repo, install
  the tested build, and restart **only** `highlite-capture-processor-test.service`. Check
  the running binary and unit state. Do not restart the tunnel as part of that rollout:
  Quick Tunnel URLs can change and the Worker pins its origin. The tunnel runner records
  the current origin in `~/.local/share/highlite-capture-test/tunnel-origin`; do not put
  the temporary URL in Git. The processor unit is manually started, restarts only on an
  explicit restart, and does not start after a reboot; the tunnel unit does start at boot.
- The landing trial compiler is separate from the processor. It lives in
  `~/.local/share/highlite-trial/` (`render.env`, `run-render.sh`, `run-tunnel.sh`,
  `bin/highlite-capture-render`, logs, and `tunnel-origin`), all mode `0600`/`0700`. Its
  only credential is the exact portal origin in `HIGHLITE_EPHEMERAL_PORTAL_ORIGIN`; it has
  no Convex, relay, queue, or artifact access and persists nothing. It is bounded to one
  concurrent compile, 50 MiB input, and a 180-second timeout. The public `...trycloudflare.com`
  URL is baked into the portal build through `VITE_HIGHLITE_TRIAL_ENDPOINT` in
  [`portal.env.example`](portal.env.example), so a trial-tunnel restart changes the URL and
  requires updating that tracked value and rebuilding the Worker. Both trial units are
  manual start (`systemctl --user start highlite-landing-trial.service
  highlite-landing-trial-tunnel.service`) and do not recover after a reboot without rotating
  the endpoint. The endpoint is an anonymous public compile surface; do not raise its bounds
  further without adding rate limiting. Never put the tunnel hostname in an untracked secret store or
  a different variable.

## Simplified automation editor — 2026-12-23

- **Commit:** `4c0261f`
  (`4c0261f1c9409c34f945a0f9549a59bb89856ce2`). The portal guided automation editor is simplified
  into three steps: **Name & prompt**, **Models & tools**, and **Generate, review & save**.
  Existing valid plans open directly on review, chat is available on demand, optional patch
  disclosure is shown, and save/enable actions remain visible. Docs were updated.
- **Portal Worker:** version `20b1da4e-e0b2-40c5-a8b4-fe29342a0e2d` at 100%, deployment
  `32140b01-6923-423a-a89f-9ef1ab236860`, message `portal 4c0261f1c940`. Previous rollback
  version: `05b0d484-6887-4b78-9919-75c990faca54` (deployment
  `65bf104c-e212-4be2-833c-3eefe8b75a58`, message `portal 8082a3ed3b45`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** no Convex, executor, capture processor, landing trial, tunnel,
  relay, schema, or secret changes.
- **Verification:** root `pnpm check` passed pre-commit; deploy-portal build, dry-run, and publish
  passed. Live `/` returned 307; `/workflows`, `/workflows/new`, and `/sign-in` returned 200; and
  `/embed/v2.js` returned 200 with the unchanged SHA-256 above. Authenticated live editor
  interaction was not verified.
- **Rollback:** roll the Worker back to version `05b0d484-6887-4b78-9919-75c990faca54`; no Convex,
  executor, capture processor, landing trial, tunnel, relay, schema, or secret rollback is needed.

## Session execution recovery — 2026-12-23

- **Cause:** Homebox rebooted at 03:49 CST. The boot-enabled capture Quick Tunnel restarted with
  a new origin, while the manual capture processor and automation executor units stayed stopped.
  The capture tunnel origin no longer matched Convex or the Worker artifact reader, and the Convex
  executor URL pointed at a retired Quick Tunnel. The manually started landing trial and its tunnel
  also remained stopped.
- **Recovery:** started `highlite-capture-processor-test.service`,
  `highlite-automation-executor-local.service`, and
  `highlite-automation-executor-tunnel.service`; the capture tunnel was already running. Updated
  production Convex `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` and
  `HIGHLITE_AUTOMATION_EXECUTOR_URL` (current executor origin plus `/run`) and updated the Worker
  secret `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` to the current capture origin. The Worker secret change
  produced version `74a8f4e3-da9b-4310-9c79-0d1efa28d305` at 100% (secret change); previous version:
  `233bc413-1866-4efb-aae4-86c701299b66` (`portal 58677db931ab`). No code, schema, token,
  organization pin, or build changed.
- **Verification:** All four session-pipeline units are active; processor and executor listen on
  `127.0.0.1:8789` and `127.0.0.1:8791`. Public capture origin returns `401` unauthenticated and
  `404` for an authenticated synthetic recording ID; public executor `POST /actions/run` returns
  `401`, `POST /run` returns `404`, and local `POST /actions/run` returns `401`. Convex environment
  values match both current tunnel origins. The portal returned `307` for `/` and `200` for
  `/sessions` and `/embed/v2.js`. New executor Quick Tunnel DNS propagation took several minutes
  before the public origin resolved.
- **Trial restore:** started `highlite-landing-trial.service` and
  `highlite-landing-trial-tunnel.service` and updated the tracked
  `VITE_HIGHLITE_TRIAL_ENDPOINT` in [`portal.env.example`](portal.env.example) to the new trial
  tunnel. Republished the Worker from commit `8082a3e` as version
  `05b0d484-6887-4b78-9919-75c990faca54` at 100%, deployment message `portal 8082a3ed3b45`;
  previous rollback version: `74a8f4e3-da9b-4310-9c79-0d1efa28d305` (capture origin secret change).
  The old pre-reboot trial endpoint no longer resolves.
- **Trial verification:** the public trial endpoint resolved after a short Quick Tunnel DNS delay;
  `GET /compile` returned `405`, allowed-origin preflight returned `204`, an unapproved origin
  returned `403`, and an allowed-origin malformed ZIP returned `400`. Live `/` returned `307` and
  `/sessions`, `/sign-in`, `/workflows/new`, `/embed/v2.js`, and `/embed/compiler-v2.wasm`
  returned `200`. `/embed/v2.js` SHA-256 is unchanged at
  `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`; the rebuilt
  `/embed/compiler-v2.wasm` SHA-256 is
  `45998e5b4be97aeaa24c5b840e00e4c6902edd427e1f04ba81e6bbf234dd96a0`.

## Interactive automation designer — 2026-12-21

- **Commit:** `12288f9`. The workflow editor adds an interactive conversational automation designer:
  clarification questions, a live partial outline/flowchart, iterative edits with undo, a Code Mode
  preview, and local simulation. Generated Convex bindings were refreshed separately in `58677db`.
- **Convex:** production `useful-salamander-394` was already deployed from `12288f9` with message
  `portal 12288f9 interactive automation designer`; it was not redeployed for this rollout. No
  schema, index, environment, secret, executor, processor, or trial changes.
- **Portal Worker:** version `233bc413-1866-4efb-aae4-86c701299b66` at 100%, deployment
  `9322cea5-cbce-499f-b27c-8d634e9753ce`, message `portal 58677db931ab`. Previous rollback version:
  `d6a52c58-6141-4809-9b71-969b73b09949` (deployment `cc76e57c-2420-445e-910b-d19864ec60b5`,
  message `portal 6c483fc71228`). Live `/embed/v2.js` SHA-256 remains
  `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **Verification:** Root `pnpm check` passed in the bindings commit hook, and the production deploy
  script passed build, dry run, and publish. Live `/` returned 307, `/workflows/new` and `/sign-in`
  returned 200, and `/embed/v2.js` returned 200 with the unchanged SHA-256 above. The Convex
  production deployment responded 200 and lists the `sessionAutomation.js:design` function. No
  browser interaction or live AI run was verified.
- **Rollback:** roll the Worker back to version `d6a52c58-6141-4809-9b71-969b73b09949`; no
  Convex, executor, processor, or trial rollback is needed.

## Session viewer polish — 2026-12-17

- **Commit:** `6c483fc`. Processed recording and session detail frames now render as padded cards
  with clearer caption/narration hierarchy, highlighted jump-to-frame targets with offset rings,
  and padded interaction-evidence rows with pill-style related-frame links. The recording header
  shows a selectable monospace session ID chip.
- **Portal Worker:** version `d6a52c58-6141-4809-9b71-969b73b09949` at 100%, deployment
  `cc76e57c-2420-445e-910b-d19864ec60b5`, message `portal 6c483fc71228`. Previous rollback
  version: `4d727666-3109-470d-b98b-938c83e365a0` (deployment
  `dae67afb-c655-4d88-bcfa-24b9af089d01`, message `portal f4d09fbb6eed`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** Convex remains at `ce69edf`, the automation executor is
  unchanged, and the capture processor and landing trial were not changed or restarted. No
  tunnel or secret changes.
- **Verification:** Root `pnpm check` passed before commit, and the production deploy script
  passed build, dry run, and publish. Live `/` returned 307, `/sessions` and `/sign-in` returned
  200, and `/embed/v2.js` returned 200 with the unchanged SHA-256 above.
- **Rollback:** roll the Worker back to version `4d727666-3109-470d-b98b-938c83e365a0`; no
  Convex, executor, processor, or trial rollback is needed.

## Team, integrations, and skeleton polish — 2026-12-16

- **Commit:** `f4d09fb`. Team members render as divided rows with pending invitations above them (the card is hidden when none are pending). Integrations shows full-width connection rows with **Add provider** and **Add MCP** dropdown buttons in the Connections header and removes the redundant available-connections catalog. All portal skeleton loaders now mirror their current page/row/card layouts.
- **Portal Worker:** version `4d727666-3109-470d-b98b-938c83e365a0` at 100%, deployment
  `dae67afb-c655-4d88-bcfa-24b9af089d01`, message `portal f4d09fbb6eed`. Previous rollback
  version: `4744bbb2-aa4f-4e68-baff-26ae4e5d6061` (deployment
  `3e27c367-b0ff-48f8-8357-078e9f47a093`, message `portal c23c22cef5c1`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** Convex remains at `ce69edf`, the automation executor is
  unchanged, and the capture processor and landing trial were not changed or restarted. No
  tunnel or secret changes.
- **Verification:** Root `pnpm check` passed before commit, and the production deploy script
  passed build, dry run, and publish. Live `/` returned 307, and `/sessions`, `/sign-in`,
  `/workspace`, and `/integrations` returned 200. `/embed/v2.js` returned 200 with the
  unchanged SHA-256 above.
- **Rollback:** roll the Worker back to version `4744bbb2-aa4f-4e68-baff-26ae4e5d6061`; no
  Convex, executor, processor, or trial rollback is needed.

## Site list rows and hidden keys — 2026-12-16

- **Commit:** `c23c22c`. The sites page renders registered sites as a divided row list instead of
  cards, hides publishable keys by default with icon-only reveal and copy buttons, and replaces
  the snippet preview/microphone checkbox with a single **Copy snippet** action whose issued
  snippet always includes `data-highlite-microphone="true"`.
- **Portal Worker:** version `4744bbb2-aa4f-4e68-baff-26ae4e5d6061` at 100%, deployment
  `3e27c367-b0ff-48f8-8357-078e9f47a093`, message `portal c23c22cef5c1`. Previous rollback
  version: `b93431ce-2872-4248-b416-a9283055704c` (deployment
  `3c3a4cf2-8b74-4978-a57e-60fc97a12fb3`, message `portal 3328127f1440`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** Convex remains at `ce69edf`, the automation executor is
  unchanged, and the capture processor and landing trial were not changed or restarted. No
  tunnel or secret changes.
- **Verification:** Root `pnpm check` passed before commit, and the production deploy script
  passed build, dry run, and publish (the `wasm32-unknown-unknown` target was available from the
  user rustup toolchain). Live `/` returned 307, and `/sessions` and `/sign-in` returned 200.
  `/embed/v2.js` returned 200 with the unchanged SHA-256 above.
- **Rollback:** roll the Worker back to version `b93431ce-2872-4248-b416-a9283055704c`; no
  Convex, executor, processor, or trial rollback is needed.

## Processed recording interaction evidence — 2026-12-16

- **Commit:** `3328127`. Session details now show processed recording interaction evidence.
- **Portal Worker:** version `b93431ce-2872-4248-b416-a9283055704c` at 100%, deployment
  `3c3a4cf2-8b74-4978-a57e-60fc97a12fb3`, message `portal 3328127f1440`. Previous rollback
  version: `3d1fdd9f-9125-4f00-9bab-272df4dc960f` (deployment
  `9caa0a09-4a28-4460-b5f5-7cf8870fa8b8`, message `portal ce69edfcfd2a`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** Convex remains at `ce69edf`, the automation executor is
  unchanged, and the capture processor and landing trial were not changed or restarted. No
  tunnel or secret changes.
- **Verification:** Root `pnpm check` passed before commit, and the production deploy script
  passed build, dry run, and publish. Live `/` returned 307, `/sessions` returned 200, and
  `/embed/v2.js` returned 200 with the unchanged SHA-256 above. The new route
  `/api/recordings/not-a-recording/interactions?workspace=test` returned `404
  {"error":"not_found"}` as JSON with `Cache-Control: no-store` and the hardened headers; for
  this malformed recording id that is the current reader admission response, confirming no
  auth or processor I/O occurred.
- **Rollback:** roll the Worker back to version
  `3d1fdd9f-9125-4f00-9bab-272df4dc960f`; no Convex, executor, processor, or trial rollback is
  needed.

## Automation save auto-enable — 2026-12-16

- **Commit:** `ce69edf`. The automation editor now places **Preview patch** inline with
  **Generate/Regenerate full plan**, removes the separate approval checkbox from the editor and
  detail page, and makes **Save & enable** save and immediately enable the new exact revision with
  the fresh server preview token. A failed enable preserves the saved revision and previous active
  revision with a visible error.
- **Convex:** production `useful-salamander-394` deployed from clean `ce69edf` with message
  `portal ce69edf auto-enable on save`. Schema validation passed with no indexes deleted. Since
  `3ac84a1`, the only Convex changes are updated error copy and a comment in
  `convex/sessionAutomation.ts`; no schema, index, cron, environment, secret, or executor change.
- **Portal Worker:** version `3d1fdd9f-9125-4f00-9bab-272df4dc960f` at 100%, deployment
  `9caa0a09-4a28-4460-b5f5-7cf8870fa8b8`, message `portal ce69edfcfd2a`. Previous rollback
  version: `18dd9715-d54f-42e5-8cf0-f83f52a9171f` (`portal dfa93622289d`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** The automation executor remains at `1a6004c`, and the capture
  processor and landing trial were not changed or restarted.
- **Verification:** Root `pnpm check` and the production dry run passed. Live `/` returned 307;
  `/workflows`, `/workflows/new`, `/sign-in`, `/sessions`, and `/embed/v2.js` returned 200.
- **Rollback:** roll the Worker back to `18dd9715-d54f-42e5-8cf0-f83f52a9171f`; redeploy Convex
  from `3ac84a1` if the old error copy must be restored. No executor, processor, or trial rollback
  is needed.

## Portal navigation and automation layout cleanup — 2026-12-16

- **Commit:** `dfa9362`. Removed duplicate back, new, and edit controls across automation,
  session, recording, and integration views; simplified the three-step automation editor to one
  card with shared footer actions; and unified page-heading spacing, action alignment, canvas
  framing, empty states, and responsive model selection.
- **Portal Worker:** version `18dd9715-d54f-42e5-8cf0-f83f52a9171f` at 100%, deployment
  `d48384b4-2e41-4552-9fb5-6dd6235d047c`, message `portal dfa93622289d`. Previous rollback
  version: `9cf7bdbc-e9cf-453e-8d63-ec602f3f7879` (`portal 3ac84a118920`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`.
- **No other deployment change:** Convex remains at `3ac84a1`, the automation executor remains
  at `1a6004c`, and the capture processor and landing trial were not changed or restarted.
- **Verification:** Root `pnpm check` and the production dry run passed. Live `/` returned 307;
  `/workflows`, `/workflows/new`, `/sign-in`, `/sessions`, and `/embed/v2.js` returned 200.
- **Rollback:** roll the Worker back to `9cf7bdbc-e9cf-453e-8d63-ec602f3f7879`; no Convex,
  executor, processor, or trial rollback is needed.

## Agent-only executor grant fix — 2026-12-16

- **Cause:** The latest `Ticket Creation` run failed with `executor_unavailable` before any model
  or tool call. Its approved plan is agent-only (one agent step plus a stop, with no MCP steps), so
  the signed tool grant legitimately carried `tools: []`. The executor's grant parser rejected an
  empty tool list and returned HTTP 400 before compiling or running the plan. Existing agent tests
  included an MCP step, so this path was not covered.
- **Commit:** `1a6004c`. Allow a zero-tool signed grant when the plan has no MCP steps while
  preserving the exact grant-to-MCP-step length and authority checks. Added protocol and CodeMode
  execution regression tests for agent-only plans.
- **Executor:** restarted only `highlite-automation-executor-local.service` from clean `1a6004c`;
  the tunnel was not restarted and its pinned origin is unchanged. Local and public
  `POST /actions/run` returned 401 unauthenticated. A signed agent-only probe with an empty grant
  returned HTTP 200 `stopped`/`inactive` from both local and public endpoints, confirming it now
  passes signature and input validation.
- **No other deployment change:** Convex remains at `3ac84a1` and the Portal Worker remains at
  version `9cf7bdbc-e9cf-453e-8d63-ec602f3f7879`. No schema, index, environment, secret, or tunnel
  change. The failed capture is not retried automatically; a new capture run can dispatch normally.
- **Verification:** Root `pnpm check`, executor typecheck, and all 25 executor tests passed.

## Provider and specific model selection — 2026-12-16

- **Commit:** `3ac84a1`. Generation and runtime choices now separate provider
  selection from specific model selection. Model choices include the provider catalog
  plus the connection's configured/custom model; both selected models are saved on the
  draft, bound into the exact enable approval, and the runtime model is pinned on the
  activation and used by the broker instead of a connection default. Legacy drafts without
  stored models keep falling back to the connection default.
- **Convex:** production `useful-salamander-394` deployed from clean `3ac84a1` with message
  `portal 3ac84a1 provider and specific model selection`. Schema validation passed with no
  indexes deleted and the function count is 69. Draft fields `model`, `judgeModelId`, and
  `judgeModel` are additive optional fields, and the model connection pin now carries an
  optional pinned `model`. No environment, secret, cron, executor, processor, or landing-trial
  change.
- **Portal Worker:** version `9cf7bdbc-e9cf-453e-8d63-ec602f3f7879` at 100%, deployment
  `e622a5c9-8bd7-42fa-aa9a-ee413337e215`, message `portal 3ac84a118920`. Previous rollback
  version: `19f32a0f-9a92-45db-aec4-f12dd22b3333` (`portal fb860973bd42`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb` and
  `/embed/compiler-v2.wasm` remains
  `a6644e6ba3e627f904bf2231a577d7f74764f2c90d6c6f7636955b1808509b6c`.
- **Verification:** Root `pnpm check` and the production dry run passed. Live `/` returned 307;
  `/sessions`, `/sign-in`, `/workflows`, `/workflows/new`, and both embed assets returned 200.
  Anonymous Convex broker and claim requests returned 401 with `Cache-Control: no-store`;
  upload without an allowed Origin returned 403 `no-store`. A signed-in production browser replay
  confirmed the Provider and Model selects for generation and runtime, including GPT-6.2 Sol and
  GPT-6 Luna options, and generated a plan with OpenAI runtime model GPT-6 Luna selected.
  The unsaved test draft was not persisted.
- **Rollback:** roll the Worker back to `19f32a0f-9a92-45db-aec4-f12dd22b3333`; redeploy Convex
  from `fb86097`. No executor restart or rollback is needed.

## Runtime model guidance for no-plan authoring — 2026-12-16

- **Cause:** Production `sessionAutomation:generate` logs for the “analyze the session and create
  a valid linear ticket … include any relevant screenshots” prompt showed four parse rejections at
  `repairAttempt` 0–3 and a final `invalid_workflow` error `A workflow needs at least one MCP or
  agent step.` The prompt was generated with **Runtime model** left **Off**. The authoring model
  therefore returned a deliberate single skipped stop, which the server misread as a malformed
  graph, retried three times, and surfaced as a generic unsupported-shape error. Replaying the
  same prompt in production with Runtime model set to OpenAI generated a valid bounded agent plan.
- **Commit:** `fb86097`. Recognize the authoring model's deliberate single skipped stop as a
  terminal `workflow_no_runnable_plan` result with no repair retries, surface the actionable error
  and Runtime-model guidance in the portal, log `judgeAvailable` and `stage: "no_plan"` on
  rejection, and update docs/tests.
- **Convex:** production `useful-salamander-394` deployed from clean `fb86097` with message
  `portal fb86097 runtime model guidance for no-plan drafts`. Schema validation passed with no
  indexes deleted and the function count is 69. No schema, index, cron, environment, secret, or
  executor change.
- **Portal Worker:** version `19f32a0f-9a92-45db-aec4-f12dd22b3333` at 100%, deployment
  `c4335775-b784-4f01-8067-44f901eaa99b`, message `portal fb860973bd42`. Previous rollback
  version: `847194c6-4e00-4580-8c89-f4e98f16c63d` (`portal b5e9f43b3639`). Live `/embed/v2.js`
  SHA-256 remains `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb` and
  `/embed/compiler-v2.wasm` remains
  `a6644e6ba3e627f904bf2231a577d7f74764f2c90d6c6f7636955b1808509b6c`.
- **Verification:** Root `pnpm check` and the production dry run passed. Live `/` returned 307;
  `/sessions`, `/sign-in`, `/workflows`, `/workflows/new`, and both embed assets returned 200.
  Anonymous Convex broker and claim requests returned 401 with `Cache-Control: no-store`; upload
  without an allowed Origin returned 403 `no-store`. A production browser replay with Runtime
  model Off confirmed one authoring call logged `stage: "no_plan"` with `judgeAvailable: false` and
  the portal showed the actionable Runtime-model error; with Runtime model OpenAI selected, the
  same prompt generated a valid bounded agent plan. Executor, capture processor, and landing-trial
  services were not changed or restarted.
- **Rollback:** roll the Worker back to `847194c6-4e00-4580-8c89-f4e98f16c63d`; redeploy Convex
  from `b5e9f43`. No executor restart or rollback is needed.

## Automation deletion and authoring repair turns — 2026-12-16

- **Commit:** `b5e9f43`. Automation detail pages add a confirmed admin **Delete** action that
  permanently removes the automation, its activations, and its run history; active or queued runs
  stop and the broker refuses further model or tool calls. Authoring and saved-plan patches now
  receive up to three bounded validation repair turns with the exact validation error, and
  `result_text` argument sources may reference earlier agent or read MCP step results.
- **Convex:** production `useful-salamander-394` deployed from clean `b5e9f43` with message
  `portal b5e9f43 automation deletion and authoring repair`. Schema validation passed with no
  indexes deleted and the function count is 69, including `sessionAutomation:remove` and the
  updated `validatePlan` result union. No schema, index, cron, environment, secret, or executor
  change.
- **Portal Worker:** version `847194c6-4e00-4580-8c89-f4e98f16c63d` at 100%, deployment
  `84bb128c-c266-41d4-8323-f758d679cdaf`, message `portal b5e9f43b3639`. Previous rollback
  version: `ad1dd71d-037c-4ab6-922d-2fc669b4a379` (`portal 644262186000`). Live `/embed/v2.js`
  SHA-256 is `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb` (unchanged).
  The rebuilt standalone `/embed/compiler-v2.wasm` SHA-256 is
  `a6644e6ba3e627f904bf2231a577d7f74764f2c90d6c6f7636955b1808509b6c`; the current portal embed
  does not request that asset.
- **Verification:** Root `pnpm check` and the production dry run passed. Live `/` returned 307;
  `/sessions`, `/sign-in`, `/workflows`, `/workflows/new`, `/embed/v2.js`, and
  `/embed/compiler-v2.wasm` returned 200. Anonymous Convex broker and claim requests returned
  401 with `Cache-Control: no-store`; upload without an allowed Origin returned 403 `no-store`.
  Convex environment names remain unchanged and the deployed function spec includes
  `sessionAutomation:remove`. Executor, capture processor, and landing-trial services were not
  changed or restarted. Signed-in deletion, repair-turn generation, and production captures were
  not exercised.
- **Rollback:** roll the Worker back to `ad1dd71d-037c-4ab6-922d-2fc669b4a379`; redeploy Convex
  from `6442621`. No executor restart or rollback is needed.

## Bounded agent steps — 2026-12-16

- **Commit:** `6442621`. Plans keep deterministic MCP steps compiled to Code Mode and add an
  explicit `agent` step: an exact approved MCP tool list plus instruction, bounded to 6 model
  turns and 8 total tool calls, with at most 4 agent steps per plan and agent write tools counted
  toward the existing 10-write budget. Agent tools are validated against live connection
  presets, each write tool is claimed once per run, uncertain writes never retry, and selected
  frames can be passed to MCP tools through broker-resolved `$frame:<index>:<part>` placeholders.
  Agent steps require disclosure marker version 4. Authoring/patch prompts, flow chart UI, run
  trace, validators, executor broker, docs, and tests were updated.
- **Executor:** restarted only `highlite-automation-executor-local.service` from `6442621`; the
  tunnel was not restarted and its pinned origin is unchanged. Local and public
  `POST /actions/run` returned `401` unauthenticated.
- **Convex:** production `useful-salamander-394` deployed from clean `6442621` with message
  `portal 6442621 bounded agent steps`. Schema validation passed with no indexes deleted and no
  table, index, cron, environment, or secret change.
- **Portal Worker:** version `ad1dd71d-037c-4ab6-922d-2fc669b4a379` at 100%, deployment
  `b0d80755-a411-49b4-a2fd-63ece29af4c5`, message `portal 644262186000`. Previous rollback
  version: `53b721a3-ac68-47f8-b255-c2e97ff4044c` (`portal b4ed0a9c17b4`). Live `/embed/v2.js`
  SHA-256 is `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb` and
  `/embed/compiler-v2.wasm` SHA-256 is
  `b0c48138d14255d6754d68f4eabeb8da0fe63358aa0aeb12bf4c53672451a577` (both unchanged).
- **Verification:** Root `pnpm check`, executor tests/typecheck/build check, and the production
  dry run passed. Live `/` returned 307; `/sessions`, `/sign-in`, `/workflows`,
  `/workflows/new`, and both embed assets returned 200. Anonymous Convex broker, queued-work,
  and claim routes returned 401 with `Cache-Control: no-store`; upload without an allowed Origin
  returned 403 `no-store`. Capture processor and landing-trial units stayed active and were not
  restarted. Signed-in generation, a live agent step with model/MCP calls, and a production
  capture were not exercised.
- **Rollback:** roll the Worker back to `53b721a3-ac68-47f8-b255-c2e97ff4044c`; redeploy Convex
  from `b4ed0a9` and restart only the local executor from the matching tree as a paired rollback.

## Annotation mark segmentation and frame guidance — 2026-12-15

- **Compiler:** `b4ed0a9` groups annotation strokes drawn within 1.2 s (up to six) into one mark and selects the last stroke's keyframe with all group strokes attached, so partial drawings are not emitted as separate frames. The untriggered startup snapshot is omitted when other frames exist, preventing a toolbar-only first frame from being selected.
- **Agent guidance:** the judge system prompt and `session_frame` tool now direct the model to inspect context and choose frames linked to the relevant action instead of defaulting to frame 1.
- **Convex:** production `useful-salamander-394` deployed from clean `b4ed0a9` with message `portal b4ed0a9 mark segmentation and judge frame guidance`; schema validation passed with no indexes deleted, function count stayed 68, and anonymous upload/broker routes returned `401` `no-store`.
- **Portal Worker:** version `53b721a3-ac68-47f8-b255-c2e97ff4044c` at 100%, deployment message `portal b4ed0a9c17b4`; previous version is `7016338c-9b4b-438a-9a5c-d9a7797ce2fe`. Live `/embed/v2.js` SHA-256 is `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`; updated `/embed/compiler-v2.wasm` SHA-256 is `b0c48138d14255d6754d68f4eabeb8da0fe63358aa0aeb12bf4c53672451a577`.
- **Homebox:** installed capture processor `81261a64cb06d7964741a023cf4e40c4a328e8dfb6afa90b0a5b012e30c5ef5d`, compiler `6666567ca5f63085f4460c8c246ae25bbefd97e288ba7a2681d140bd57d79d52`, and landing-trial renderer `8a087d9cbcc7c14ef7b82b48b1d86b4f987beabd26775e6b0febda452e00e9e3`; previous binaries are in `~/.local/share/highlite-capture-backups/rollout-20261215T220024/`. Restarted only the processor and landing-trial services; tunnels were not restarted. Root `pnpm check`, 14 compiler annotation tests, and active-service/401/preflight checks passed.

## Annotation toolbar and alignment fixes — 2026-12-15

- **Toolbar flash:** `b89072b` hides only the annotation canvas while a still frame is sampled, keeping the toolbar visible instead of masking the whole SDK host. Portal Worker version `75ab763d-63c2-48c1-8093-d1ac8663b270` at 100%, deployment message `portal b89072b33ae3`.
- **Alignment:** `5d22689` locates the page viewport inside Firefox/Zen window and display captures using Firefox screen geometry and scales the crop into capture pixels before saving stills. This follows Scrawl's target-frame normalization: annotations and compiler crops now share the captured viewport coordinate space instead of mapping onto browser chrome and sidebars. Covered by viewport-crop unit tests and a Firefox 157 capture with an 86 px chrome offset, cropped from 1280×806 to 1280×720.
- **Portal Worker:** version `7016338c-9b4b-438a-9a5c-d9a7797ce2fe` at 100%, deployment message `portal 5d22689a925a`; previous version is `75ab763d-63c2-48c1-8093-d1ac8663b270`. Live `/embed/v2.js` SHA-256 is `1e6204229395c072e290d8d257d940f2a5a1dfe3bf767b2986a377434e4691eb`. `pnpm check`, 137 SDK tests, and the v2 browser smoke passed. No Convex or Homebox changes were needed.

## Firefox capture start fix — 2026-12-15

- **Cause:** Firefox omits `displaySurface` from `MediaTrackSettings`. The SDK required it to equal `browser`, so starting a session in Firefox aborted immediately after the share picker.
- **Fix:** `1f98828` accepts an omitted `displaySurface` while continuing to reject reported window or screen selections. Added a regression test and verified a real Firefox 157 session start, mark, still-frame capture, and stop.
- **Portal Worker:** version `eabddfe4-1ad2-4190-9556-e0ca89886774` at 100%, deployment message `portal 1f98828b13c6`; previous version is `9d94a555-0a07-4e7f-a6cf-1b565956cc97`. Live `/embed/v2.js` SHA-256 is `fcfbfa32f163863a0077baedadbbb6a9b23e64746edfd3bbab397263f394748d`. No Convex or Homebox deployment changes were needed.

## Screenshot annotations and workflow controls — 2026-12-15

- **Source:** `a658fe2`, `188a7e9`, and `0d47fae`. Still captures hide the annotation canvas
  before sampling a fresh tab frame, the compiler keeps distinct annotation events separate and
  omits strokes from earlier frames, and the portal adds the workflow, capture-context, and
  reader changes. `0d47fae` refreshes the landing-trial endpoint in `portal.env.example`.
- **Convex:** production `useful-salamander-394` deployed with message
  `portal 188a7e9 backend updates`; schema validation passed with no indexes deleted. The deploy
  includes the Responses API judge runner, 50 MiB raw-capture limit, workflow controls, and
  capture-context functions. `7540d8d` records the regenerated `convex/_generated/api.d.ts`. The
  upload-work and automation-broker routes return `401` without credentials.
- **Portal Worker:** version `9d94a555-0a07-4e7f-a6cf-1b565956cc97` at 100%, deployment message
  `portal 0d47fae0bf4b`; previous version is `bc089a23-a288-4c49-bba8-532b4a7a6409`. Live
  `/embed/v2.js` SHA-256 is `56b832fb5caac1936635d485afc89317200cec0a83767881c6f7e6b5246898eb`
  and `/embed/compiler-v2.wasm` SHA-256 is
  `08535c73073ba752dbb30d26ff8b4b47a78a0ec23a05ef2c1156fa4b7889cef2`. `/` returns `307`;
  `/sessions`, `/sign-in`, `/admin`, `/workflows`, `/workflows/new`, and both embed assets
  return `200`; `/embed/v1.js` and `/v1.js` return `404`.
- **Homebox:** installed capture processor
  `3bce0f626fb753c4d918c117fe8ec34366359b39306a3d93417502e508da52e9`, processor compiler
  `0db686133b3b787315c4eaac51237fd863106cdfce28b66e4077ee8dce626ddf`, and landing-trial
  renderer `eee444e85cf5d3d8fca9510b8e67137bf13bd8357a00e027e388363e1be01191`, with the
  previous binaries and private configuration backed up at
  `~/.local/share/highlite-capture-backups/rollout-20261215T204546/`. Restarted the capture
  processor and automation executor without restarting their tunnels. Started the previously
  inactive landing trial and its tunnel using `https://carry-greatly-middle-barriers.trycloudflare.com/compile`.
- **Verification:** root `pnpm check`, executor tests/typecheck/build check, capture-processor
  tests, and both browser smoke tests passed. A synthetic request through the public landing
  trial returned one rendered PNG; an unapproved origin was rejected with `403`, and
  unauthenticated processor and executor requests returned `401`.

## Judge session context and screenshot attachments — 2026-12-15

- **Changes:** the capture processor now publishes bounded, sanitized `context.json` and serves
  `GET /recordings/{id}/context` alongside selected frame PNGs; judges receive broker-backed
  read-only `session_context` and `session_frame` tools (OpenAI Responses API for OpenAI judge
  tools; Anthropic image tool results for Claude); judge reasons support bounded multiline
  Markdown up to 8,000 characters; approved plans support `result_field` and `session_frame`
  argument sources resolved only in the Convex broker; disclosure marker v4 covers recorded
  interaction context and selected screenshots; plans with judges require v4. Embed copy,
  AGENTS/README/architecture docs, shared session-context fixture, authoring/patch prompts, and
  tests were updated. The production automation was patched through the browser to add
  `create_attachment` steps for frames 1 and 2 after `save_issue`, saving/enabling revision 10.
- **Convex:** production `useful-salamander-394` deployed from a release snapshot based on
  `1d0810e` with messages `portal judge session context rollout`, `portal judge screenshot
  attachments`, and `portal judge OpenAI responses tools`. Schema validation passed; no index,
  node deletion, or environment change. OpenAI judge tool calls use `POST /v1/responses`
  because `gpt-6.2-sol` rejects function tools on Chat Completions.
- **Capture processor (Homebox):** rebuilt and installed `highlite-capture-processor` SHA-256
  `4536268192567e6b39a9a2cc2542045f6d9c5f2f624e4757a899eca00cf0a0d2`; previous binary backed up
  at `~/.local/share/highlite-capture-backups/rollout-20261215T184245/`. Restarted only
  `highlite-capture-processor-test.service`; the tunnel was not restarted and its pinned origin
  is unchanged. Captures processed after the restart contain `context.json`.
- **Executor:** restarted only `highlite-automation-executor-local.service`; the tunnel was not
  restarted. Public `/actions/run` returned 401 unauthenticated.
- **Portal Worker:** final version `bc089a23-a288-4c49-bba8-532b4a7a6409` at 100%; the embed
  now sends disclosure marker `4`. Released from a clean working-tree snapshot based on `1d0810e`.
- **Verification:** root `pnpm check`, executor tests/typecheck/build check, and processor tests
  passed. A browser-driven upload of a synthetic capture built from the previous Vitruvi
  recording (disclosure 4, localhost:4200 site) was processed with `context.json`, then the
  enabled automation completed with 3 tool calls and created Linear issue **HIG-3**
  (`Saved view list does not open when clicking the Open view list button`) with a multiline
  Markdown description and two `create_attachment` successes (`frame-01.png` id
  `a8761981-e767-409b-8cad-5946f6fbafb8`, `frame-02.png` id
  `1543f932-a89f-4dba-9e8a-8ccc0e01a7b0`). The admin run detail showed the complete trace.
  Earlier two test attempts failed before the Responses API fix (OpenAI rejected Chat
  Completions function tools for `gpt-6.2-sol`); they remain as failed test rows. The synthetic
  capture `cap_2JvnXeTeiRF2csex4SuCYpml` was uploaded through the browser on the registered
  localhost site; no raw ZIP or artifact content was copied into Convex.

## Nullable schema patch fix — 2026-12-15

- **Cause:** saved-plan patch previews were rejected at the tool validation gate with
  `Argument project has a type this workflow cannot supply safely.` Linear's `save_issue`
  exposes nullable scalar properties such as `project` as a type list (`["string", "null"]`),
  while authoring validation only accepted a single scalar type.
- **Change:** authoring argument validation accepts nullable scalar type lists while continuing
  to reject object and array types; added a regression test using a Linear-like `project` schema.
- **Convex:** deployed to production `useful-salamander-394` with message
  `portal nullable scalar tool argument schema`. Schema validation passed; no schema, index,
  environment, Worker, or executor change.

## Automation run trace and judge fix release — 2026-12-15

- **Changes:** bounded per-run outcome metadata, MCP result text, and judge decision/reason
  trace stored on `sessionAutomationRuns` and shown in the expandable admin run list; judge
  payload omits `temperature`; the run list animates new live rows. AGENTS and portal docs now
  permit this expiring, normalized trace while excluding tool arguments, judge prompts, provider
  bodies, credentials, and logging.
- **Convex:** production `useful-salamander-394` deployed from a clean release snapshot based on
  `1d0810e` with message `portal automation run trace and judge temperature removal`. Schema
  validation passed; additive optional `pendingStepId`, `outcome`, and `trace` fields only.
- **Executor:** restarted only `highlite-automation-executor-local.service`; the tunnel was not
  restarted and its pinned origin is unchanged. Public `/actions/run` returned 401 unauthenticated.
- **Portal Worker:** `a3804f00-44e9-4ca0-af4a-87032a9fe4e6` at 100%, deployment message
  `portal 1b89d3d477f1`. Previous version: `7c774164-4198-4d01-89cf-9b55ba7b371e`. `/` returned
  307; `/workflows` and `/embed/v2.js` returned 200.
- **Verification:** the rerun used the current enabled activation and processed capture; it
  reached the executor and failed with outcome `tool_failed` at step `createissue`. The stored
  trace recorded the judge decision/reason and the MCP error text, which the admin detail view can
  now expand. No Linear issue was created. The earlier failed run predates trace storage.

## Automation executor recovery and rerun — 2026-12-15

- **Recovery:** started `highlite-automation-executor-local.service` and
  `highlite-automation-executor-tunnel.service` after their Dec 11 stop, then updated
  `HIGHLITE_AUTOMATION_EXECUTOR_URL` on production Convex `useful-salamander-394` to the
  current tunnel origin plus `/run`. The local executor listens on `127.0.0.1:8791`, and
  the public action route returned 401 unauthenticated. No Worker, Convex code, schema, or
  secret changed.
- **Rerun:** the named automation has no manual-retry UI or function, so one queued
  `sessionAutomationRuns` row was added for the existing processed capture and
  `sessionAutomationAction:run` was invoked explicitly. It reached the executor this time
  (`modelCalls: 1`, `toolCalls: 0`) but finished `failed` in the first judge step.
- **Failure evidence:** Convex logs show `POST /api/session-automation/broker` returning
  502 for the judge operation; the broker maps upstream model failure or invalid judge
  output to `provider_unavailable`. No per-run reason is stored or logged. The original
  failed run remains, and the rerun is a separate row.
- **Judge fix:** removed `temperature` from the automation judge payloads in
  `convex/sessionAutomationHttp.ts` and added a test assertion that the OpenAI judge request
  omits it. Portal tests and typecheck passed. Production Convex `useful-salamander-394` was
  deployed from a clean worktree based on `1d0810e` with message
  `portal judge temperature removal`; no schema, index, environment, Worker, or executor
  change.
- **Retry after fix:** a new queued run for the same capture reached the judge successfully
  (`modelCalls: 1`, `toolCalls: 0`) and finished `skipped`, meaning the judge chose the
  no-bug branch. No Linear call or external write was made.

## Capture processing recovery — 2026-12-15

- **Cause:** the Homebox host rebooted at 09:44. The manual-start processor unit stopped and
  did not restart; the boot-enabled capture tunnel restarted and received a new Quick Tunnel
  origin, leaving the pinned Convex and Worker artifact-reader origins stale.
- **Recovery:** started `highlite-capture-processor-test.service` at 14:36 without restarting
  the tunnel. Updated `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` on production Convex
  `useful-salamander-394` and the `highlite-portal` Worker to the current tunnel origin. The
  Worker secret change created version `7c774164-4198-4d01-89cf-9b55ba7b371e` at 100%,
  deployment message `Secret Change`; the previous version is
  `0078e5fe-4cae-4421-a737-617c3fe77bf0` (`portal 0e99ff29ba29`).
- **Verification:** the processor is active and listening on `127.0.0.1:8789`, the tunnel
  returned 401 to an unauthenticated request instead of 502, `/` returned 307, and no queue
  errors were logged after startup. No snippet or capture path changed; queued uploads remain
  eligible for processing without re-upload.

## Saved-plan patches and bounded MCP schemas — 2026-12-15

- **Commit:** `0e99ff29ba29`. Adds natural-language saved-plan patch previews in the Workflow
  editor and backend, together with the checked working-tree bounded MCP schema and prompt
  shortlist work recorded below. Patch requests load the latest normalized saved plan from a
  tenant-checked row, reject stale revisions, apply only bounded replace/insert/remove
  operations to the canonical-to-draft plan, and revalidate the result through the existing
  authoring and canonical gates. Preview neither saves nor enables a draft. No schema, index,
  cron, environment, secret, processor, executor, or relay changes.
- **Convex:** Deployed to `useful-salamander-394` with message
  `portal 0e99ff29ba29 saved-plan patches and bounded tool schemas`. Schema validation passed
  with no index deletions; the deployed function spec includes `savedPlanForAction`.
- **Portal Worker:** `0078e5fe-4cae-4421-a737-617c3fe77bf0` at 100%, deployment
  `a7502efd-dbba-402f-a4aa-c0c5c707bb6e`, message `portal 0e99ff29ba29`. Rollback version:
  `f822d2cd-bc8d-4e79-b666-7f7a48cd35db` (`portal 2424dc3cabbb`).
- **Verification:** Root `pnpm check`, the production dry run, and Convex schema validation
  passed. Live `/` returned 307; `/sessions`, `/sign-in`, `/admin`, `/workflows`,
  `/workflows/new`, `/embed/v2.js`, and `/embed/compiler-v2.wasm` returned 200.
  `/workflows/new` references the rebuilt `workflow-editor-page-uPkd0gNJ.js`; the embed hashes
  are unchanged (`v2.js` `f359c12f...`, WASM `4ba89c6b...`). Anonymous Convex
  `/api/capture-upload/work` and `/api/session-automation/broker` returned 401 with
  `Cache-Control: no-store`. Signed-in patch preview and live Linear calls remain for browser
  retest.

## Linear automation authoring verified — 2026-12-15

- **Convex:** Deployed the checked working tree based on `0c68e46` to `useful-salamander-394`
  with message `portal 0c68e46 + recording-only judgment grounding`. The planner receives a
  bounded shortlist of eligible metadata and can refine it with search. Its instructions now
  distinguish the recording input from optional context supplied by an earlier read step.
- **Verification:** Root `pnpm check`, the production dry run, and schema validation passed.
  Anonymous capture-work returned 401 with `Cache-Control: no-store`. In the signed-in portal,
  “When a recording shows a bug, create a Linear issue for the Air Sentry team” generated a plan
  that calls Linear `save_issue` only on the true branch. Saved revision 1 as an inactive draft,
  reloaded it to confirm persistence, then repeated generation in a fresh tab after the final
  deploy. Approval, Worker, and executor were unchanged. No recording was sent and no issue was posted.

## Bounded large MCP tool schemas — 2026-12-15

- **Convex:** Deployed the checked working tree based on `0c68e46` to `useful-salamander-394`
  with message `portal 0c68e46 + bounded large MCP schemas`. Authoring accepts tool metadata up
  to the 32 KiB MCP transport bound with a 36 KiB shortlist/search budget and keeps exact schemas
  for validation. Runtime grants conservatively strip only JSON Schema annotation keywords at
  schema nodes when needed to stay within the deployed executor's 8 KiB protocol bound and fail
  closed if a schema still cannot fit. Rejection diagnostics include safe counts and an official
  Linear `save_issue` inclusion boolean without logging arbitrary tool names, raw schemas, or
  model output.
- **Verification:** Root `pnpm check`, executor protocol/execution checks, the production dry run,
  and schema validation passed. No schema, index, cron, environment, or secret changes. The Worker
  and executor were not redeployed. Signed-in generation and live Linear calls remain for browser
  retest.

## Search-only automation authoring — 2026-12-14

- **Convex:** Deployed commit `1bc446b7b1b9` to `useful-salamander-394` with message
  `portal 1bc446b7b1b9 search-only authoring and MCP discovery`. The planner searches eligible
  tool metadata on demand. It does not receive the full catalog or invoke MCP tools while
  drafting. Exact plan approval and runtime tool permissions are unchanged.
- **Verification:** Root `pnpm check`, the production dry run, and schema validation passed.
  No schema, index, cron, environment, or secret changes. Anonymous capture-work returned 401
  with `Cache-Control: no-store`. The Worker and executor were not redeployed. Signed-in
  generation and live Linear calls were not tested.

## MCP tool discovery pagination — 2026-12-14

- **Convex:** Deployed the checked working tree based on `2424dc3` to `useful-salamander-394`
  with message `portal 2424dc3 + MCP tools/list pagination and full-access discovery beyond 20 tools`.
  MCP discovery follows pagination within bounded limits and no longer silently stops after 20
  workspace tools. Plan generation logs eligible read and write counts and oversized-schema counts
  on draft rejection without logging schemas or model output.
- **Verification:** Root `pnpm check`, production dry run, and schema validation passed. No
  schema, index, cron, environment, or secret changes. Formatting-only generated binding changes
  were restored to their pre-deploy bytes. Anonymous capture-work returned 401 with
  `Cache-Control: no-store`. The Worker and executor were not redeployed. Signed-in generation and
  live Linear calls were not tested.

## Workspace MCP automation permissions — 2026-12-14

- **Convex:** Deployed the checked working tree based on `2424dc3` to `useful-salamander-394`
  with message `portal 2424dc3 + MCP permission preset governs workflow authoring and broker, provider help`.
  Plan generation and execution now honor workspace MCP permission presets. Read-only excludes
  writes, legacy write permission excludes destructive calls, and Full access allows all
  eligible discovered tools. Exact plan approval and the existing disclosure remain unchanged.
- **Verification:** Root `pnpm check`, production dry run, and schema validation passed. No
  schema, index, cron, environment, or secret changes. Convex regenerated Better Auth bindings
  locally; the formatting-only changes were restored to their pre-deploy bytes. Anonymous
  capture-work returned 401 with `Cache-Control: no-store`. The Worker and executor were not
  redeployed. Signed-in generation and live Linear writes were not tested.

## Automation authoring prompt update — 2026-12-14

- **Convex:** Deployed the checked working tree based on `2424dc3`, including the previous
  authoring hotfix, to `useful-salamander-394` with message
  `portal 2424dc3 + workflow authoring prompt grounding for production`. The prompt directs
  the model to use relevant eligible MCP tools and end each path with a completed or skipped
  outcome. Tool eligibility and plan validation are unchanged.
- **Verification:** Root `pnpm check`, the production dry run, and schema validation passed.
  No schema, index, cron, environment, or secret changes. Anonymous capture-work returned 401
  with `Cache-Control: no-store`. Signed-in generation was not tested. The Worker and executor
  were not redeployed.

## OpenAI automation authoring hotfix — 2026-12-14

- **Convex:** Deployed the checked working tree based on `2424dc3` to `useful-salamander-394`
  with message `portal 2424dc3 + OpenAI authoring temperature removal and safe logs`.
  OpenAI authoring omits `temperature` and falls back to `gpt-6-luna` only when the connection
  has no configured model. Provider failures log the provider, configured/fallback model source,
  and HTTP status or timeout/transport category without logging request or response content.
- **Verification:** Root `pnpm check`, production dry run, and schema validation passed. No
  schema, index, cron, environment, or secret changes. Anonymous capture-work and automation
  broker requests still return 401 with `Cache-Control: no-store`. Signed-in generation was not
  tested. The Worker and executor were not redeployed.
- **Rollback:** Redeploy the previous Convex functions from `2424dc3` if needed.

## MCP connection permissions release — 2026-12-14

- **Release:** `2424dc3` removes the configurable change limit from workspace-added MCP
  connections and offers Read-only or Full access without widening legacy permissions.
  Root `pnpm check` and the production Worker dry run passed.
- **Convex:** deployed `portal 2424dc3cabbb` to `useful-salamander-394`. Schema validation
  passed; no schema, index, cron, environment, or secret changes.
- **Worker:** `f822d2cd-bc8d-4e79-b666-7f7a48cd35db` at 100%, message `portal 2424dc3cabbb`.
  `/integrations` and `/sign-in` returned 200, `/` returned 307, and anonymous Convex
  `/api/capture-upload/work` returned 401 with `Cache-Control: no-store`. No signed-in
  provider tests were run. The processor and executor were not redeployed.
- **Rollback:** the previous Worker version is `be68788c-0fe5-442f-b135-8545a41e3de6`.
  The previous Convex release was `579c531`; roll both back if restoring the old MCP form
  and validation together.

## Read gateway and compiler verification release — 2026-12-14

- **Release:** `579c531` on `main`, including the shared private reader, isolated gateway
  tests, strict WASM verification, GitHub Actions workflow, and Parakeet test fix. Both
  [CI jobs](https://github.com/kotarCreative/highlite/actions/runs/49345970328) and the
  production dry runs passed.
- **Convex:** deployed `portal 579c531` to `useful-salamander-394`. Schema validation passed;
  no table, index, or cron changes. Unauthenticated `GET /api/capture-upload/work` returned 401.
- **Homebox:** after a reboot the processor was inactive and its running tunnel had a new
  origin. Backed up binaries and private configuration to
  `~/.local/share/highlite-capture-backups/rollout-20261214T112008/`, replaced only
  `highlite-compiler` (SHA-256 `03ebad7b55300eec955a902b478d4d1f9862eb35d588de4e52897e51f7ffb219`),
  and started `highlite-capture-processor-test.service`. A synthetic unauthenticated recording
  read returned 401 locally and over the existing tunnel. Updated `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN`
  in Convex and the Worker to match the protected tunnel origin. The Worker origin update
  created version `98977e84-2927-46dc-ad87-95141a14df34` before the code release.
- **Landing trial:** started both manual units and committed the new public endpoint in
  `portal.env.example`. The exact portal origin received 204 on preflight; a wrong origin
  received 403. The deployed Sessions client references the new endpoint. The separate
  automation executor trial expired December 13; its two units remain inactive.
- **Worker:** `be68788c-0fe5-442f-b135-8545a41e3de6` at 100%, message `portal 579c5310d344`.
  `/` returned 307; `/sessions`, `/sign-in`, `/admin`, and both embed assets returned 200.
  The JS hash is unchanged. `/embed/compiler-v2.wasm` SHA-256 is
  `4ba89c6b9650f08420c101c2c85f97cfcff96aaad92318cb4b4af9282fe92b1c`. Anonymous synthetic
  recording and relay reads returned 403 and 401 respectively, both `no-store`. Signed-in
  playback, uploads, transcription, and automations were not exercised.
- **Rollback:** the previous Worker code is `98977e84-2927-46dc-ad87-95141a14df34`; its
  baked-in landing trial URL has expired. For a rollback retaining the trial, rebuild the
  previous code with the current public endpoint. Keep the live artifact origin on both
  readers. If needed, restore the backed-up compiler and restart only the processor, or
  redeploy the previous Convex functions from `f970ecd`.

## Architecture hardening release — 2026-12-12

- **Commits:** `5263774`..`f970ecd` (eight). Adds the durable processor claim/lease/retry
  lifecycle, SDK capture budgets with typed upload failures, one automation plan/approval gate,
  one MCP connection lifecycle owner, extracted SDK lifecycle/archive/delivery modules,
  versioned processor contract fixtures, domain-oriented Convex modules, and `docs/architecture.md`.
- **Convex:** production `useful-salamander-394` deployed from `f970ecd`, message
  `portal f970ecd`. A production dry run confirmed the target and no index deletion. The push is
  additive: claim/lease/attempt/retry fields and the persisted `retry` status on
  `captureUploads`; no table, index, cron, environment, or secret change. Schema validation
  completed. The push regenerated Better Auth bindings with formatting-only drift, which was
  reverted and not part of the release tree.
- **Capture processor (Homebox):** rebuilt from `f970ecd`; `highlite-capture-processor` SHA-256
  `520420191f4aef9233087937626b7863589a26e7ea566fd15450befd76d21868` and
  `highlite-compiler` SHA-256
  `ee87a570192ca4dbf4ed81bd9ca213c7276ef47d8f27a82b03bc7c8ab9a707fe`. Pre-release binaries were
  `6991d5856c741e75b5427d1e0642c04d71708f2ac40dccb61c88855d0088acae` and
  `290884c075e1f35eed2938708fa1c5deed3464a318d1eca99eae59644f4e8be3`; the off-repo backup is
  `~/.local/share/highlite-capture-backups/rollout-20261212T090348/`. The unit had been stopped
  since 2026-12-11 20:22; it was started on 2026-12-12 09:04:49 CST and listens on
  `127.0.0.1:8789`. `highlite-capture-test-tunnel.service` was not restarted, so the pinned
  origin is unchanged.
- **Portal Worker:** `4b8c6046-ae6b-4b18-a3ce-e414adb03b26` at 100%, message `portal f970ecd`.
  Rollback version: `80e76a9a-c72b-4f0e-ad52-26d59a684cc1` (`portal 2a904e55bda4`). No settings,
  secrets, bindings, domain, Convex variables, executor, or tunnel changed.
- **Roadmap order:** Convex first (the new claim/retry protocol), then the processor, then the
  Worker, as recorded in [`docs/architecture.md`](../../docs/architecture.md). The old processor's
  read-only `/work` path remains for a paired rollback only; do not run old and new processors
  concurrently against one organization.
- **Verification:** root `pnpm check` passed for every commit and the production dry run passed.
  Live `/` redirected to `/sessions` with 307; `/sessions`, `/sign-in`, `/admin`, `/workflows`,
  and `/integrations` returned 200. Live `/embed/v2.js` returned 200 with SHA-256
  `f359c12f043a8a1ac617575ff9520d2408ca6adc891803ab8f5be9013a55bde8` (the capture-budget
  warnings changed it); `/embed/compiler-v2.wasm` returned 200 unchanged at
  `6ea4b947460b38fb4ba844aa46579ce2a4a4967c2a3ddb56c772166240b9940c`. Unauthenticated
  `POST /api/capture-upload/claim` and `GET /api/capture-upload/work` returned 401. The processor
  is active and logs no queue errors.
- **Not exercised:** a real browser upload through claim, processing, and artifact read;
  ASR/transcription; retry exhaustion and lease recovery in production; signed-in portal,
  automation, and integration flows. No capture was uploaded and no automation ran.
- **Rollback:** restore the previous processor binaries from the backup and restart only
  `highlite-capture-processor-test.service`; roll the Worker back to
  `80e76a9a-c72b-4f0e-ad52-26d59a684cc1`; redeploy Convex from `c9e443e` only as part of that
  paired rollback. The additive schema is compatible with the older code.

## Landing animation release — 2026-12-11

- **Commit:** `2a904e55bda4`. The hero example now draws the annotation and arrow, reveals the
  narration, and slides in the generated bug report; a Replay button restarts the sequence, and
  switching automation examples animates the new outcome. All motion is disabled under
  `prefers-reduced-motion`.
- **Portal Worker:** `80e76a9a-c72b-4f0e-ad52-26d59a684cc1` at 100%, message
  `portal 2a904e55bda4`. Rollback version: `d57e1750-4e76-4dcd-8ee8-52a16a722d77`. No settings,
  secrets, Convex, processor, executor, relay, or tunnel changes.
- **Verification:** root `pnpm check` and the production dry run passed. Live `/sessions` rendered
  the new hero and a working Replay button; clicking it restarted all five figure CSS animations,
  which completed with the annotation, arrow, quote, and bug report visible. `/embed/v2.js`
  returned 200 unchanged (SHA-256
  `1d7ab8ca458e30d0b4607c35d25c0cc42f9b9caba7983290f2e887844ebace59`); the rebuilt
  `/embed/compiler-v2.wasm` matched the previous release SHA-256
  `bb972ad64713597772afbdc8f6f860874df0b13f7f00dc82c260db3fb6fd89d9`.

## Landing page outcome examples release — 2026-12-11

- **Commit:** `e31b2735751a`. The signed-out landing page now opens with a clearer hero and an
  annotated key-frame-to-bug-report example, moves the automation examples directly below the
  hero with a step-by-step guide outcome, separates the live trial into its own section beside
  the tools call to action, and describes key frames rather than a video walkthrough. The landing
  trial smoke selector follows the new `See examples` link.
- **Portal Worker:** `d57e1750-4e76-4dcd-8ee8-52a16a722d77` at 100%, message
  `portal e31b2735751a`. Rollback version: `374dd6ba-d579-4373-9741-8ec5a89cf0b7`. No settings,
  secrets, Convex, processor, executor, relay, or tunnel changes.
- **Toolchain note:** the build used the cached rustup toolchain at
  `~/.cache/highlite/wasm-toolchain/rustup/toolchains/1.98.1-x86_64-unknown-linux-gnu` because
  the system Arch Rust has no `wasm32-unknown-unknown` std. The packaged compiler was a real
  wasm build, not a JS-only fallback.
- **Verification:** root `pnpm check` and the production dry run passed. Live `/` redirected to
  `/sessions` with 307; the rendered signed-out page showed
  "Show it once. Automate the follow-up." and the "See examples" link. `/embed/v2.js` returned
  200 with SHA-256
  `1d7ab8ca458e30d0b4607c35d25c0cc42f9b9caba7983290f2e887844ebace59` (unchanged); the rebuilt
  `/embed/compiler-v2.wasm` returned 200 with SHA-256
  `bb972ad64713597772afbdc8f6f860874df0b13f7f00dc82c260db3fb6fd89d9`.

## Sessions list release — 2026-12-08

- **Commit:** `7eecf8f2f401`. Sessions now shows one full-width row per item instead of cards.
  The Processed recordings and Queued recordings subtitles were removed.
- **Portal Worker:** `374dd6ba-d579-4373-9741-8ec5a89cf0b7` at 100%, deployment
  `7508c12b-47eb-44c5-9aba-0a8faef0ae73`, message `portal 7eecf8f2f401`. Rollback version:
  `8b3efae9-f548-42b4-90f1-473b9a2fd94a`. No settings, secrets, or other services changed.
- **Verification:** Root checks and the production dry run passed. Live `/` redirected to
  `/sessions` with 307; `/sessions`, `/sign-in`, and all 16 assets referenced by `/sessions`
  returned 200. The live client bundles contain the new list markup without the removed
  subtitles. Both embed asset hashes were unchanged. The signed-in view was not exercised.

## Guided Code Mode automations release — 2026-12-07

- **Commit:** `cb415c7c9921`. Replaces prompt and reviewed-issue automation modes with named,
  tenant-scoped automations, a three-step guided editor, server-authored bounded workflow plans,
  and a Code Mode executor. Each run uses one approved plan with read/judgment/write budgets,
  digest-bound approval, and the existing isolated broker.
- **Convex:** production `useful-salamander-394` deployed from `cb415c7c9921`, message
  `portal cb415c7c9921`. A production dry run first confirmed the target and no index deletions.
  The push added the optional automation/plan fields and four indexes:
  `sessionAutomationActivations.by_automation`,
  `sessionAutomationRuns.by_capture_automation`,
  `sessionAutomationRuns.by_automation_created`, and
  `sessionAutomations.by_workspace_created`. Schema validation completed; no table was added or
  removed, and no data, env, secret, cron, or configuration change was made. The CLI reports no
  `convex/tsconfig.json` and
  skips its internal typecheck; the committed tree passed root `pnpm check`, including portal
  typecheck and both test suites. The deploy used `--typecheck disable` for that CLI limitation.
- **Automation executor:** the Cloudflare Worker remains undeployable because this account is not
  on Workers Paid and Dynamic Workers are rejected. The existing Homebox executor was restarted
  from `cb415c7c9921` at `2026-12-07 21:43:39 CST`; it now serves only `POST /actions/run` and
  returns `404` for the retired `/run` path. `highlite-automation-executor-tunnel.service` was not
  restarted, so the public origin remains
  `https://campbell-estimate-hydraulic-peter.trycloudflare.com` and the production Convex
  `HIGHLITE_AUTOMATION_EXECUTOR_URL` remains `https://campbell-estimate-hydraulic-peter.trycloudflare.com/run`.
  Do not change that setting to `/actions/run`; the backend derives the action path. The trial
  still expires **2026-12-13**, has no SLA, and both units are manual start.
- **Portal Worker:** `8b3efae9-f548-42b4-90f1-473b9a2fd94a` at 100%, deployment
  `ecb97c06-c527-417b-9dfe-9af625db2f80`, message `portal cb415c7c9921`. Rollback version:
  `dc789e54-d73d-4229-a347-bdeaba248851` (`portal 062ea743f71f`). The release script preserved
  the existing Worker variables; the three `HIGHLITE_CAPTURE_ARTIFACT_*` secret names were
  unchanged. No secret values were read or changed.
- **Verification:** Root checks, the executor build check, executor tests (21/21), and the portal
  production dry run passed before publishing. Live `/` redirected to `/sessions` with 307;
  `/sessions`, `/sign-in`, `/sign-up`, `/workflows`, `/workflows/new`, `/admin`, and
  `/integrations` returned 200, and all 16 assets referenced by `/sessions` returned 200. The
  live `/embed/v2.js` SHA-256 is
  `1d7ab8ca458e30d0b4607c35d25c0cc42f9b9caba7983290f2e887844ebace59`; the standalone
  `/embed/compiler-v2.wasm` SHA-256 is
  `6ea4b947460b38fb4ba844aa46579ce2a4a4967c2a3ddb56c772166240b9940c`. The recorded
  release script rebuilt the wasm with the existing local wasm32 toolchain cache.
  On the public executor origin, `/run` returned 404, `GET /actions/run` returned 405, and
  unauthenticated `POST /actions/run` returned 401. The unauthenticated Convex broker returned 401. Production still has zero automations, activations, and runs.
- **Rollback:** roll the portal Worker back to `dc789e54-d73d-4229-a347-bdeaba248851`; redeploy
  Convex from `062ea74` if the backend must be reverted (the additive schema remains compatible);
  restart the Homebox executor from the previous tree only as part of that paired rollback.
  Removing only `HIGHLITE_AUTOMATION_EXECUTOR_URL` is the immediate dispatch/broker kill switch.
- **Not exercised:** signed-in portal flows, plan generation with a real provider, live MCP calls,
  a real automation run, and any capture upload or external write.

## Portal layout and workspace management release — 2026-12-07

- **Commit:** `062ea743f71f`. Centers sign-in and account creation, caps portal content width,
  moves Sites, Team, and Integrations into the account menu, adds provider-specific model
  suggestions, and moves site registration and additional workspace creation into dialogs.
- **Convex:** `useful-salamander-394` deployed from the same commit to serve the model suggestions.
  The schema validated; no schema, index, or configuration changed.
- **Portal Worker:** `dc789e54-d73d-4229-a347-bdeaba248851` at 100%, message `portal 062ea743f71f`.
  Rollback version: `1d46175f-f0d5-4d7e-b4f1-09f68928ba72`. No other service was deployed.
- **Verification:** Root `pnpm check` and both production dry runs passed. Live `/` redirected
  to `/sessions` with 307; `/sessions`, `/sign-in`, `/sign-up`, and the assets referenced by
  `/sessions` returned 200. Both embed asset hashes were unchanged. Signed-in flows and
  production writes were not exercised.

## Signed-out trial recorder refresh fix — 2026-12-07

- **Commit:** `a8dedcd`. A focus-triggered session read no longer replaces the mounted
  signed-out landing with a transient loading shell. The recorder, and any capture in progress,
  stay mounted until the read resolves; a signed-in result still leaves the public landing.
  No Convex, executor, Homebox, binding, secret, route, or service changed.
- **Portal Worker:** `1d46175f-f0d5-4d7e-b4f1-09f68928ba72` at 100%, deployment
  `9fc0b26b-22a8-4228-8b6d-04c7d388781d`, message `portal a8dedcd25a66`. Rollback version:
  `72872185-0e03-4412-9344-f249f96837a6`. The `/embed/v2.js` and `/embed/compiler-v2.wasm`
  hashes were unchanged from the previous release.
- **Verification:** Root checks passed before commit, the pre-commit hook reran them, and the
  production dry run passed. The release was published from clean `a8dedcd`. Live signed-out
  Chromium with synthetic display media started the trial recorder, held the focus-triggered
  `/api/auth/get-session` read open, and confirmed the same recorder stayed mounted while the
  read was pending and after it returned `200 null`. Discard completed without any POST; no
  capture was uploaded. `/` redirected to `/sessions` with 307 and `/sessions` returned 200.

## Homepage trial and highlighter release — 2026-12-07

- **Commit:** `8c01187`. The signed-out homepage uses the floating Highlite recorder with
  optional microphone narration and a temporary results dialog. The separate page highlighter
  starts after a half-second hold on non-interactive content, stops on release, and fades after
  three seconds.
- **Portal Worker:** `72872185-0e03-4412-9344-f249f96837a6` at 100%. Rollback version:
  `5bc3a09c-0214-4a40-9bfe-6df311c51acb`. Convex, the executor, and Homebox services were not
  changed. The `/embed/v2.js` hash was unchanged.
- **Verification:** Root checks and the Worker dry run passed. On the live signed-out page,
  Chromium verified the floating launcher and hold, draw, release, and fade gesture. The trial
  endpoint returned 204 to the exact-origin preflight. No capture was started or sent in
  production.

## Local executor production trial — 2026-12-06

- **Commit:** `f37a75c`. This is the reviewed CodeMode issue-creation release. The Convex
  backend and portal were published from that exact clean tree. No app routing, billing plan,
  or deployment target changed.
- **Convex:** production `useful-salamander-394` deployed from `f37a75c`. No schema, index,
  cron, or unrelated variable changed. The deploy regenerated Better Auth client bindings; the
  generator's formatting-only diff was not included in the release tree.
- **Portal Worker:** `5bc3a09c-0214-4a40-9bfe-6df311c51acb` at 100%. Previous version for
  rollback: `dfbd34fe-08dc-4ae0-b682-5df2d4f85fea` (`988c55e`). No Worker secret, binding,
  domain, or capture path changed; the release script preserved dashboard settings.
- **Automation executor:** the Cloudflare Worker could not be redeployed because this account
  is not on a Workers Paid plan and Dynamic Workers rejected the upload (`code: 10195`). No
  plan or billing change was made. Instead, the existing production executor key was reused
  and the real committed executor is served locally by Miniflare/workerd on Homebox at
  `127.0.0.1:8791`, exposed through a Cloudflare Quick Tunnel at
  `https://campbell-estimate-hydraulic-peter.trycloudflare.com`. Both `POST /run` and
  `POST /actions/run` share that single origin; no code or route changed. Production Convex
  `HIGHLITE_AUTOMATION_EXECUTOR_URL` is set to
  `https://campbell-estimate-hydraulic-peter.trycloudflare.com/run`.
  - Rollback URL (the previously deployed public Worker):
    `https://highlite-automation-executor.kotarcreative.workers.dev/run`.
  - Temporary user units, manual start only: `highlite-automation-executor-local.service` and
    `highlite-automation-executor-tunnel.service`. Configuration is the protected
    `~/.local/share/highlite-automation-executor-local/executor.env` (mode `0600`); the key is
    not recorded here.
  - Treat the tunnel as expiring **2026-12-13**. Stop the units and restore the rollback URL
    to end the trial. A tunnel restart changes the hostname and requires updating the Convex
    URL.
- **Verification:** local `automation-executor` tests passed (49/49), and both the `/run` and
  `/actions/run` Miniflare smokes passed against a loopback synthetic broker, including the
  reviewed one-write action; no live model, MCP, or issue call was made. On the public tunnel,
  `GET /run` and `GET /actions/run` returned 405, wrong-or-missing bearer returned 401,
  well-formed bearer requests with malformed bodies returned 400, and unknown paths plus
  inspector probes returned 404. The old executor returned 405/401 as the rollback target. `/`
  redirected to `/sessions` with 307; `/sessions`, `/sign-in`, `/admin`, `/integrations`, and
  `/workflows` returned 200. The unauthenticated Convex broker returned 401. The live
  `/embed/v2.js` SHA-256 is
  `1d7ab8ca458e30d0b4607c35d25c0cc42f9b9caba7983290f2e887844ebace59`; the standalone
  `/embed/compiler-v2.wasm` SHA-256 is
  `9de3c4d737a4c6029ae3e779de33007728517116ecdea190cffac047cad6aa6c`.
- **Not exercised:** signed-in portal flows, a real automation dispatch, a live model turn, a
  live MCP call, and any issue creation. Production data was not uploaded and no automation is
  enabled by this change.
- **Exposure:** the Quick Tunnel is anonymous and public, but only the two
  bearer-authenticated POST routes answer; there is no inspector or dev proxy on the tunneled
  port. The local executor has no SLA.

## Landing trial release — 2026-12-06

- **Commit:** `988c55e`. This release replaces the simulated landing demo with the real SDK
  trial. A visitor starts a recording, annotates the real page, optionally narrates, and
  deliberately chooses **Stop & process**. The raw source goes directly to a new ephemeral
  compiler that returns selected frames and a transcript in the same page, which discards
  them in memory. No workspace, Convex capture, relay, queue, or artifact read is involved.
  It also adds the bounded `highlite-capture-render` service, the shared processor pipeline,
  and the opt-in `test:landing-trial` smoke.
- **Portal Worker:** `dfbd34fe-08dc-4ae0-b682-5df2d4f85fea` at 100%. Previous version for
  rollback: `d3eb3582-c4de-4ca3-b94a-e23aeefefa68`.
- **Convex:** unchanged. Production `useful-salamander-394` remains deployed from `b0b1b00`.
  The executor and the existing Homebox processor/tunnel are unchanged.
- **New Homebox services:** `highlite-landing-trial.service` (loopback `127.0.0.1:8790`,
  exact-origin CORS for the Worker, no credentials or persistence) and
  `highlite-landing-trial-tunnel.service`. The public endpoint is recorded as
  `VITE_HIGHLITE_TRIAL_ENDPOINT` in [`portal.env.example`](portal.env.example) and baked into
  the Worker. Both units are manual-start. A restart of the trial tunnel changes the URL and
  requires rebuilding the Worker; a host reboot stops the trial until both units restart and
  the Worker is rebuilt.
- **Verification:** `/` redirected to `/sessions` with a 307; `/sessions`, `/sign-in`, and
  `/marker-cursor.svg` returned 200. The deployed workspace asset contains the trial endpoint.
  The public endpoint answered `OPTIONS` with 204 and the exact Worker origin, and rejected a
  wrong origin with 403. A production browser run with synthetic media started the trial,
  drew an annotation, clicked a landing control, sent exactly one 176,360-byte raw ZIP with no
  `Authorization` header, rendered two real PNG frames and an empty microphone-off transcript,
  and discarded the review without a second POST. `/embed/v2.js` behavior is unchanged.
  Signed-in workspace flows and microphone transcription were not exercised in production.
- **Exposure:** the compiler route is anonymous and admits Origin-less server-to-server
  callers; CORS is not an authorization boundary. Its single concurrent slot, 12 MiB request
  bound, 180-second timeout, and origin allowlist limit accidental load but do not rate-limit
  deliberate abuse.

- **Commit:** `5b533d7`. This Worker-only release replaces the signed-out landing page with an
  interactive annotated-recording demo and a worked custom-automation example. It moves the page
  into `src/features/landing/`, adds the marker surface and cursor, and updates the portal testing
  notes. Copy stays general across bug reports, feature requests, walkthroughs, and validation.
- **Portal Worker:** `d3eb3582-c4de-4ca3-b94a-e23aeefefa68` at 100%. Previous version for
  rollback: `9f3aa15f-e78a-40ac-aafc-a7e40c85a5ad`.
- **Convex:** unchanged. Production `useful-salamander-394` remains deployed from `b0b1b00`.
  Executor and Homebox services unchanged. No Worker secret, binding, domain, or Convex variable
  changed.
- **Verification:** `/` redirected to `/sessions` with a 307; `/sessions` and `/sign-in` returned 200. A signed-out browser render showed the new headline, the dashboard recording demo, and all
  three automation examples, with no horizontal overflow or console errors. `/marker-cursor.svg`
  returned 200. `/embed/v2.js` and `/embed/compiler-v2.wasm` matched their previous SHA-256
  values. The signed-in workspace was not exercised.

## MCP permissions and OAuth release — 2026-12-04

- **Commits:** `b0b1b00` plus the generated Convex API sync `034f7c4`. This release adds
  Read-only / Read and write / Admin MCP presets, per-connection change limits, a ten-call
  automation ceiling, and a new **OAuth MCP server** connection type using OAuth client
  credentials.
- **Portal Worker:** `9f3aa15f-e78a-40ac-aafc-a7e40c85a5ad` at 100%. Previous version for
  rollback: `ef37049e-5582-4a87-9544-10b198f49f84`.
- **Automation executor:** `3a2cde9d-b06a-4b72-bfb7-d79c7fba2bd9` at 100%. Previous version
  for rollback: `0239add9-505a-4c00-ad41-7c68d7882356`. The regenerated sandbox bundle includes
  the ten-tool-call ceiling.
- **Convex:** `useful-salamander-394` deployed from `b0b1b00`. The schema adds optional
  `toolModes`, `writeCounts`, `pendingConnectionId`, and encrypted `oauthTokens` run fields. No
  index, cron, environment, or variable change. OAuth access tokens are minted per run with the
  existing integration secret key and cleared with the run.
- **Operator note:** existing custom-MCP automations must be re-saved and enabled because the
  activation pin now includes the permission preset and change limit. OAuth MCP servers need an
  exact token endpoint, client ID, client secret, and optional scope/resource.
- **Verification:** `/` redirected to `/sessions` with a 307; `/sessions`, `/integrations`,
  `/admin`, `/workflows`, and `/sign-in` returned 200, as did the new
  `/assets/integrations-Dp48i9K0.js` asset. The executor rejected an unauthenticated `/run` with 401. The production Convex `integrations:overview` query rejected an unauthenticated request
  as expected. `/embed/v2.js` and `/embed/compiler-v2.wasm` matched their previous SHA-256
  values.
- A signed-in OAuth client-credentials exchange and tool call were not exercised in production.

## Integrations modal release — 2026-12-04

- **Commit:** `ed95bb7`. This Worker-only release moves the Integrations model and MCP
  connect/edit forms into a modal and removes the header icon and provider-documentation link.
- **Portal Worker:** `ef37049e-5582-4a87-9544-10b198f49f84` at 100%. Previous version for
  rollback: `2b9d406a-3b03-4adf-859f-169414f2f1a9`.
- **Convex:** unchanged. Production `useful-salamander-394` remains deployed from `07fecac`.
- **Verification:** `/` redirected to `/sessions` with a 307; `/sessions`, `/integrations`,
  `/admin`, `/workflows`, and `/sign-in` returned 200, as did the new
  `/assets/integrations-DlV1A0Fj.js` asset. The live `/embed/v2.js` SHA-256 is unchanged at
  `4047eca89e137ca564a2d2e74bb5502d34b8f75d248ef7322e1f193fd7771af8`. Signed-in modal
  creation and editing were not exercised in production.

## Integrations refresh release — 2026-12-04

- **Commit:** `07fecac`. This release reworked the Integrations page into row-based
  connections with the available catalog on the right, moved connection actions into a
  three-dot menu, and allowed multiple workspace custom MCP servers.
- **Portal Worker:** `2b9d406a-3b03-4adf-859f-169414f2f1a9` at 100%. Previous version for
  rollback: `fc515c8f-1aeb-461e-a492-aa61416c6d4c`.
- **Convex:** `useful-salamander-394` deployed from `07fecac`. The provider catalog now
  exposes `allowMultiple`, and only custom MCP connections skip the duplicate-provider check.
  No schema, index, cron, environment, or variable change.
- **Verification:** `/` redirected to `/sessions` with a 307; `/sessions`, `/integrations`,
  `/admin`, `/workflows`, and `/sign-in` returned 200, as did the new
  `/assets/integrations-1sbxN_Cx.js` asset. The production Convex `integrations:overview`
  query rejected an unauthenticated request with the expected `unauthenticated` error. The
  live `/embed/v2.js` SHA-256 is
  `4047eca89e137ca564a2d2e74bb5502d34b8f75d248ef7322e1f193fd7771af8`; the separate
  `/embed/compiler-v2.wasm` SHA-256 is
  `bb972ad64713597772afbdc8f6f860874df0b13f7f00dc82c260db3fb6fd89d9`. The current embed
  does not load the compiler asset. Signed-in connection creation, editing, and the
  three-dot menu were not exercised in production.

## Portal UI refresh — 2026-12-03

- **Portal Worker:** `fc515c8f-1aeb-461e-a492-aa61416c6d4c` at 100%. Previous version for
  rollback: `db2a7990-c480-4aea-afaf-f5ff152b7ced`.
- Built from `5908a8f` plus working-tree portal UI changes using the recorded production Convex
  URL pair. No Worker settings, secrets, domains, Convex code, executor, or Homebox services changed.
- The Wrangler dry run passed. `/` redirected to `/sessions`; `/sessions`, `/sign-in`, `/admin`,
  `/workspace`, `/integrations`, `/workflows`, and the new layout assets returned 200. The live
  embed script and compiler WASM matched the previous release byte-for-byte. Signed-in flows were
  not exercised in production.

## Admin MCP servers release — 2026-12-02

- **Commit:** `6d7387ab`. This is the first release deployed from a committed tree; the two
  earlier entries were built from an uncommitted working tree.
- **Portal Worker:** `db2a7990-c480-4aea-afaf-f5ff152b7ced` at 100%. Previous version for
  rollback: `273d0d83-c733-4156-9140-fae6999c453a`.
- **Convex:** `useful-salamander-394` deployed from `6d7387ab`. No schema, index, cron, or
  environment change; no new variable. The automation tables remain empty.
- **Executor:** unchanged at `0239add9-505a-4c00-ad41-7c68d7882356`.
- Workspace admins can now add an MCP server by HTTPS URL and bearer token (`mcp_custom`).
  Servers default to read-only tools; enabling writes still allows at most one automatic call
  per run, which is never retried. The operator catalog remains for pinned endpoints. Portal
  copy was reduced to labels and short errors.
- **Verification:** `/`, `/sessions`, `/workflows`, `/integrations`, and `/admin` returned
  their expected status; the broker returned 401 unauthenticated and 400 for authorized
  malformed input; the executor returned 401 unauthenticated. `/embed/v2.js` and
  `compiler-v2.wasm` hashes are unchanged from the previous release. No automation was
  activated and no model or tool call was made.
- Built at HEAD with `apps/portal/.env.local` moved aside so only
  `deploy/production/portal.env.example` supplied the Convex anchors.

## Session Automations release — 2026-12-02

- **Portal Worker:** `273d0d83-c733-4156-9140-fae6999c453a` at 100%. Roll back the portal
  to `da4ca4cc-ca82-4937-b971-71abf311726c` if needed. The Automations page keeps `/workflows`.
- **Executor Worker:** `0239add9-505a-4c00-ad41-7c68d7882356` at 100%, tagged
  `session-automations-20261202` like the portal release. Each run loads a credential-free
  Dynamic Worker without direct network access. The host's broker variable points to
  `https://useful-salamander-394.convex.site/api/session-automation/broker`; preserve it on
  subsequent executor releases.
- **Convex:** `useful-salamander-394` now serves the automation functions, additive schema,
  and broker route. The artifact-reader settings were copied from Homebox, and the executor
  key is shared only between its host and Convex. If the Quick Tunnel origin changes, update
  both the portal Worker and Convex artifact-reader origins. To stop dispatch and broker
  access deployment-wide without reverting the additive schema, remove only
  `HIGHLITE_AUTOMATION_EXECUTOR_URL` from production Convex.
- **Verification:** `/workflows`, `/sessions`, `/integrations`, and `/admin` returned 200.
  Executor and broker rejected unauthenticated requests; a synthetic executor run with no
  registered permit stopped without contacting a provider. No signed-in capture or real
  model/tool call was performed. No automation is enabled, and the MCP catalog is unset.
- The rebuilt `/embed/v2.js` SHA-256 is
  `6cd184410b2ee7ad2ba71ee16b1358856b1438799c39d8467666a35ff39f2f53`. The browser compiler
  WASM is unchanged. Portal artifact-reader bindings and Homebox services were not changed.
  Built from the checked working-tree snapshot at `/tmp/opencode/highlite-automations-release`.

## Workflow Builder drafts release — 2026-12-02

- **Worker:** `da4ca4cc-ca82-4937-b971-71abf311726c` at 100%, built from `4e24bd8` plus the
  working-tree Jira Cloud integration and Workflow Builder. The previous Worker version for
  rollback is `0e70f0cf-d1bc-475a-b807-27a58e97272a`.
- **Convex:** production `useful-salamander-394` was updated before the Worker. It adds the
  `workflowDrafts` table and `by_workspace` index and registers `workflows:getDraft` and
  `workflows:saveDraft`. The live read rejected an unauthenticated request as expected.
- `/workflows`, `/sessions`, `/integrations`, and the new Workflow Builder JS and CSS assets
  returned 200; `/workflows` returned `private, no-store, max-age=0`. `/` redirected to
  `/sessions` with a 307. The live embed JS and compiler WASM matched the previously verified
  hashes. No signed-in editor test was performed in production.
- This release saves drafts and previews Jira mappings with browser-local sample data only.
  No secrets, bindings, domains, or capture processor settings changed.

## Jira Cloud integration release — 2026-12-02

- **Worker:** `0e70f0cf-d1bc-475a-b807-27a58e97272a` at 100%, built from `4e24bd8` plus the
  working-tree Jira Cloud integration. The previous version for rollback is
  `44e87c42-a971-475a-8c9f-c62ca2de442c`.
- **Convex:** production `useful-salamander-394` was updated before the Worker. The schema and
  indexes are unchanged; the previous recorded Convex code release is `db64ce1`.
- `/sessions`, `/integrations`, and the new integration and workspace client assets returned
  200; `/` redirected to `/sessions` with a 307. The live embed JS and compiler WASM matched
  the previously verified hashes. No signed-in flow or live Jira connection was tested.
- No secrets, bindings, domains, or capture processor settings changed.

## Profile menu release — 2026-12-02

- **Worker:** `44e87c42-a971-475a-8c9f-c62ca2de442c` at 100%, built from `2ca0c03`. The previous
  version for rollback is `3d1b0464-884b-44ac-8272-bc6313b923e4`. This moved Integrations,
  Admin, Team, account details, and sign out into a top-right profile menu, removed the primary
  nav links, and made the Highlite wordmark link to `/sessions`.
- `/sessions`, `/integrations`, and the new client chunk `/assets/workspace-app-DA8xrEyr.js`
  returned 200; `/` redirected to `/sessions` with a 307. The live `/embed/v2.js` still matched
  SHA-256 `e5affc64c3409813fb11f5bbd58fa9d98c3d6acd10d44fb48c6bff505230b24d`, and the verified
  browser compiler WASM was reused rather than rebuilt.
- The three `HIGHLITE_CAPTURE_ARTIFACT_*` reader secrets were preserved; no Worker secret,
  binding, domain, Convex deployment, processor, or capture path changed. The signed-in profile
  menu and sign-out were not exercised in a browser.

## Recording origin update — 2026-12-02

- **Worker:** `3d1b0464-884b-44ac-8272-bc6313b923e4` at 100%. Updated only
  `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` to match Homebox's current Quick Tunnel. The previous
  version is `5c34429f-4f9e-4570-80d6-605ef9586ee5`; it points at the previous tunnel and is
  not a recording-service recovery target. No code, token, or organization pin changed.
- `/sessions` returned 200. The tunnel reached the processor and returned the expected 404
  for an authenticated request with a synthetic, nonexistent recording ID. An authenticated
  portal playback was not verified.

## Previous verified code release — 2026-12-01

- **Worker:** `5c34429f-4f9e-4570-80d6-605ef9586ee5` (`portal integrations framework db64ce1`) at 100%.
  The previous version for rollback is `d3ee6b84-4bbf-4f0e-bd02-2c34c768fc6b`. `/sessions` and
  `/integrations` returned 200; the live `/embed/v2.js` matched SHA-256
  `e5affc64c3409813fb11f5bbd58fa9d98c3d6acd10d44fb48c6bff505230b24d`; the new
  `/assets/integrations-CxAfuQX2.js` asset returned 200. The three
  `HIGHLITE_CAPTURE_ARTIFACT_*` reader secrets were preserved; no Worker secret, domain, or
  capture path changed.
- **Convex:** production `useful-salamander-394` deployed commit `db64ce1`. This added the
  `integrations` and `integrationSecrets` tables and the Integrations functions. The
  server-only `HIGHLITE_INTEGRATION_SECRET_KEY` is set on the production deployment; its value
  is not recorded here. No capture, relay, or processor configuration changed.
- **Browser compiler:** unchanged WASM, SHA-256
  `bf279cd0b04111994fa50cb35edb9ddee33e3e1d9bff0160a041d9a8613cc164`. This was a portal-only
  build, so the verified asset was reused; do not reuse it after compiler changes.
- **Capture processor on Homebox:** unchanged by this rollout. `highlite-capture-processor` SHA-256
  `6991d5856c741e75b5427d1e0642c04d71708f2ac40dccb61c88855d0088acae` and the canonical
  `highlite-compiler` SHA-256 `290884c075e1f35eed2938708fa1c5deed3464a318d1eca99eae59644f4e8be3`.
  The service remains active with the previous transcription-mode line removed. Parakeet CLI SHA-256
  `273d9a4695edb9fa930235e219bd6b254624bbf84a8062bb8d98498a615c3a0d`; model SHA-256 above.
  The tunnel was not restarted. The untagged rollback copy from the earlier rollout is off-repo; use
  the Worker version above for a Worker rollback, and
  `~/.local/share/highlite-capture-backups/rollout-20261201T165143/` if a processor rollback is
  needed.

## Release the portal Worker

The [release script](deploy-portal.sh) builds committed `HEAD` in a temporary directory
using the lockfile and the tracked public production Convex pair. It does not use a local
`.env.local` or reuse old build outputs. Use the repository's Node and pnpm versions and a
Rust toolchain with `wasm32-unknown-unknown` to package the separate standalone compiler asset.

```sh
# Local packaging check; no upload. Uncommitted changes are not included.
bash deploy/production/deploy-portal.sh

# After reviewing the dry run, on a clean checkout, with Wrangler authenticated:
CLOUDFLARE_ACCOUNT_ID=<production-account-id> bash deploy/production/deploy-portal.sh --publish
```

This updates the existing `highlite-portal` Worker and preserves dashboard variables and
secrets. It does not deploy Convex, the automation executor, the Homebox processor, or the
relay, and does not provision resources or attach a domain. Deploy those separately if their
code changed. Record the commit and new Worker version after publishing and run a focused live
check for what changed. The previous Worker version remains the Worker rollback target.

- **Current portal embed:** verify `/embed/v2.js` and the deliberate raw-upload flow when
  either changes. No compiler asset request, local ZIP, or relay delivery is expected.
- **Separate standalone compiler asset:** verify and record the `/embed/compiler-v2.wasm`
  hash only when the asset or its packaging changes, or there is evidence of drift. The
  historical WASM checks above do not describe a dependency of the current portal embed.
