# Portal agent instructions

`apps/portal` is the portal for Highlite. It configures workspaces and per-origin browser
embeds and provides the workspace's authenticated, read-only Sessions view. Processor results and
legacy dedicated-relay sessions use separate read paths.

**Current portal embed flow:** the browser records raw source with the standalone SDK after an
explicit, permission-backed start, then uploads that source once when the user deliberately
activates the in-embed **Stop & upload**. The embed discloses before recording that
**Stop & upload** ends capture and submits the source to the site's configured private Convex
storage. The portal-served embed does not compile in the browser, does not show a separate
Send/review control, does not save a local ZIP, and does not send to a relay. The upload
endpoint and one deployment-wide signing key are mandatory operator configuration; each
registered site's upload capability is derived automatically and pasted as part of its
snippet. A missing or mismatched endpoint/signing key is a visible failure, never a local-only
or relay fallback.

Labels used throughout this repository:

- **Current (portal embed)** — explicit recording start, **Stop & upload**, Convex raw-source
  upload, transient queued source.
- **Superseded plan (portal embed local compile/relay)** — the earlier v2 local compilation,
  separate review/Send, and optional `data-highlite-relay-*` delivery. Do not recommend or
  configure it as a portal embed mode.
- **Legacy/separate (Sessions relay reads)** — the authenticated read gateway over a dedicated
  relay. It remains separate and is not fed by the portal embed.
- **Standalone/CLI (separate)** — SDK/CLI/desktop/native clients and the canonical
  compiler/relay paths outside the portal embed.

Read the root [`AGENTS.md`](../../AGENTS.md), the portal [`README.md`](./README.md), and
[Browser evidence compiler](../../docs/browser-evidence-compiler.md) before changing this
app. The last document owns the standalone/CLI local-compile contract, CSP, failure
semantics, seams, and launch risks; it does not define a portal embed compile mode.

## Product boundary

- **Signed-out landing trial.** This page uses the standalone SDK and a dedicated ephemeral
  compiler. Only a deliberate finish sends the trial source to that compiler, which returns
  frames and transcription in the same response. Do not create a workspace session, persist
  trial results, or add a public artifact read route. This is not an installable embed mode.

- **Snippet contract.** The portal issues the install snippet for every registered site. The
  snippet uses the canonical `data-highlite-upload-endpoint` value, exactly
  `<convex.site>/api/capture-upload`, and `data-highlite-upload-token`, the site-scoped
  capability the admin list derives for that public key, registered origin rule, and
  organization. The capability is automatic: owners/admins copy the snippet as-is, with no per-site,
  per-origin, or per-organization token for them to create or paste. The only deployment
  setup is one server-only signing key; the public key alone is never an upload credential.
  Do not add a site-upload credential UI or manual token field. Provider credentials are the
  separate Integrations exception documented below.
- **One portal embed path.** The current portal embed captures raw source with the standalone
  SDK after an explicit, permission-backed start. It uploads once when the user deliberately
  activates **Stop & upload**, and it has no browser compilation, no separate Send/review
  control, no local ZIP save, no direct relay send, and no silent local-only fallback. The
  portal keeps no v1 runtime; `/embed/v2.js` remains the versioned browser entry. The earlier
  v2 local-compile and optional `data-highlite-relay-*` flow is a **superseded plan**: do not
  describe, recommend, or configure local compile, local save, or relay delivery as portal
  embed options. The compiler remains canonical for standalone/CLI/server processing and for
  the legacy relay clients described below; it is not part of the portal embed.
- **Disclosure before recording.** Before the capture starts, the embed must clearly disclose
  that **Stop & upload** ends capture and submits the source to the site's configured private
  Convex storage. Do not bury this in a post-capture screen or imply a separate Send step.
- **Mandatory configuration, visible failure.** A portal embed without a valid upload endpoint
  and site capability, or with an endpoint that is not the exact Convex `.site` route, must
  fail visibly. Do not fall back to local compile, local save, a relay, another endpoint, or a
  background retry.
- Capture starts only from an explicit user gesture, such as a click, and browser permission.
  Do not start a capture on page load.
- **Stop & upload is the one finish action.** It ends capture and starts exactly one upload
  attempt of the raw source archive. It does not compile, does not create a compiled marker,
  and does not open a relay path. Do not add a separate review or Send control. If the user
  cancels the start or leaves before deliberate **Stop & upload**, nothing uploads. Discard
  after a completed capture releases the SDK bundle and revokes object URLs.
- **Visible failure and manual retry.** A failure after **Stop & upload** must stay visible
  with an explicit retry action. There is no automatic retry; a manual retry may reuse the
  same stable UUID. A provably oversized store-only archive is terminal and must not offer a
  retry, while a transient rejection may. Continuous source video stops at the shared SDK
  byte/time cap and reports truncation without discarding the captured portion.
- **Transient queued stage, not processed.** The upload response distinguishes a transient
  `queued` stage from `processed`; the current portal embed produces a transiently queued raw
  source only. Never label it compiled, processed, transcribed, or ready.
- **Convex stores configuration plus temporary raw source.** The only capture content in
  Convex is the bounded raw-source upload below. Never store compiled output, compiled
  evidence, relay secrets, or any other screenshots, audio, narration, transcripts, DOM
  snapshots, form values, or ZIP contents there.
- **Legacy relay and standalone paths stay separate.** The authenticated Sessions view still
  reads stored relay sessions through its existing gateway. Standalone SDK/CLI, desktop/native,
  and manual relay clients keep their documented compiler and relay behavior outside the
  portal embed. Do not route portal embed uploads through the relay, and do not feed the
  portal embed into the legacy relay read path.
- The embed no longer applies legacy site metadata as session labels. The SDK's static
  `metadata(scope, values)` API and its legacy `embed` context-chunk wire format stay
  unchanged for standalone callers. Host labels come only from `window.highlite.addVar` and
  use the bounded shared policy in `convex/captures/sessionMetadata.ts`; they are snapshotted once
  at deliberate Stop & upload, sent only in `X-Highlite-Session-Metadata`, and are not part
  of the ZIP, manifest, public config DTO, or compiler input. Never log or authorize from
  labels.
- Do not redesign `crates/highlite-compiler`, `fixtures/`, or the standalone capture/compile
  contract for portal work. Do not fork compiler rules into the browser runtime or add a
  JavaScript compiler.

The optional workspace-pinned [capture processor](./README.md#processing-portal-recordings)
polls a server-only job list and compiles queued sources outside the portal and Convex. It serves only
expiring selected frames, bounded sanitized session context, and associated narration through a
distinct reader in Sessions. Revalidate current organization membership, matching processor pin,
and the live processed row on every detail, context, and frame read. Keep processor/work and
artifact/read credentials separate. Never add these credentials to the embed, keep derived
bytes in Convex or the Worker, expose them via public links, or connect them to the legacy relay.
Any further expansion needs an explicit scope change.

### Current portal embed upload

The current portal embed sends a **raw source** ZIP to the portal's Convex deployment. The
earlier local-compile/relay review and Send code has been removed; the separate standalone
browser compiler remains for standalone verification and fixture tooling.

- **Mandatory feature configuration.** The snippet must carry
  `data-highlite-upload-endpoint="https://<deployment>.convex.site/api/capture-upload"` and
  `data-highlite-upload-token="<site-capability>"`. The endpoint is the exact
  `<convex.site>` origin plus `/api/capture-upload`, with no trailing slash, query, fragment,
  wildcard, or alternate path; plain HTTP is allowed only for a loopback Convex site used in
  local tests. The token is the `s1_<publicKey>_<mac>` capability derived from the site's
  opaque public key, its canonical registered origin rule, its Better Auth organization, and the
  server-only `HIGHLITE_CAPTURE_SIGNING_SECRET`. It is a capability for this site's upload
  route only, not a deployment-wide token, Better Auth session, relay token, read token, or
  processor token.
- **The portal issues the snippet.** Owners/admins copy the complete snippet from the site
  list; they do not edit a placeholder, fetch a token, or configure a value per site or
  organization. Existing and newly created sites get a capability as soon as the deployment
  has its signing key. If signing is not configured, the UI hides the copy action and shows a
  short status instead of emitting a placeholder or a deployment-wide token. This changes the
  earlier pilot assumption that an operator pasted one ingest token into each snippet.
- **No alternate portal embed mode.** Do not combine `data-highlite-relay-endpoint`,
  `data-highlite-relay-token`, browser compilation, or local save with the upload attributes or
  offer them as fallbacks. A missing or invalid upload pair is a configuration failure, not a
  prompt to switch paths.
- **Disclosure and explicit finish.** Before recording, disclose that **Stop & upload** ends
  capture and submits the source to the configured private Convex storage. That single action
  starts exactly one upload attempt. There is no upload during recording, on start, on
  permission denial, on cancelled start, on lifecycle cancellation, or on unload, and no
  separate Send/review control.
- **Visible failure and manual retry.** A missing/malformed endpoint or token, a mismatched
  Origin, a rejected token, an unreachable endpoint, or an oversized source must surface a
  clear failure with a retry action where retry is safe. There is no background transfer,
  automatic retry loop, or automatic fallback. Do not silently degrade to local save, browser
  compile, a relay, another endpoint, or a hidden queue. A manual retry may reuse the same
  stable UUID; it must not create an unbounded retry loop.
- **Backend contract (current target).** `POST /api/capture-upload` and its `OPTIONS`
  preflight accept `Content-Type: application/zip`, require a concrete Origin matching the
  registered site rule plus the site-scoped capability, and bound the request to 50 MiB. The server resolves the active
  embed by capability public key plus matching concrete Origin before reading bytes, derives the
  organization from the site's workspace, and verifies the HMAC; a deleted site, a stale
  capability, or a capability for another origin/tenant fails closed. The browser sends a
  stable UUID for the source and reuses it on retry; the POST is idempotent on that UUID, so a
  timeout retry returns the existing queued session and does not store a second copy.
  `OPTIONS` cannot carry the credential, so it only echoes a normalized Origin that belongs
  to a registered site. `GET /api/capture-upload/source?id=<sessionId>` requires the separate
  processor token, is not a browser CORS route, and returns the stored source for processing.
  Neither route may expose storage URLs, `getUrl` links, signed links, or public downloads.
  The source route must not accept a site capability or be callable from a page.
- **Server configuration on the Convex deployment only.** `HIGHLITE_CAPTURE_SIGNING_SECRET`
  is the new, high-entropy, server-only key that mints and verifies every site capability; it
  must never be browser-visible, placed in a snippet, logged, or reused as a processor, relay,
  ingest, or auth credential. `HIGHLITE_CAPTURE_ORG_ID` is the Better Auth organization ID
  used only by the processor source read and its explicit workspace pin.
  `HIGHLITE_CAPTURE_PROCESSOR_TOKEN` is a separate, high-entropy, server-only credential and
  must never be browser-visible, placed in the snippet, logged, or reused as the signing key.
  These are Convex deployment variables, not `VITE_` values, Worker secrets, public config
  DTO fields, or site metadata. There is no per-origin deployment value and no manual ingest
  token. The old pilot mode was removed rather than kept as a fallback: an existing snippet
  that still carries a manual token must be replaced with the current ready-to-paste snippet,
  so a stale capability can never bypass site revocation.
- **Privacy and tenancy.** The upload is not a member login: anyone who can read a site's
  public page can reuse that site's capability outside the browser, so treat it as a scoped,
  revocable capability with concrete-origin checks against its registered rule, upload rate/caps, and a budget. A capability
  is bound to one site and organization; a removed site or deleted organization revokes it
  immediately. Queued sources belong to the workspace that registered the site, and
  `listQueued` returns only the authenticated caller's own current tenant. Never infer
  tenancy from an Origin, a public key, a capability, a client org ID, or a session ID.
  Store the source privately (no `getUrl`), never in a public bucket or shared cache, and
  never open, execute, or extract it on upload. Frames, interaction timing, any
  recording/video, audio, and reviewer text are sensitive. Use synthetic, short captures for
  operator tests, and leave microphone off unless the site already had the existing
  `data-highlite-microphone="true"` opt-in.
- **Enforced bounds.** `convex/captureUploads.ts` enforces 7-day retention and at most 20
  live slots (reserved + queued) per organization: the serializable reservation revalidates
  the site and checks the live count, expiry is indexed and applied on read, and an hourly cron
  reaps expired rows with their private files. Both bounds are per organization, not per
  deployment. The 50 MiB per-request bound is part of the contract, not a substitute for rate
  limiting or total-storage caps.
- **Upload is not processing.** There is no browser compiler, local save, relay Send, or
  full bundle output. A queued raw source is not a processed session and must never be
  labelled compiled, transcribed, or ready. Only the server-only processor can report a
  terminal outcome; Convex then drops the raw file and keeps the status and existing metadata
  through the initial expiry. The processor's private outputs expire at the same time.

Do not encourage opening the queued raw ZIP from a public embed; it is untrusted browser
output. The processor reads it server-side, and any operator inspection uses a synthetic
archive under operator control. Test this path locally with placeholder configuration and
synthetic data; keep deployment and remote runs out of scope until explicitly requested.

### Legacy Sessions view (separate)

The **legacy/separate** authenticated, read-only Sessions view lists stored relay sessions and
opens a session detail with its frames and a bundle download. It is not fed by the portal embed
upload, and the portal embed has no path into this gateway; its gateway and tenancy rules are
unchanged.

- **Read gateway only.** Exactly four same-origin GET routes, `/api/sessions`,
  `/api/sessions/{id}`, `/api/sessions/{id}/frames/{n}`, and `/api/sessions/{id}/bundle.zip`,
  validate the caller and proxy read-only GETs to exactly one dedicated v2 relay. The gateway
  has no upload, delete, retry, compile, render, transcribe, pipeline, webhook, or v1 route.
  It never accepts a relay URL or token from the browser. The browser's `workspace` query is
  only an equality assertion against the Worker pin, never a selector; a session identifier
  is validated against the relay's id rules before use. Relay endpoint, token, and pin come
  only from server configuration.
- **Transient and no-cache.** Stream the relay response through the Worker without buffering
  it into storage; never write session JSON, manifests, comments, frames, ZIP bytes, or read
  entitlements to Convex, R2, KV, D1, the cache API, or logs. Send `Cache-Control: no-store`
  (and no shared caching) on every gateway response, including frames and downloads, and do
  not create signed or long-lived read URLs.
- **Every read revalidates.** List, detail, each frame/thumbnail, and the bundle download each
  validate the Better Auth session server-side through the component, load the caller's
  current member row, and confirm the session's active organization equals the configured
  `HIGHLITE_RELAY_VIEWER_ORG_ID` (the Better Auth organization ID of the one workspace this
  deployment serves). Do not cache a role or "already authorized" decision, do not trust the
  client's workspace/role, and do not authorize from a token or earlier request. The browser
  `workspace` value is a stale-UI assertion, matched to the pin before auth I/O; it never
  selects or widens the tenant. A removed or demoted member loses access on the next request.
- **Roles.** Any current member (member, admin, or owner) may view and download sessions.
  Owner/admin additionally manage sites and team invitations in the Admin area; member cannot
  read private site configuration or keys. Owners and admins can invite new admins and grant
  the `admin` role through the installed organization plugin's invitation and role-update
  endpoints; a plain member cannot invite or promote. Only an owner can grant, change, or
  invite the `owner` role, enforced by Better Auth's native `creatorRole` protections. There
  is no role mirror: no Convex role/permission table, no duplicated allowlist, and no cached
  role or permission set. Never infer authorization from a client role; the plugin's current
  member row is the only source. The role names and the owner-only `creatorRole` guard come
  from the installed Better Auth organization plugin; re-verify them after an upgrade instead
  of assuming them.
- **No auth linking.** Do not map relay session IDs, tokens, or files to Better Auth users, do
  not auto-provision members or accept invitations, and do not add a second identity or
  permission system. "Who may read" comes only from live Better Auth membership.
- **No public viewer.** Gateway routes require an authenticated member session. Do not add
  anonymous access, share links, embeds, public URLs, or unauthenticated thumbnails. The only
  public read remains the existing `{ metadata }` embed-config bootstrap.
- **One workspace per deployment.** The relay's v2 storage is dedicated to the pinned
  workspace. Do not share one relay between organizations, add a per-session tenant field, or
  claim cross-workspace isolation the relay cannot prove. An upstream relay error is a generic
  failure; an organization mismatch or absent membership returns no data without calling the
  relay. A deployment with none of the three relay settings is a deliberate "no compiled
  sessions" state: the gateway answers `503 { error: "not_configured" }` only after the live
  session and current membership have been validated, and the Sessions page then omits
  compiled entries from the unified list and shows the processed/queued rows with empty/setup
  copy. An
  incomplete or malformed relay configuration (some but not all values, or an unsafe value)
  stays the generic `unavailable` 503 with no auth I/O, so a real misconfiguration is never
  presented as "not set up". A configured relay that fails stays `unavailable` too.
- **Gateway uploads and comments stay out.** The legacy Sessions gateway still accepts no
  capture, ZIP, comment file, or attachment, and stores no comments or session content. The
  current portal embed upload is a Convex HTTP route (`/api/capture-upload`), not a gateway
  route, and it never feeds this view. The separate authenticated Convex read path and unified
  sessions list are deployed (see the [production record](../../deploy/production/README.md)).
  Processed, queued, and compiled rows share one newest-first list with icon-only state markers
  and accessible labels; queued raw sources for `HIGHLITE_CAPTURE_ORG_ID` are shown to current
  members as `queued`, never as processed, compiled, or relay sessions. Isolated Convex HTTP/storage checks passed against
  real loopback Convex, and the synthetic Chromium smoke passed against a simulated capture
  stream and a mock upload edge; neither proves a hosted end-to-end deployment.
- **Local only.** Test the view with a loopback test relay and placeholder configuration.
  Do not deploy, provision a relay, set real values, or create cloud resources unless the task
  explicitly asks; never commit or print a real read token.

### Capture privacy

- **Screenshot stills are not pixel-redacted.** Disabling form values only stops
  form-value collection; it does not blur, mask, or redact captured pixels.
- **The browser chooses the tab, window, or screen.** The portal cannot silently select or
  switch the capture surface.
- **No upload during recording or cancellation; one attempt at Stop & upload.** The current
  portal embed uploads its raw source only when the user deliberately activates
  **Stop & upload**, after the pre-recording disclosure. Nothing is persisted or uploaded on
  capture start, permission denial, cancelled start, lifecycle cancellation, unload, or merely
  stopping without that action. There is no separate Send/review control, no automatic retry,
  and no local save or relay fallback. Do not add persistence, background upload, server
  storage beyond the bounded raw source, or an artifact CDN. Reviewer text, if the flow
  collects it, is sensitive and travels only with that one deliberate upload.
- **The portal embed has no relay credential or relay link.** Do not put
  `data-highlite-relay-endpoint`, `data-highlite-relay-token`, a relay read token, an admin
  token, a portal token, or a read link in the current embed. The legacy/standalone relay
  path remains outside the portal embed; never author a portal embed flow that lists or opens
  relay sessions. Do not log the upload capability or copy it into embed metadata. Operators
  read
  legacy relay sessions through the authenticated HTTP read routes or the portal's separate
  legacy Sessions view; the embed never calls that gateway.
- **Microphone is off unless the site opts in** with `data-highlite-microphone="true"`.
  The portal's copied install snippet always includes that opt-in attribute; the runtime must
  still keep microphone access off when the attribute is absent.
- **No browser speech-to-text.** The portal embed uploads raw source; it does not transcribe
  and does not compile. If the manifest has no transcript, narration remains audio;
  transcription stays a separate processor/compiler/CLI step. Do not imply the browser
  produced a transcript.
- **Structured value and URL policy is not generalized PII detection.**
  `crates/highlite-compiler/src/sanitize.rs` is the single enforcement point: it drops
  uncaptured form values and option labels and strips credentials, query strings, and
  fragments from known URL fields on a derived manifest copy. It leaves free-form text,
  context values, and the raw capture alone. This is deterministic structured-data hygiene;
  it does not anonymize pixels, free text, or arbitrary PII.
- **Artifact privacy beyond the portal is not provided by the portal.** The portal has no
  compiled-bundle hosting. Its only capture content is the bounded, temporary raw source
  described above. Relay-delivered ZIPs are operator-side data whose retention, access, and
  privacy are the relay's responsibility; the portal must not proxy, list, or host them.
  Relay storage says nothing about how a ZIP was produced, and an upload is not compiler
  attestation. Treat stronger artifact-level guarantees as a separate requirement.

## Integrations (explicit scope change)

The portal has a workspace-scoped provider connection framework for external services
(OpenAI, Anthropic, workspace-added MCP servers, and an optional operator-reviewed MCP catalog).
This is the **only** approved exception to the older "no provider credentials in the portal"
rule. The connection UI tests providers read-only. Only an explicitly enabled workflow can use a
connection for execution.

- **Admin-only, tenant-scoped.** Every integration query, mutation, and action uses
  `convex/lib/tenant.ts`; `overview` returns `null` for a stale `expectedOrgId`, and every
  write revalidates the live session and current membership. A connection is always loaded
  through the caller's workspace, never by `_id` alone.
- **Credentials are write-only.** The Integrations form may accept provider credentials.
  They are never prefilled, returned, logged, or included in an error or DTO. Do not add
  credential inputs to the embed, site configuration, team, or Sessions views.
- **Encrypted at rest.** `convex/integrations/integrationSecrets.ts` encrypts the credential map with
  AES-256-GCM before an internal mutation stores it. AAD binds ciphertext to the provider and
  Better Auth organization. The key is the server-only Convex deployment variable
  `HIGHLITE_INTEGRATION_SECRET_KEY` (32 random bytes, base64 or base64url); a missing or
  malformed key fails closed with `integration_not_configured`. Never put it in `VITE_`
  variables, Worker config, the browser, snippets, metadata, or logs.
- **Ciphertext only.** `integrationSecrets` stores `iv` and `ciphertext`; `integrations`
  stores non-secret config and status. Only server actions decrypt for provider tests or the
  scoped workflow execution below. Never persist plaintext or workflow capture text in Convex.
- **One registry.** Providers are declared in `convex/integrations/integrationProviders.ts` with
  non-secret config fields, write-only secret fields, capabilities, and a read-only test. Adding
  a provider is a registry entry plus its test; use one of the shared auth transports rather than
  a per-provider credential flow. Model providers keep fixed endpoints and must not accept an
  arbitrary base URL.
- **Three MCP connection paths.** `mcp_custom` uses a public HTTPS server URL and a write-only
  bearer token. `mcp_oauth` uses OAuth client credentials with an exact token endpoint; the
  client secret is write-only and encrypted, Convex mints a short-lived access token at run
  start, encrypts and stores it on the run, and the sandbox only ever receives a broker binding
  scoped by its opaque per-run permit. The Convex broker swaps that capability for the current
  OAuth token and refreshes an expired token. The optional `HIGHLITE_MCP_SERVERS` catalog pins reviewed endpoints and tool
  modes and remains the path for restricting egress to reviewed hosts. All paths route every
  call through Convex, reject redirects, refuse private and loopback hosts, default to read-only
  tools, and never retry after an uncertain write. A workspace-added connection chooses
  **Read-only** (tools with `readOnlyHint`) or **Full access** (including destructive tools),
  with no configurable change limit. Existing non-destructive write permissions stay in effect
  until the admin explicitly chooses a new permission. Automation generation and runtime follow
  the connection's preset: Read-only allows reads only; legacy non-destructive write allows reads
  and non-destructive writes; Full access allows all discovered tools including destructive ones.
  The operator catalog keeps its deployment-pinned tool modes and one write per connection per
  run. MCP annotations are server-provided hints, not a security boundary; a compromised server
  can mislabel a destructive tool, so only connect trusted servers. Do not claim SSRF-proof
  behavior or reviewed-tool guarantees for an admin-supplied server; hardening and allowlisting
  are a later decision. The native Jira
  integration is legacy, and relay recipes remain separate. The transport is the official
  `@modelcontextprotocol/client` package, wrapped by `convex/integrations/mcp.ts` so the endpoint,
  redirect, byte, session, live-grant, and no-uncertain-retry rules above stay in one owner.

## Session automations

Owners and admins manage a bounded set of **named** automations per workspace. Each one has its own
guided editor, saved draft revision, active revision, status, and run history; the list is a real
tenant-scoped index, not a client-side view over a singleton. Owners and admins enter a name and
prompt, choose an assigned site (or all sites), choose an authoring provider and specific model,
select MCP connections, and optionally choose a runtime provider and specific model, then generate
a provider-agnostic workflow. The authoring model sees the prompt and eligible MCP
tool metadata; when previewing a patch it also sees the saved plan and change request. It never
sees a recording or invokes a tool. Saving in the editor creates or updates the revision and
immediately enables that exact saved revision using the server-issued preview token; there is no
separate approval checkbox. Enabling publishes an exact, validated revision with tested,
same-workspace connections and its site target snapshot. Connection or site changes invalidate the
active grants. If automatic enabling fails, the saved revision stays intact, any previous active
revision remains active, and the error stays visible for retry. Never activate or replay legacy
graph or automation drafts.

- **Site targeting.** A site target is the server-resolved `embeds._id` for an embed in the same
  workspace, never an origin, public key, metadata, or capability. An absent target is the
  legacy/All sites mode and keeps matching every capture in the workspace. A targeted capture
  upload persists its server-resolved `embedId` through reserve/finalize; a targeted activation
  dispatches only when the capture's `embedId` equals the activation snapshot and that embed still
  exists in the same workspace. Captures without an `embedId` never match a targeted automation.
  Draft target changes bump the revision and saving enables the new target snapshot on success; if
  enabling fails, the current active revision stays on its old target. Approval tokens bind the
  target and invalidate on target change. A deleted site fails closed: it cannot be enabled,
  ready/preview state goes
  false/omitted, and queued/running runs and broker calls stop. `embeds.siteOptions` is
  admin/owner-only and returns only id/name/origin with no token or public key.

- The workspace list and each detail read are admin-only and tenant-checked through
  `convex/lib/tenant.ts`. A detail request verifies the named automation belongs to the caller's
  workspace; unknown and cross-tenant identifiers share the same `automation_not_found`/null
  result. A run is bound to its own `automationId`, activation, and capture, so histories and
  statuses never cross automations.
- Status is `Enabled`, `Paused`, or `Draft`, with an in-progress run shown as a separate operation
  state. A paused automation is not the same as a never-enabled draft. Legacy unnamed singletons
  keep a clear display name and remain compatible without conversion, replay, or implicit
  activation.
- The guided editor has three steps (name & prompt, models & tools, generate/review/save) with
  Back/Continue and current-step validation. On wide screens the step title/description sits at the
  left and one form card for the current step at the right; narrow screens stack. The review step
  offers one **Save & enable** action: saving creates or updates the revision and immediately
  enables that exact saved revision using the fresh server preview token. There is no separate
  approval checkbox. An approval token binds the workspace, automation id, saved revision, site
  target, plan digest, and every model/MCP connection pin, and the server revalidates it on enable.
- Enabling is capped at **5 enabled automations** per workspace. One processed capture fans out to
  at most **5** enabled automations, deduplicated by the `(captureId, automationId)` index, and the
  existing **20 runs/hour** workspace-wide cap applies across all automations. Exhausted capacity
  skips remaining dispatch rather than exceeding the limit or retrying implicitly.
- A generated plan is a bounded, versioned graph. It may contain many ordered, reachable MCP
  steps, conditions, judgments, and writes, with these step types: an empty-input guard, read MCP
  calls, optional explicit model judgments, deterministic conditions with separate branches,
  approved write MCP calls (catalog `automatic` pins or workspace-preset writes, including
  destructive tools under Full access), and stops. Arguments are typed sources: recording text,
  literal, read result text, judgment reason, a top-level scalar field from an earlier MCP JSON
  result, or a selected-frame attachment part (`base64`, `sha256`, `filename`). Selected-frame
  base64/sha256 tokens compile to opaque argument markers and are resolved only by the Convex
  broker from the private artifact reader; the sandbox never sees the bytes.
- Graph size and run budgets are separate. Validate reachable plans up to 64 steps, but enforce a
  shared per-run budget of 20 MCP/judgment/agent broker calls, 8 judgments, at most 4 bounded
  agent steps, and 10 write steps (including each agent-granted write tool), plus a serialized-plan
  byte budget. Reject an oversized plan with a clear error; never silently drop steps, truncate,
  or segment it. Every step must be reachable, the graph moves forward only, and a data source or
  condition source must be guaranteed on every path to the step that uses it.
- Per-connection write policy stays authoritative: catalog connections keep their pinned
  `automatic` create-only modes and one write per connection per run, while workspace connections
  follow their configured preset, including destructive tools under Full access. Each write step
  is tracked and claimed once atomically by logical node and counts against the shared write-step
  budget, so multiple separately granted writes cannot be replayed; an uncertain write is never
  retried.
- Generation and runtime model choices each select a connected provider connection and a specific
  model identifier. Both are stored on the saved draft, bound into the exact plan approval, and the
  runtime model is pinned on the activation so runtime resolution uses that exact model instead of
  a later connection default. Legacy rows without a stored model keep falling back to the
  connection's configured default model.
- The authoring model is one-time and distinct from runtime steps. For generation it receives the
  prompt and eligible tool names/descriptions/schemas (`tools/list` metadata, never `tools/call`
  results or recordings), and returns a strict bounded JSON draft. The server revalidates the
  draft against live connections, the exact schemas, and the canonical plan gate before building
  the canonical plan. Validation failures are sent back to the authoring model as bounded repair
  turns (at most three), so it can correct its own draft or patch without forcing a user retry.
- Patch authoring uses the current saved revision as its base, applies bounded step edits, and
  revalidates the full resulting plan. Preview neither saves nor enables the plan; saving the
  reviewed result enables the new revision automatically, and the existing revision and approval
  checks still govern it.
- Catalog tools use their operator-pinned `read`/`automatic` modes. Workspace custom/OAuth MCP
  endpoints follow their configured permission preset in both generation and runtime: Read-only
  is eligible for reads only; legacy non-destructive write is eligible for reads and non-destructive
  writes; Full access is eligible for all discovered tools including destructive ones. Write and
  destructive steps remain explicit in the reviewed plan that saving enables; unsupported tools
  or arguments are rejected visibly rather than guessed. A plan may contain no judge or
  agent step; in that case it is deterministic and makes zero model calls at runtime.
- Deterministic MCP, condition, and stop steps are fixed by the written plan, not a model turn.
  A generated plan is rendered as the exact flowchart and compiled by the canonical
  `convex/automations/workflowPlan.ts` into a confined `@opencode/codemode` script. The request
  never supplies runner source. An optional judge step has no MCP tools in the sandbox and returns
  a bounded typed decision/reason (including bounded multiline Markdown when authored); it cannot
  rewrite the plan. An optional bounded agent step is an explicit graph node with an instruction
  and an exact list of approved MCP tools (connection, tool name, read/write mode). Inside that
  step only, the admin-selected runtime model may choose among those tools and author their
  arguments through the Convex broker, for at most 6 model turns and 8 total tool calls, and
  returns bounded plain text usable by later steps as `result_text`. Every agent MCP call is
  revalidated by the broker against the live plan, connection mode, and budgets; each agent write
  tool is claimed at most once per run and uncertain writes are never retried. Agent arguments
  may use `$frame:<index>:<base64|sha256|filename>` placeholders, resolved server-side from
  selected frames by the broker. Through the Convex broker only, a judge or agent may call the
  fixed read-only `session_context` and `session_frame` tools to pull bounded sanitized recorded
  interactions, narration, page context, frame metadata, and selected screenshots on demand. The
  isolated sandbox never receives artifact credentials, raw media, or arbitrary session-context
  RPC.
- Only the authenticated **processed** outcome may schedule a workflow, once per capture and enabled
  automation, for uploads after activation that carry the current embed disclosure marker. The
  marker is not authorization. The `(captureId, automationId)` index prevents duplicate dispatch.
  Failed processing, prior uploads, and the legacy relay never trigger runs. Fan-out and the
  workspace-wide hourly run cap fail closed.
- The workspace is server-derived from the processed upload and must match both processor pins
  and a live Better Auth organization. This background action uses workspace activation as its
  authority, not a stored user session. Activation and pausing use live Better Auth admin
  membership through `convex/lib/tenant.ts`.
- Bounded captions and narration cross automatically from the private artifact reader to the
  configured AI provider for a judge or agent. On demand through the broker's fixed read-only
  context tools, a judge or agent may also receive bounded sanitized recorded browser
  actions/context, narration, annotations, selected-frame metadata, and selected screenshot PNGs.
  Audio/video, the raw ZIP, host labels, and full/unselected bundles never cross. The current
  marker version 4 disclosure covers this; plans with a judge or agent require version 4 before
  dispatch. Selected MCP tools can receive relevant details; disclose this before recording. Each
  run may store a bounded, normalized trace of MCP result text and judge/agent text on the run
  row for the authenticated admin detail view, expiring with the recording. Strip credential
  echoes and unsupported control characters, bound each entry and count, and never log or copy
  trace content into another store. Do not store tool arguments, judge prompts/context, raw
  provider request/response bodies, or temporary authorization state beyond the run's existing
  encrypted/cleared fields.
- Run the plan in a fresh Dynamic Worker with `globalOutbound: null`. Its only binding is a
  per-run broker interface. Keep every key and database binding outside the child. Convex checks
  each request under live tenant, capture, activation, connection, plan step, argument shape, and
  tool grants. No in-process fallback or general web access.
- Catalog read tools must be pinned read-only and catalog write tools must be pinned `automatic`
  (create-only, never update/destructive); catalog connections allow at most one successful write
  per connection per run. Workspace MCP tools must stay within the connection's configured preset
  (Read-only reads; legacy non-destructive writes; Full access including destructive tools), and
  every write or destructive step remains subject to the shared write-step and broker budgets.
  Atomically claim each write step once and never retry after uncertainty. Pause revokes future
  broker calls, not requests already in flight.
- The overview returns an exact `approvalToken` bound to the saved draft revision, plan digest,
  and every model/MCP connection scope, credential, and update pin. The editor uses the fresh
  token returned when saving to enable that exact revision automatically, and enable revalidates
  it; a changed revision, plan, connection, or credential requires a fresh preview. The token is
  never stored in Convex.
- **Disclosure is mode-specific.** Any plan with a judge or agent step requires marker version 4
  because either may pull recorded interaction context and selected screenshots. A deterministic
  plan with any write step requires marker version 3. A deterministic read-only plan requires
  marker version 2. Version 2 must never authorize a write, and version 3 must never authorize
  judge or agent session context.

## Stack and tooling

- TanStack Start, React 19, and TypeScript on Cloudflare Workers with Wrangler.
- shadcn/ui in `src/components/ui`; Tailwind CSS v4.
- Better Auth 1.7.x through the official `@convex-dev/better-auth` component, using the
  **local install** layout and its generated component schema.
- The Better Auth `organization` plugin owns organizations, members, roles, invitations,
  verification, and resets.
- Convex for persistence, the auth component, and authenticated server functions.
- Cloudflare Email Sending (REST) for auth mail; do not add another provider.
- pnpm, oxlint, oxfmt, TypeScript, Vitest, and `convex-test`.

Package scripts belong to the portal/infrastructure owners. Read
`apps/portal/package.json` and use the scripts that are actually there. Do not rename,
replace, or add parallel workspace scripts for a feature or docs change. If the scripts and
this file disagree, the scripts win; update this file.

## Commands

Run from the repository root unless noted otherwise.

```sh
pnpm --filter @highlite/portal dev
pnpm --filter @highlite/portal build
pnpm --filter @highlite/portal preview
pnpm --filter @highlite/portal start        # alias of preview
pnpm --filter @highlite/portal deploy:dry-run
pnpm --filter @highlite/portal cf-typegen
pnpm --filter @highlite/portal typecheck
pnpm --filter @highlite/portal test
pnpm --filter @highlite/portal check
pnpm --filter @highlite/portal embed:build
pnpm --filter @highlite/portal embed:verify
pnpm --filter @highlite/portal codegen
pnpm --filter @highlite/portal exec convex dev
```

`preview` and `start` both run `vite preview`; neither is a production server.

The standalone browser compiler asset needs the Rust `wasm32-unknown-unknown` target.
The current raw-upload `/embed/v2.js` does not use it:

```sh
rustup target add wasm32-unknown-unknown
```

Use the distribution's equivalent standard-library package when Rust is package-managed.
`build`, `embed:build`, and `deploy:dry-run` package the standalone asset and need the
target by default. `dev` warns and can serve the current embed with JS only.
`embed:verify` needs the target. `typecheck`, `test`, `check`, and root
`pnpm check` must not build the WASM and must not require the target. Keep any real-WASM
parity test opt-in; `pnpm --filter @highlite/portal embed:verify` is the opt-in
compile-and-render check.

`scripts/build-embed.mjs` builds the v2 JS runtime, then `scripts/build-wasm.mjs` selects the
workspace wasm cdylib and copies it to `public/embed/compiler-v2.wasm`. `--skip-wasm` or
`HIGHLITE_ALLOW_MISSING_WASM=1` builds only the JS bundle for layout work, not a working v2
compiler. `CARGO` selects the cargo binary; `HIGHLITE_WASM_PACKAGE` overrides the selected
wasm crate only when necessary.

The Better Auth component schema is generated, not written by hand. Use the installed
`auth` CLI, which is pinned with `better-auth` at 1.7.28:

```sh
pnpm --filter @highlite/portal exec auth generate \
  --config convex/betterAuth/auth.ts \
  --output convex/betterAuth/schema.ts
```

Add `--yes` when overwriting in a non-interactive run. `codegen` does not regenerate this
schema. Run `pnpm --filter @highlite/portal exec convex ai-files install` on demand only.

Do not deploy the portal from this guide. Validate the Worker bundle with:

```sh
pnpm --filter @highlite/portal deploy:dry-run
```

It builds and runs `wrangler deploy --dry-run` with output under `.wrangler/dry-run`; it
does not publish and is not part of `check`. Do not run a real deploy, create cloud
resources, or put secrets in Wrangler configuration.

Run the root `pnpm check` before committing. Root aliases are
`pnpm typecheck:portal`, `pnpm test:portal`, `pnpm codegen:portal`, and `pnpm check`; none
of them runs `deploy:dry-run` or `cf-typegen`. Never print `.env.local`, secret values, or
`convex env list --include-values` output in logs, PR descriptions, or chat.

## Layout

- `src/routes/` contains thin TanStack Start route files that compose features. No tenancy
  checks or large data-access blocks.
- `src/features/<feature>/` owns feature components, hooks, query helpers, and tests.
  Keep related code together; avoid generic `utils` dumping grounds.
- `src/components/ui/` contains shadcn primitives. Add them with the shadcn CLI; theme
  through CSS variables and props.
- `convex/` contains backend functions grouped by domain (`workspaces`, `embeds`, etc.).
  `convex/lib/` is for small shared backend primitives only.
- `convex/betterAuth/` is the locally installed Better Auth component. Its schema and
  lifecycle belong to Better Auth; do not add app tables for users, sessions, members,
  invitations, accounts, or verification.
- `src/embed-v2.ts` is the only portal browser entry and shares
  `src/lib/embed-runtime.ts` with the runtime helpers. The current contract continues from an
  explicit, permission-backed recording start to **Stop & upload**, which ends capture and
  uploads the raw source once. The browser compiler adapter (`src/lib/embed-compiler.ts`,
  `embed-compile-status.ts`, and `embed-worker-source.ts`) remains for standalone compiler
  verification and fixture tooling. The superseded portal review and relay Send modules
  have been removed. Do not add a browser compiler or a separate Send/review control to the
  current upload path.
- Relay delivery is **legacy/separate** and outside the portal embed. It remains for
  standalone SDK, desktop/native, and manual raw clients on the relay's `/v2/sessions` and
  `/v1/sessions` routes as documented by the relay. Do not add relay endpoints or tokens to
  the portal embed, Convex, the public config DTO, or portal storage, and do not put capture
  payloads, ZIP blobs, compiled evidence, or media in the portal. The relay serves no HTML UI.
- The current raw-source upload belongs to the Convex HTTP router (`convex/http.ts`) plus a
  narrow browser adapter and the **Stop & upload** action; it is not a Worker route, a
  Sessions-gateway route, or relay delivery. Keep the 50 MiB bound, UUID idempotency, exact
  Origin/token checks, private storage, and processor-only source read in the Convex boundary.
  Do not add a second auth system, a public storage URL, or a browser compiler to this path.
- The Sessions feature (`src/features/sessions/`), its shared same-origin read gateway
  (`src/features/read-gateway/server/`), and the queued/processed recording views
  (`src/features/recordings/`) own the unified list, detail, frame display, and bundle download
  for the **legacy/separate** relay sessions, processed recordings, and the portal queue. Rows
  share one newest-first list with icon-only state indicators and accessible labels; each read
  keeps its own loading/error/retry adapter. Keep relay and processor HTTP details, token
  handling, no-store headers, and response mapping in those adapters, not in components. Do
  not add write actions, uploads, v1 reads, or a second session data store; do not connect the
  relay gateway to the portal embed upload.

## Module seams

Build deep modules: a small interface that owns a decision, with policy, errors, and edge
adapters behind it. Put the seam where behavior changes, not merely where files split.

- **Pure policy owns the rules.** Name, origin, metadata, key, role, and formatting rules
  live in framework-free modules (`convex/captures/embedPolicy.ts`, `convex/lib/validation.ts`,
  `src/lib/embed.ts`, feature `roles.ts`/`format.ts`). They take data and return data or a
  stable code; they do not read React state, Convex context, or the DOM. Backend functions,
  routes, and components call them instead of restating bounds.
- **Shared embed policy has one owner.** `convex/captures/embedPolicy.ts` owns origin, public
  key, and bounded metadata rules. `convex/lib/validation.ts` and `src/lib/embed.ts` adapt
  its typed results to their own error types.
- **The browser compiler is one deep module.** `src/lib/embed-compiler.ts` exposes the SDK
  `Processor`: raw capture in, compiled bundle or `EmbedCompileError` out. Lazy WASM
  loading, Blob Worker creation and termination, buffer transfer, input validation, archive
  path rewriting, output mapping, and the raw/compiled processing marker stay behind it;
  `EMBED_COMPILER_LIMITS` is the single owner of the byte, frame, and timeout bounds. The
  processor merges overrides and enforces input and returned-byte limits, including compiled
  output before parse. `CompileRunner` is transport only: strings/bytes in, bytes out, with
  no parsing or policy. `createWorkerCompileRunner` and `src/lib/embed-worker-source.ts` own
  the Blob Worker and Rust ABI; the processor passes them the effective byte limits, and the
  worker rejects over-limit buffers before allocation and return.
  `crates/highlite-compiler-wasm` is a thin, buffer-bounded ABI that calls the canonical crate
  and keeps its own independent hard ceilings; do not add a second renderer or a JavaScript
  compiler. Components must not
  depend on worker messages, `WebAssembly` objects, or asset URLs. The canonical Rust compiler
  owns the evidence rules; do not restate selection, cropping, annotation, report, or summary
  logic in TypeScript.
- **Adapters translate at the edge.** `src/features/backend/errors.ts` maps `ConvexError`
  codes to copy; Convex handlers map validation failures to `appError` codes. Do not let
  transport shapes (`ConvexError`, fetch responses, Better Auth session objects) leak past
  the adapter, and do not surface raw messages. One adapter per boundary, not per
  component.
- **The sessions read gateway is one read-only edge adapter.** It owns the server-only relay
  read URL and token, the pinned Better Auth organization, same-origin request
  validation, no-store headers, timeouts, and generic failure mapping. Components receive
  plain session DTOs or errors and never the relay URL, read token, upstream headers, or raw
  response; authorization comes from the shared tenant helper, not from this adapter. It must
  not buffer to storage, accept uploads, add write actions or caching, or read v1 sessions.
- **Test through the interface.** Assert the exported contract: the returned DTO, error
  code, snippet/config output, or rendered state. A deep module's tests rarely need its
  internals; keep pure-policy tests table-driven and let an integration test cover the
  adapter's translation.
- **No pass-through layers.** Do not add a wrapper that only renames, re-exports, or
  forwards arguments. If it adds no policy, mapping, lifecycle, or boundary isolation,
  call the owning module directly. Repeated call sites are not a reason for a shared
  wrapper; a shared rule is.
- **One rule, one owner.** Move a shared rule to its owner and import it. Do not mirror
  embed bounds or URL rules between the Convex backend, the portal, and the embed runtime;
  adapt the shared policy module instead of restating it.

## Authentication and tenancy

Better Auth Organizations is authoritative for membership and roles. The official Convex
component is installed locally and its schema is generated from the configured plugins.
Never hand-write or copy organization, member, invitation, session, account, or
verification tables, and never implement invitation acceptance, verification, password
reset, role changes, or active-organization switching yourself. The plugin owns those
flows and their authorization. Upgrade Better Auth and regenerate the schema instead.

Every private tenant read/write goes through `convex/lib/tenant.ts`. It validates an
authenticated Better Auth session server-side through the component (not a decoded JWT,
raw `ctx.auth` claim, or client value), resolves the caller and active organization from
that session, and loads the caller's current member row for the role. Rules:

1. **Helper only.** Every tenant read/write, including lists, uses it; no feature-level
   role checks.
2. **Server-derived tenant.** The only org-shaped client argument is `expectedOrgId`, an
   equality assertion only. It never chooses, replaces, or widens the tenant. Other client
   args may identify a resource, which the handler verifies belongs to the tenant.
3. **Current membership.** Writes require owner/admin; private site-configuration reads
   require owner/admin; session reads require any current member. Demotion or
   removal applies on the next request. `workspaces.ensure` is the sole member-callable
   mutation and changes no embed configuration.
4. **No mirror, no Clerk, no role claim.** No app member/invitation/role tables or other
   auth provider; the local component is the record. A role in a JWT, signed claim, client
   value, cached profile, or earlier session is not authorization.
5. **Fail closed.** Missing/invalid session, no active organization, absent member, unknown
   role, or `expectedOrgId` mismatch throws (`workspace_changed` for mismatch) or returns
   the documented null. No default, demo, anonymous, or development fallback.

The public embed bootstrap below is the only unauthenticated read path. It is not a tenant
read and must not bypass these checks.

The Sessions read gateway is not a second authorization path. Its caller check reuses this
helper through a server-side Convex query/call (the Worker cannot read tenant tables
directly), returns only a minimal allow/deny plus the pinned-org comparison, and never
reimplements membership, role, or invitation rules in Worker or component code.

Conventions:

- Every exported query/mutation declares `args` and `returns`; return a DTO from an
  explicit mapper or shaped validator, never a raw document.
- Bound indexed tenant queries with `.withIndex(...).take(MAX_...)`; never `.collect()`
  tenant data without a bound.
- Mutations throw `workspace_changed` on an expected-org mismatch before touching data.

### Organization switch safety

The Convex provider stays mounted; the workspace subtree is keyed by the active
organization. After a switch, a request can briefly still carry the previous organization.
The list waits until the validated session's organization matches `expectedOrgId` and
returns `null` (switching state); writes reject a mismatch with `workspace_changed` before
touching data. The validated session and current membership still select the tenant, so a
stale request can only reach the old organization. `expectedOrgId` is a stale-UI guard, not
an authorization source.

### Workspaces and embeds

- A workspace is 1:1 with a Better Auth organization: `workspaces.orgId` is the tenant key.
  `workspaces.ensure` is idempotent, available to any current member, takes `expectedOrgId`
  only as an equality assertion, creates only the caller's own row, and never accepts a
  workspace/org selector. Never create a workspace from a read query.
- An embed belongs to a workspace through `embeds.workspaceId`. Load the tenant's workspace
  by `workspaces.by_org`, then verify the embed's `workspaceId`. Do not fetch an embed by
  `_id` alone.
- Registered site origins are exact origins or HTTPS direct one-label wildcards such as
  `https://*.example.com`, normalized by `convex/captures/embedPolicy.ts#normalizeSiteOriginPattern`
  and adapted for the backend by `convex/lib/validation.ts#normalizeWebsiteOrigin`. Plain HTTP is
  only for loopback exact origins. No paths, queries, fragments, credentials, nested wildcards,
  or wildcard ports. `normalizeEmbedOrigin` remains exact-only for concrete hosts and portal URLs.
  `matchingSiteOrigins` derives at most the exact origin and one wildcard candidate for indexed
  lookup; a wildcard matches only one concrete label and not the root domain. Never echo a
  wildcard in CORS or accept one from a request Origin.
- `embeds.publicKey` is an opaque publishable identifier (`pk_...`), not an auth token. It
  may appear in a browser bundle; never use it to authorize writes or ingest.
- `embeds.metadata` is public by construction, flat, string-only, bounded, and secret-free.
  Never put API keys, relay tokens, webhook secrets, user data, or capture content there.
- **Site configuration is admin-only.** Listing embeds, viewing site keys or snippets, and
  reading/editing origins and metadata require a current owner or admin. Members do not see
  site keys or private site configuration. The only unauthenticated embed read is the fixed
  public `{ metadata }` DTO below; it is not a member capability and does not change.

### Public embed output

`GET /api/embed-config?key=pk_...` takes a browser `Origin` header (or a same-origin URL
when absent) and returns `{ metadata }` or `null`; it must stay a fixed, minimal DTO. It
never carries a relay endpoint, relay token, or any upload capability.

- Derive and normalize the concrete origin from the request and match it against the
  registered site rule through the indexed candidate lookup. Do not accept an arbitrary body
  origin or treat a wildcard request origin as valid. `Origin` only scopes the public bootstrap;
  it never authenticates tenant access.
- Return `null` for unknown or mismatched valid input; reject malformed keys or origins
  with a small 4xx. Do not reveal whether another origin or workspace exists.
- Never return `orgId`, `workspaceId`, name, origin, member data, Better Auth IDs, document
  IDs, signing keys, relay tokens, deployment keys, or credentials. Both the route and
  `embeds.publicConfig` return only `{ metadata }`.
- A public key alone cannot authenticate ingest. The portal Worker has no ingest endpoint;
  the current portal embed presents the site-scoped `s1_...` capability for the Convex
  `/api/capture-upload` route, never the bare public key or a read credential. The
  legacy/standalone relay path uses the relay's own ingest token outside the portal embed.
  Do not add a portal Worker ingest endpoint by reusing the public key.
- Do not call the tenant helper from the public bootstrap or let it read arbitrary tenant
  collections. It is an explicit, allowlisted exception.

## Errors and validation

- Backend: `convex/lib/errors.ts#appError(code, message)` throws a `ConvexError` with
  `{ code, message }`; the stable part is `code`.
- `workspace_changed` is the stale-organization code. Mutations throw it before touching
  data; the embed list returns `null`.
- Sessions gateway failures stay opaque. A missing/invalid caller session or membership, an
  active-organization mismatch, an incomplete or malformed relay configuration, and any relay
  error return a generic unavailable/not-found response; never echo relay status text, upstream
  bodies, tokens, session paths, or whether another workspace or relay exists. The one
  exception is the stable `not_configured` code for a Worker that carries no relay settings at
  all: it is emitted only after `convex/lib/tenant.ts`-backed membership validation succeeds
  for the caller's asserted workspace, and it reveals no endpoint, token, organization, or
  third party. Do not serve stale cached data on failure.
- Validation policy lives in `convex/captures/embedPolicy.ts` (origin, public key, and bounded
  metadata) and `convex/lib/validation.ts` (name, key generation, and backend error
  adaptation). Reuse `normalizeWebsiteOrigin`, `normalizeEmbedName`, `normalizeMetadata`,
  and `generatePublicKey`; do not duplicate limits or URL rules in components. The
  framework-free runtime in `src/lib/embed.ts` adapts the same policy to browser-friendly
  errors; do not fork or mirror its bounds.
- Frontend: map known `ConvexError` codes to user-facing copy. Never display raw exception
  text or log form values. Unexpected errors log without secrets and show a generic
  failure.
- Use the same `not_found` result for "does not exist" and "belongs to another tenant" so
  IDs cannot be probed across organizations. Never echo secret input in validation text.

## UI rules

- Build from `src/components/ui` primitives and the existing theme. Avoid bespoke
  buttons, dialogs, menus, and form controls when a shadcn primitive exists.
- Use the Better Auth organization plugin's client and server APIs for organization
  creation, selection, invitations, member roles, verification, and resets. Build
  presentation with shadcn primitives; do not reimplement that lifecycle or add
  membership/invitation tables.
- Use Convex's `useConvexAuth()` (or `<Authenticated>` / `<Unauthenticated>` /
  `<AuthLoading>`) for tenant-data readiness, not a bare Better Auth session hook. Better
  Auth client state may drive presentation only.
- Hiding an admin button is UX, never security. The server rechecks every write.
- Show the Sessions area to any current member and the Admin area (sites and team) only to
  owners/admins; owners and admins can offer member and admin invitations, and site keys stay
  hidden from members. Every gateway read still rechecks membership and the pinned workspace
  server-side. The Sessions UI is read-only: no upload, send, delete, retry, share link, or
  raw relay URL, and render session metadata and comments as untrusted text.
- Do not collect sensitive form values in the portal. Except for the admin-only Integrations
  connection form described above, do not add inputs for API keys, tokens, passwords, or relay
  credentials, and do not enable the SDK's form-value collection. The Integrations form accepts
  provider credentials only; they are write-only, encrypted, never prefilled, and never shown
  after saving. The v2 relay ingest token is still supplied by the site operator in the embed
  snippet; it is never entered in, fetched from, or stored by the portal. Keep labels, focus
  states, keyboard behavior, and error text accessible.
- **Theme is portal-owned.** Change `src/styles.css` variables and shadcn props; do not
  fork colors, radii, or typography per feature. Tenant or public metadata never drives
  CSS, `style`, or class names.
- **Treat metadata as text.** It is untrusted public input: never pass it to
  `dangerouslySetInnerHTML`, use it as a URL (`href`, `src`), or build CSS from it.
- **Assets stay first-party and non-sensitive.** No remote fonts, images, avatars,
  analytics, session replay, chat widgets, or third-party icon CDNs in portal or embed
  chrome; bundle reviewed assets only. Never put keys, tokens, tenant IDs, or capture
  content in asset names, query strings, alt text, or data attributes, and do not add
  tenant logos, screenshots, user media, or asset uploads. The portal is configuration
  only.

## Security and configuration

Set these on the Convex deployment: `SITE_URL` (canonical portal origin; Better Auth links
and callbacks use it), `BETTER_AUTH_SECRET`, and the Cloudflare Email Sending values
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_EMAIL_API_TOKEN`, and `AUTH_EMAIL_FROM`. The token is
secret; the sender must be on the operator's onboarded Cloudflare sending domain.
`CONVEX_SITE_URL` is supplied by the deployment; do not define or override it.
`pnpm --filter @highlite/portal exec convex env set` targets the currently selected dev
deployment by default; use `--prod` or `--deployment <name|reference>` to match the
deployment whose URLs are in `.env.local`, and never assume the default target.

`HIGHLITE_INTEGRATION_SECRET_KEY` is a separate server-only Convex deployment value for the
Integrations framework. Generate 32 random bytes (for example `openssl rand -base64 32`).
It encrypts provider credentials before storage, never appears in a DTO, log, error, snippet,
`VITE_` variable, or Worker configuration, and is not shared with the capture signing key,
processor token, relay token, or Better Auth secret. A missing or malformed key makes
Integrations fail closed.

The portal build reads public `VITE_CONVEX_URL` (hosted `.convex.cloud` or local
`http://127.0.0.1:3210`) and the distinct `VITE_CONVEX_SITE_URL` (matching `.convex.site`
or local `http://127.0.0.1:3211`). Use both values from one environment; never mix hosted
and local pairs or different deployments. Never substitute one for the other or put other
secrets in `VITE_` variables. Do not build a production Worker with a `.env.local` that
points at dev or local URLs.

The Sessions read gateway is configured only in Worker/SSR server configuration, with
non-public names:

| Variable                       | Meaning                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `HIGHLITE_RELAY_V2_ENDPOINT`   | Exact relay read URL, always `<origin>/v2/sessions`; no trailing slash, query, or fragment |
| `HIGHLITE_RELAY_READ_TOKEN`    | That relay's read credential; server-side only                                             |
| `HIGHLITE_RELAY_VIEWER_ORG_ID` | Better Auth organization ID of the one workspace this deployment serves                    |

`HIGHLITE_RELAY_V2_ENDPOINT` must be the exact `/v2/sessions` read URL (HTTPS, or loopback
HTTP only for local tests) with no credentials, query, fragment, trailing slash, or wildcard.
`HIGHLITE_RELAY_VIEWER_ORG_ID` is the Better Auth
organization ID, not a workspace document ID, public key, relay tenant, or arbitrary label.
These are never `VITE_` variables, never
inlined into the client bundle, and never stored in Convex, the public config DTO, site
metadata, browser storage, or logs. Configure them as Worker secrets/vars for the deployment
(for example `wrangler secret put`) or in the local server environment; `.env.example` holds
placeholders only. Do not add a relay URL or token input to the portal UI.

The current portal embed upload uses **Convex deployment** variables, not Worker
configuration and not `VITE_` values:

| Variable                           | Meaning                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| `HIGHLITE_CAPTURE_SIGNING_SECRET`  | Server-only HMAC-SHA256 key that mints/verifies every site upload capability |
| `HIGHLITE_CAPTURE_ORG_ID`          | Better Auth organization ID used only by the processor source-read pin       |
| `HIGHLITE_CAPTURE_PROCESSOR_TOKEN` | Separate, server-only credential for the source read; never browser-visible  |

Set them with the Convex CLI on the intended deployment and never print the values. The
signing key is one deployment-wide secret, not a per-site, per-origin, or per-organization
value. Each site's capability is derived from its opaque public key, canonical registered origin
rule, and trusted organization, so owners/admins only copy a snippet. A leaked capability is
limited to one site's upload route; removing the site or organization revokes it, and
rotating the signing key revokes every issued capability. The processor token must be
independent and must not be accepted by the browser upload route. These names do not add a
Worker route or Worker secret; the upload endpoint is the existing Convex `.site` origin.
The endpoint and signing key are mandatory for the current portal embed; missing configuration
is a visible failure with the snippet copy hidden, not an optional local-only mode.

Rules:

- `.env.example` contains placeholders only. Never commit `.env.local`, `.env.*` files,
  deployment keys, or real credentials, and never print secrets while debugging.
- Auth and Cloudflare Email Sending are operator responsibilities. Email Sending is in
  beta; the sending domain must use Cloudflare DNS and be onboarded, the API token needs
  **Email Sending: Edit**, and arbitrary recipients require the Workers Paid plan (the
  Free plan sends only to verified destination addresses). Missing configuration or an
  unonboarded sender means mail fails; fix the deployment configuration, not the code or
  provider.
- Never put secrets in Wrangler configuration, client code, browser bundles, or logs.
  Keep them in the Convex deployment environment, or in Wrangler secrets only when a
  Worker genuinely needs one.
- The Sessions read token is a server secret. Never send it to the browser, put it in a URL,
  query string, cookie, or signed link, log it, or echo it in an error or DTO. Never add CORS
  or an anonymous route to the gateway. Every gateway response is `no-store`; no cache API,
  KV, R2, Convex table, or long-lived read URL may retain session data or an authorization
  decision.
- Pin one gateway deployment to one relay and one Better Auth organization. Do not fan out to
  several relays, accept a relay or organization from a request, or reuse one relay across
  workspaces. Missing, partial, or malformed configuration fails closed instead of falling
  back to a public or default relay.
- The portal page CSP does not need the relay origin: the Worker calls the relay server-side
  and the browser talks only to the same-origin gateway. Do not add the relay origin to the
  portal page's client `connect-src`, and do not proxy uploads.
- Authentication is permanent. No dev bypass, disable-auth flag, test tenant, or fallback
  organization.
- This documentation does not create or update a deployment. Do not add hosting
  configuration, CI secrets, production domains, or run `convex deploy`, a real Worker deploy,
  or cloud resource creation unless the task explicitly asks. Validate the Worker bundle with
  `pnpm --filter @highlite/portal deploy:dry-run`; it does not publish and is not part of
  `check`.
- Keep the Wrangler compatibility date current and use Workers-compatible APIs; no
  Node-only server dependencies. Run `pnpm --filter @highlite/portal cf-typegen` after
  changing Wrangler configuration or bindings.
- Capture requires a secure context: HTTPS, or `http://localhost`, `http://127.0.0.1`, or
  `http://[::1]` for development. Never present arbitrary plain HTTP as supported.
- Use exact CSP entries, never `*`. **Current portal embed:** `script-src` allows the portal
  origin for `/embed/v2.js`, and `connect-src` allows it for `/api/embed-config` plus the
  exact Convex `.site` origin used by `data-highlite-upload-endpoint`. Add only the exact
  upload origin; never `*.convex.site`, a wildcard, a relay origin, or a portal upload proxy.
  The current raw-upload path does not require `'wasm-unsafe-eval'` or `worker-src blob:`;
  those belong to the **superseded portal embed local-compile plan** and standalone
  integrations, not to the current upload flow. Do not add them just to run the portal
  upload, and never add `unsafe-eval`.
- **Legacy/separate relay delivery (not the portal embed).** Relay ingest and reads remain for
  standalone SDK/CLI/desktop clients outside the portal embed. The endpoint there must be an
  exact `https://…/v2/sessions` URL (plain HTTP only for a loopback relay used in
  development). The relay must serve TLS for any non-loopback host, allowlist the exact
  client origins (`HIGHLITE_RELAY_ALLOWED_ORIGINS`) and exact relay hosts
  (`HIGHLITE_RELAY_ALLOWED_HOSTS`), and keep ingest and read access separate. V2 ingest uses
  the relay's existing ingest token (`HIGHLITE_RELAY_INGEST_TOKEN(S)`), the same role as v1
  ingest; v2 reads use `HIGHLITE_RELAY_READ_TOKEN(S)` and reject a read token whose value is
  also listed for ingest. Do not add a second ingest setting. Legacy v1 keeps its historical
  shared-token behavior, but that is not a portal embed promise. The current portal embed
  must not carry `data-highlite-relay-endpoint` or `data-highlite-relay-token` and must never
  send to a relay. The relay's list, detail, bundle, and frame reads require the relay read
  token plus exact Origin/Host checks; they are never exposed to the portal embed. A
  configured portal gateway holds that read token server-side and presents only same-origin,
  authenticated, `no-store` reads to the legacy Sessions view.
- Add the Convex deployment origin only for the portal's own pages. The Convex browser
  client uses a WebSocket, so portal-page `connect-src` also includes the matching `wss://`
  origin (`ws://127.0.0.1:3210` for local). `frame-src` allows the portal origin when
  framed; the portal's `frame-ancestors` lists the exact configured embed origins.
- **Superseded plan / standalone only:** `/embed/compiler-v2.wasm` is served as
  `application/wasm` with the wildcard CORS and revalidation cache policy
  (`Cache-Control: public, max-age=0, must-revalidate`; never immutable) in the tracked
  `public/_headers` for the older plan and standalone integrations. Vite dev uses `no-cache`,
  and Vite preview mirrors the revalidation and CORS headers; the stable path must be able to
  pick up a new compiler build. It is public code, not capture data. Keep the public config
  route's exact-origin `Access-Control-Allow-Origin` rule separate from the static asset. Do
  not add wildcard CORS to the config route. The current portal embed must not load this
  asset.
- **Superseded plan / standalone only:** WASM load, worker creation, instantiation, CSP
  rejection, and compiler errors must surface as a known failure in that older plan. Never
  label a raw capture or ZIP as compiled, and never fall back silently to another runtime,
  JavaScript compilation, or a remote compiler. The current portal embed uploads raw source
  and makes no compiled claim.
- The SDK injects inline Shadow DOM styles. Use an appropriate `style-src` strategy such
  as hashes or a scoped policy, not broadly recommended `unsafe-inline`. A hash-based
  policy pins exact stylesheet bytes. Nonce-only hosts must put the nonce on the embed
  script tag; the generated snippet does not provide one.

## Generated and managed files

- Track `src/routeTree.gen.ts`, `convex/_generated/**` (including
  `_generated/ai/guidelines.md`), the generated Better Auth component schema
  (`convex/betterAuth/schema.ts`, plus any generated schema split), and
  `worker-configuration.d.ts` from `cf-typegen`.
- Ignore build outputs under `public/embed/`: the generated v2 runtime, its source map,
  and `compiler-v2.wasm`; plus `dist/`, `.output/`, and `.wrangler/`.
  Do not commit or hand-edit browser compiler artifacts.
- Never hand-edit either category. Regenerate with `codegen`, `cf-typegen`, or the
  installed `auth` CLI and let the build recreate outputs. Do not hand-write organization,
  member, invitation, or verification tables.

The Convex CLI can manage an AI section in this file:

```sh
pnpm --filter @highlite/portal exec convex ai-files install
```

Run it on demand. It refreshes a Convex-managed section in `AGENTS.md`, installs
`convex/_generated/ai/guidelines.md`, and may install agent skills. Review the diff,
preserve manual rules outside the managed section, and never hand-edit the managed section
or generated guidelines.

## Testing

- Backend behavior uses `convex-test` and Vitest; frontend tests are co-located under
  `src/**/*.test.{ts,tsx}`. The configured projects run frontend tests in `node` and
  Convex tests in `edge-runtime`; do not add browser-only globals to backend tests.
- Exercise authorization through a real Better Auth component/session or a fixture that
  creates the session and current member row. Do not fabricate a role claim or test a
  signed-in role guess.
- Every new tenant function covers: no/invalid session, no active organization,
  non-member, member private-site-config read rejected, member write rejected (except
  workspace bootstrap), owner/admin site-config read and write allowed, cross-organization
  isolation, and a stale `expectedOrgId` mismatch before any read/write.
- Add an organization-switch regression test: the previous `expectedOrgId` must not read
  or mutate the newly selected workspace, and the new organization must not reach the old
  one.
- Test public lookup with unknown keys, malformed or wildcard request origins, exact-origin
  mismatch, direct wildcard matches, root and nested-subdomain non-matches, and a DTO assertion
  excluding tenant IDs, credentials, and internal fields. The route returns `{ metadata }` or
  `null`, never a tenant object.
- Test origin rule normalization: HTTPS, loopback HTTP, paths, queries, credentials,
  non-loopback HTTP rejection, and HTTPS direct one-label wildcards and their invalid shapes.
  Cover wildcard capability binding, upload preflight/POST matching, and concrete CORS echo.
- **Current portal embed:** cover raw upload only. The pre-recording disclosure explains that
  **Stop & upload** ends capture and submits to the configured private Convex storage. Cover:
  no upload on capture start, permission denial, cancelled start, lifecycle cancellation, or
  unload; exactly one upload attempt when **Stop & upload** is deliberately activated; no
  separate Send/review control; missing endpoint or signing key is a visible configuration
  failure with the snippet copy hidden and no local save, compile, relay, or silent fallback;
  the exact Convex `.site` `/api/capture-upload` endpoint and site-scoped capability; distinct
  capabilities per key/origin/tenant; stale or foreign capability rejection; deleted-site
  revocation; no browser compiler, no local ZIP, and no relay request; the 50 MiB boundary;
  stable-UUID idempotency; visible failure with manual retry and no automatic retry; `queued`
  never relabelled `processed`; processor-only source read with no browser CORS or `getUrl`;
  and queued visibility limited to the caller's own current organization. The backend route
  and unified sessions list are deployed. Isolated Convex
  HTTP/storage checks passed against real loopback Convex. The synthetic Chromium smoke passed
  against a simulated capture stream and a mock upload edge. These are bounded checks, not a
  hosted end-to-end deployment or production
  validation; do not claim more than that.
- **Standalone compiler tests:** keep the browser compiler coverage separate from portal
  upload acceptance tests. The superseded review/Send and v1 browser runtime are retired.
- **Legacy/separate relay tests:** assert the current portal embed rejects relay attributes
  and never calls the relay. The relay's own tests cover verbatim storage,
  distinct-token v2 read authorization, and v1 isolation; portal tests do not prove relay
  behavior or an end-to-end browser deployment.
- **Legacy/separate Sessions gateway:** keep its existing route-interface coverage. Do not
  connect it to the portal embed upload, and do not add an upload or write route to it. Cover
  the absent-configuration state: `not_configured` only after membership validation, no auth
  I/O or relay call for an incomplete/malformed set, and a configured relay failure that stays
  `unavailable`. The client maps only an exact `503 { error: "not_configured" }` body to that
  state, and the unified list omits compiled entries only for it. Keep state indicators
  icon-only with accessible names and tooltips; preserve one unified list and independent
  per-source retries.
- Cover the role matrix: a member cannot read site keys or manage sites, an admin can manage
  sites and invite members and admins, an owner can also invite and grant the owner role, a
  member cannot invite or promote, and no role is inferred from a client value, cached
  profile, or claim. Cover the invitation and role-update endpoints through the real Better
  Auth handler so the native admin/owner permissions are exercised, not a local hook.
- Cover site-targeted automations: `siteOptions` is admin-only and returns no keys/tokens;
  create/save reject cross-tenant or removed site ids and support explicit All sites clearing;
  capture uploads persist the server-resolved `embedId` and reject cross-site retry/finalize
  mismatches; dispatch/live checks match only the same live site id, ignore legacy captures for
  targeted activations, keep All sites workspace-wide, fail closed on site deletion, bind
  approval tokens to the target, enable a saved revision on its new target, and leave an active
  revision on its old target if enabling the new revision fails.
- Keep the real-WASM test opt-in as `embed:verify` (`scripts/verify-wasm.mjs`). It builds the
  WASM and checks golden parity for `fixtures/capture.json` (bundle and keyframes) and
  `fixtures/form-capture.json` (report), asserts that a sensitive form-fixture marker is
  absent from the compiled output, and renders a PNG through the byte renderer. The
  inline-worker test skips when `public/embed/compiler-v2.wasm` is absent. Extend these
  rather than adding a WASM build to `test`, `check`, or root `pnpm check`.
- Add a host-page smoke test over a loopback secure context that loads `/embed/v2.js` with
  the documented CSP and confirms the current raw-upload contract: the pre-recording
  disclosure is visible, no upload occurs on start/cancel/unload, one upload starts on
  deliberate **Stop & upload**, no separate Send/review control exists, the exact Convex
  `.site` endpoint receives the source, no compiler load or local save occurs, and a
  missing/malformed endpoint or token surfaces a visible failure rather than a fallback. Keep
  the superseded compile/worker smoke only for legacy/standalone coverage.
- `convex-test` is a mock and does not enforce every real backend or Better Auth session
  behavior. Smoke-test the real flow in a browser before calling auth or tenancy work done.

## Definition of done

- `pnpm --filter @highlite/portal check` and root `pnpm check` pass before commit, plus
  `deploy:dry-run` after Worker/Wrangler changes.
- No duplicate tenancy/role logic; all tenant paths validate the session and current
  membership through the shared helper.
- No client org ID selects a tenant; `expectedOrgId` is only an equality assertion. No
  cross-tenant fetch by `_id` alone, and no role trusted from a token claim.
- No hand-written Better Auth organization/member/invitation/verification tables or
  lifecycle, and no hand-edited generated schema.
- No capture content, ZIPs, compiled evidence, or plaintext secrets in Convex beyond the
  current temporary raw-source upload (private, bounded, expiring) and the admin-only
  Integrations credentials, which are AES-GCM ciphertext only; public metadata stays
  public-safe. Integration credentials are never returned, logged, or stored in plaintext.
- The **legacy/separate** Sessions view is authenticated and read-only. Every list, detail,
  frame, and bundle request revalidates the Better Auth session, current membership, and the
  pinned Better Auth organization; no upload, session storage, response caching, public/share
  link, or v1 read path was added to that gateway, and the relay read token stays server-side.
  It is not connected to the portal embed upload.
- Site keys and private site configuration are owner/admin-only; the public `{ metadata }`
  DTO is unchanged; owners/admins manage sites and invitations, including inviting new
  admins, while only an owner can grant or change the owner role through Better Auth's
  native protections.
- The current portal embed uploads raw source only when the user deliberately activates
  **Stop & upload** after the pre-recording disclosure, produces only transient queued raw
  sources, and makes no compiled claim. It never uploads on capture start, permission denial,
  cancellation, lifecycle cancellation, or unload; it has no separate Send/review control, no
  automatic retry, and never falls back to local save, browser compile, or relay delivery.
  Missing upload configuration fails visibly. The legacy/standalone compiler and relay paths
  remain separate, and the relay's `/v1/sessions` route remains for standalone/desktop clients
  outside the portal. No path claims pixel redaction, browser ASR, generalized PII detection,
  or compiler attestation from relay storage.
- No new deployment, production key, cloud resource, or bypass was introduced implicitly by
  this change.
