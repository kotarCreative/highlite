# Portal agent instructions

`apps/portal` is the portal for Highlite. It configures workspaces and per-origin browser
embeds and provides the workspace's authenticated, read-only Sessions view over a dedicated
relay. **Captures never pass through the portal.** A v2 site operator may
opt into sending the approved, browser-compiled capture ZIP from the browser directly to an
operator-run relay; that request does not involve the portal or Convex.

Read the root [`AGENTS.md`](../../AGENTS.md), the portal [`README.md`](./README.md), and
[Browser evidence compiler](../../docs/browser-evidence-compiler.md) before changing this
app. The last document owns the v2 local-compile contract, CSP, failure semantics, seams,
and launch risks.

## Product boundary

- The portal generates a **versioned v2** script snippet. The v2 runtime captures with the
  standalone SDK, then compiles the finished capture locally with the canonical Rust
  compiler built to WebAssembly. The retired `/embed/v1.js` runtime is no longer served:
  `src/embed-v2.ts` is the only browser entry, and the portal keeps no v1 raw downloader,
  bundle, test, or browser compatibility branch.
- Compilation happens on the device after an explicit stop, inside a Blob Worker. The portal
  has no compile endpoint, upload or ingest proxy, backend compiler, or capture-artifact
  storage. A capture reaches a relay only when a v2 site operator opts in and the user
  explicitly sends the browser-compiled ZIP; that request goes from the browser directly to
  the operator's relay, never through the portal or Convex.
- The canonical compiler (`crates/highlite-compiler`) owns keyframe selection, crop planning,
  annotation burning, report ordering, and summary text. Do not fork those rules into the
  browser runtime or a JavaScript compiler.
- Capture starts only from an explicit user gesture, such as a click. Do not load or run the
  compiler before stop.
- After a full v2 bundle is ready, the review overlay shows the final local frame images and
  offers save `highlite-session-compiled.zip` locally or discard. When the site operator
  configured relay delivery, it additionally offers one explicit **Send capture** action;
  the default local-only review still has exactly two decisions. The variant comes from the
  bundle's processing marker, not from transient progress; a
  compiled marker carries the compiler name and version from the WASM compiler's existing
  provenance. The normal compiled review adds no state badge, ready confirmation, or saved
  confirmation. On a surfaced failure the SDK fallback bundle has no compiled marker, so the
  review must label the result **Raw capture — not compiled** and offer **Save raw ZIP** as
  `highlite-session-raw.zip`. A raw fallback never offers a relay Send and never uploads
  automatically; unsupported or failed browser compilation keeps the local raw save. Nothing
  is uploaded or downloaded before the user activates the save link or, when configured,
  Send; discard releases the SDK bundle and revokes object URLs.
- **Relay delivery is v2 opt-in and explicit.** A site operator may add
  `data-highlite-relay-endpoint` with an exact `https://…/v2/sessions` URL (plain HTTP only
  for a loopback relay used in development) and `data-highlite-relay-token` with a
  browser-visible, ingest-only relay token. The v2 snippet configures only
  `/v2/sessions`; the review adds **Send capture** only after the local preview and optional
  comments, and only when the bundle carries the compiled processing marker. Nothing uploads
  on stop or automatically, and there is no retry loop.
  Send on `/v2/sessions` uploads the exact approved browser-compiled ZIP, including the
  optional `comments.txt`. The relay stores those bytes verbatim in its separate `v2/` data
  namespace, returns only `{ sessionId, status: 'ready' }`, and does not recompile, re-render,
  transcribe, or invoke recipes, providers, pipelines, or webhooks for them. The embed never
  receives or uses a read, admin, or portal token and never renders a read link; operators
  read relay sessions through the relay's authenticated HTTP read routes, or through the
  authenticated, read-only Sessions view in this portal when the deployment configures its
  read gateway (below). Relay storage is not proof of compiler attestation: a v2 file is
  whatever the browser uploaded. The portal-generated snippet
  targets only `/v2/sessions`, and there is no browser-side `/v1/sessions` compatibility
  branch. The relay's `/v1/sessions` route remains for standalone SDK, desktop/native, and
  manual raw clients, outside the portal.
- The review may add one optional UTF-8 plain-text `comments.txt` to whichever raw or compiled
  ZIP is saved, and to the compiled ZIP it sends. Non-empty general comments are held in memory
  until save or an explicit Send; empty or whitespace-only input is omitted. Save, conditional
  Send, and discard are the only decisions. Comments are never sent to the portal or Convex;
  on an explicit Send they travel only as `comments.txt` inside the uploaded compiled ZIP. V2
  comments appear only in the v2 session detail and bundle, never in v2 lists, ingest
  responses, or webhooks. `comments.txt` is reserved in the browser archive mapping so a
  compiled media artifact with that name is renamed.
- The embed runtime delegates public metadata to the SDK's supported
  `metadata(scope, values)` API. The SDK keeps the legacy `embed` context-chunk wire format;
  do not add a portal-side metadata encoder or change the capture format for portal work.
- Do not redesign `crates/highlite-compiler`, `fixtures/`, or the capture/compile contract for
  portal work. Treat the existing compiler CLI/bundle pipeline as canonical; the browser
  build is another adapter around the same pure compile step.
- Convex persists workspace and per-origin embed configuration only. Never store
  screenshots, audio, narration, transcripts, DOM snapshots, form values, compiled output,
  or ZIP contents there.

The only approved capture upload is the v2 explicit direct-to-relay path above, which sends
the approved compiled ZIP. Any other upload, hosted compilation, artifact hosting, portal-side
relay integration, or compiler contract change needs an explicit scope change first.

### Sessions view

The portal owns one authenticated, **read-only** Sessions view for the workspace. It is part
of this app: there is no second viewer app, service, hostname, or relay-served UI, and the
relay must not grow a dashboard. The view lists stored v2 sessions and opens a session detail
with its frames and a bundle download.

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
  claim cross-workspace isolation the relay cannot prove. Missing, partial, or malformed
  gateway configuration fails closed (unavailable/503); an organization mismatch or absent
  membership returns no data without calling the relay; a relay error is a generic failure.
- **Uploads and comments stay out.** The portal still accepts no capture, ZIP, comment file,
  or attachment, and stores no comments or session content. The embed's direct Send to
  `/v2/sessions` is unchanged and never goes through the gateway.
- **Local only.** Test the view with a loopback test relay and placeholder configuration.
  Do not deploy, provision a relay, set real values, or create cloud resources unless the task
  explicitly asks; never commit or print a real read token.

### Capture privacy

- **Screenshot stills are not pixel-redacted.** Disabling form values only stops
  form-value collection; it does not blur, mask, or redact captured pixels.
- **The browser chooses the tab, window, or screen.** The portal cannot silently select or
  switch the capture surface.
- **No automatic upload or background transfer.** Captures and compiled evidence stay in
  browser memory until the user downloads them or, when the site opted into relay delivery,
  explicitly sends the compiled ZIP. Do not add persistence, automatic or on-stop upload,
  server storage, or an artifact CDN. Reloading or navigating away can discard an
  unexported session. Reviewer general comments are memory-only until save or Send too: they
  become `comments.txt` only in the saved ZIP or the explicitly sent compiled ZIP, are
  omitted when whitespace-only, and are never stored in Convex or sent to the portal.
- **Relay credentials and links stay out of the embed UI.** The only relay credential in the
  browser is the site operator's ingest-only token from `data-highlite-relay-token`. Never
  place a relay read token, admin token, portal token, or read link in the embed, and never
  author a browser flow that lists or opens relay sessions. Do not log the ingest token or
  copy it into embed metadata. Operators read relay sessions through the authenticated HTTP
  read routes or the portal's authenticated Sessions view; neither the relay nor the embed
  serves that view, and the embed never calls the gateway.
- **Microphone is off unless the site opts in** with `data-highlite-microphone="true"`.
  Never enable it silently or imply narration is available without that opt-in.
- **No browser speech-to-text.** v2 compiles only what the capture already contains. If the
  manifest has no transcript, narration remains audio; transcription stays a separate
  compiler/CLI step. Do not imply the browser produced a transcript.
- **Structured value and URL policy is not generalized PII detection.**
  `crates/highlite-compiler/src/sanitize.rs` is the single enforcement point: it drops
  uncaptured form values and option labels and strips credentials, query strings, and
  fragments from known URL fields on a derived manifest copy. It leaves free-form text,
  context values, and the raw capture alone. This is deterministic structured-data hygiene;
  it does not anonymize pixels, free text, or arbitrary PII.
- **Artifact privacy beyond the portal is not provided by the portal.** The portal has no
  compiled-bundle or capture storage or hosting. Relay-delivered compiled ZIPs are
  operator-side data whose retention, access, and privacy are the relay's responsibility;
  the portal must not proxy, list, or host them. Relay storage says nothing about how the ZIP
  was produced, and a v2 upload is not compiler attestation. Treat stronger artifact-level
  guarantees as a separate requirement.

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

A working v2 browser compiler needs the Rust `wasm32-unknown-unknown` target:

```sh
rustup target add wasm32-unknown-unknown
```

Use the distribution's equivalent standard-library package when Rust is package-managed.
`build`, `embed:build`, `embed:verify`, and `deploy:dry-run` need the target; `dev` warns and
can start with JS only, but v2 cannot compile. `typecheck`, `test`, `check`, and root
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

This repository does not deploy the portal. Validate the Worker bundle with:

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
- `src/embed-v2.ts` is the only browser entry and shares
  `src/lib/embed-runtime.ts` with the runtime helpers. The v2 processor, status store, worker
  source, and archive mapping live in `src/lib/embed-compiler.ts`,
  `embed-compile-status.ts`, and `embed-worker-source.ts`; the v2 post-capture review, its
  optional `comments.txt` notes, local save/discard decisions, and the opt-in explicit relay
  Send live in `src/lib/embed-review.ts`.
- Relay delivery belongs to the v2 review path only. The portal-generated snippet targets the
  relay's `/v2/sessions` ingest route and sends only a compiled ZIP. Do not add relay
  endpoints or tokens to Convex, the public config DTO, or portal storage, and do not put
  capture payloads, ZIP blobs, compiled evidence, or media in the portal. The relay's v2
  routes and storage are outside the portal, and the relay serves no HTML UI. The relay's
  `/v1/sessions` route
  remains for standalone SDK, desktop/native, and manual raw clients and is not a portal
  feature.
- The Sessions feature (`src/features/sessions/`) and its same-origin read-gateway server
  routes own list, detail, frame display, and bundle download for v2 sessions. Keep the relay
  HTTP details, token handling, no-store headers, and response mapping in that gateway
  adapter, not in components. Do not add write actions, uploads, v1 reads, or a second
  session data store.

## Module seams

Build deep modules: a small interface that owns a decision, with policy, errors, and edge
adapters behind it. Put the seam where behavior changes, not merely where files split.

- **Pure policy owns the rules.** Name, origin, metadata, key, role, and formatting rules
  live in framework-free modules (`convex/lib/embedPolicy.ts`, `convex/lib/validation.ts`,
  `src/lib/embed.ts`, feature `roles.ts`/`format.ts`). They take data and return data or a
  stable code; they do not read React state, Convex context, or the DOM. Backend functions,
  routes, and components call them instead of restating bounds.
- **Shared embed policy has one owner.** `convex/lib/embedPolicy.ts` owns origin, public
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
- Embed origins are exact origins, normalized by
  `convex/lib/embedPolicy.ts#normalizeEmbedOrigin` and adapted for the backend by
  `convex/lib/validation.ts#normalizeWebsiteOrigin`: HTTPS anywhere, plain HTTP only for
  loopback development, and no paths, queries, fragments, credentials, or wildcards.
  Compare exact strings; do not invent subdomain matching.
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

- Derive and normalize the origin from the request; compare it exactly with the registered
  origin. Do not accept an arbitrary body origin or add wildcard/subdomain matching.
  `Origin` only scopes the public bootstrap; it never authenticates tenant access.
- Return `null` for unknown or mismatched valid input; reject malformed keys or origins
  with a small 4xx. Do not reveal whether another origin or workspace exists.
- Never return `orgId`, `workspaceId`, name, origin, member data, Better Auth IDs, document
  IDs, signing keys, relay tokens, deployment keys, or credentials. Both the route and
  `embeds.publicConfig` return only `{ metadata }`.
- A public key cannot authenticate ingest. The portal has no ingest endpoint; the opt-in v2
  relay path uses the relay's browser-visible, ingest-only token supplied in the site snippet,
  never the public key or a read credential. Do not add a portal ingest endpoint by reusing
  the public key.
- Do not call the tenant helper from the public bootstrap or let it read arbitrary tenant
  collections. It is an explicit, allowlisted exception.

## Errors and validation

- Backend: `convex/lib/errors.ts#appError(code, message)` throws a `ConvexError` with
  `{ code, message }`; the stable part is `code`.
- `workspace_changed` is the stale-organization code. Mutations throw it before touching
  data; the embed list returns `null`.
- Sessions gateway failures stay opaque. A missing/invalid caller session or membership, an
  active-organization mismatch, a missing/malformed relay configuration, and any relay error
  return a generic unavailable/not-found response; never echo relay status text, upstream
  bodies, tokens, session paths, or whether another workspace or relay exists. Do not serve
  stale cached data on failure.
- Validation policy lives in `convex/lib/embedPolicy.ts` (origin, public key, and bounded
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
- Do not collect sensitive form values in the portal. Do not add inputs for API keys,
  tokens, passwords, or relay credentials, and do not enable the SDK's form-value
  collection. The v2 relay ingest token is supplied by the site operator in the embed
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
- This repository implies no deployment. Do not add hosting configuration, CI secrets,
  production domains, or run `convex deploy`, a real Worker deploy, or cloud resource
  creation unless the task explicitly asks. Validate the Worker bundle with
  `pnpm --filter @highlite/portal deploy:dry-run`; it does not publish and is not part of
  `check`.
- Keep the Wrangler compatibility date current and use Workers-compatible APIs; no
  Node-only server dependencies. Run `pnpm --filter @highlite/portal cf-typegen` after
  changing Wrangler configuration or bindings.
- Capture requires a secure context: HTTPS, or `http://localhost`, `http://127.0.0.1`, or
  `http://[::1]` for development. Never present arbitrary plain HTTP as supported.
- Use exact CSP entries, never `*`: `script-src` allows the portal origin for
  `/embed/v2.js`, and `connect-src` allows it for `/api/embed-config` and the fixed compiler
  asset. When a site opts into relay delivery, `connect-src` must also allow the exact relay
  origin, which must match `data-highlite-relay-endpoint`; never add a wildcard or a portal
  upload proxy. For v2, `script-src` also needs the narrow `'wasm-unsafe-eval'`
  WebAssembly permission and the host needs `worker-src blob:` for the Blob Worker. Do not
  recommend or add `unsafe-eval`. A host that cannot allow `'wasm-unsafe-eval'` cannot run
  the portal's v2 compilation; it must use a raw standalone-SDK integration rather than
  receive a silent fallback or a raw capture labelled compiled.
- Relay delivery is operator-configured and never portal-brokered. The endpoint must be an
  exact `https://…/v2/sessions` URL (plain HTTP only for a loopback relay used in
  development) for compiled delivery. The relay must serve TLS for any non-loopback host,
  allowlist the exact embedding origins (`HIGHLITE_RELAY_ALLOWED_ORIGINS`) and exact relay
  hosts (`HIGHLITE_RELAY_ALLOWED_HOSTS`), and keep ingest and read access separate. V2 ingest
  uses the relay's existing ingest token (`HIGHLITE_RELAY_INGEST_TOKEN(S)`), the same role as
  v1 ingest; v2 reads use `HIGHLITE_RELAY_READ_TOKEN(S)` and reject a read token whose value
  is also listed for ingest. Do not add a second ingest setting. Legacy v1 keeps its
  historical shared-token behavior, but that is not a v2 or browser promise. The snippet
  carries only `data-highlite-relay-endpoint` and a browser-visible ingest-only
  `data-highlite-relay-token`; never a read, admin, or portal token. A missing TLS endpoint,
  missing allowlist, or rejected token fails Send visibly with a retry, and in send mode the
  review has no local save link; keep local save only when no relay is configured or for a
  v2 raw fallback. It must not fall back to another endpoint, a portal route, automatic
  upload, or the relay's v1 compile path. The v2 list, detail, bundle, and frame reads require
  the relay read token plus the exact Origin/Host checks; they are never exposed to the
  embed. A configured portal gateway holds that read token server-side and presents only
  same-origin, authenticated, `no-store` reads to the Sessions view.
- Add the Convex deployment origin only for the portal's own pages. The Convex browser
  client uses a WebSocket, so portal-page `connect-src` also includes the matching `wss://`
  origin (`ws://127.0.0.1:3210` for local). `frame-src` allows the portal origin when
  framed; the portal's `frame-ancestors` lists the exact configured embed origins.
- Serve `/embed/compiler-v2.wasm` as `application/wasm` with the wildcard CORS and
  revalidation cache policy (`Cache-Control: public, max-age=0, must-revalidate`; never
  immutable) in the tracked `public/_headers`. Vite dev uses `no-cache`, and Vite preview
  mirrors the revalidation and CORS headers; the stable path must be able to pick up a new
  compiler build. It is public code, not capture data. Keep the public config route's
  exact-origin `Access-Control-Allow-Origin` rule separate from the static asset. Do not add
  wildcard CORS to the config route.
- WASM load, worker creation, instantiation, CSP rejection, and compiler errors must surface
  as a known failure. Never label a raw capture or ZIP as compiled, and never fall back
  silently to another runtime, JavaScript compilation, or a remote compiler.
- The SDK and the v2 review overlay inject inline shadow DOM styles. Use an appropriate
  `style-src` strategy (hashes or a scoped policy) that covers both, not broadly recommended
  `unsafe-inline`. A hash-based policy pins exact stylesheet bytes, including the review
  overlay's general comments textarea styles, so a site that pins hashes must recompute them
  from the updated runtime styles on upgrade; this adds no new directive and no literal hash
  here. Nonce-only hosts must put the nonce on the embed script tag; the generated
  snippet does not provide one. A nonce does not replace `'wasm-unsafe-eval'` or
  `worker-src blob:`.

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
- Test public lookup with unknown keys, malformed origins, exact-origin mismatch, and a
  DTO assertion excluding tenant IDs, credentials, and internal fields. The route returns
  `{ metadata }` or `null`, never a tenant object.
- Test origin normalization: HTTPS, loopback HTTP, paths, queries, credentials, and
  non-loopback HTTP rejection.
- Test the v2 browser compiler through its compile interface with a fake compiler: lazy load
  only after stop, success mapping, secure-context rejection, over-limit compiled output
  before parse, worker/WASM/instantiation failure, worker termination, and no upload on stop.
  Test the v2 review through `createEmbedReviewSession`: compile-gated opening, exact ordered
  frame Blobs, marker-driven raw fallback label and compiled vs raw file names, zero frames,
  the optional `comments.txt` general-comments file (whitespace-only omitted, no upload
  without Send), discard/URL cleanup, failed ZIP retry, and stale completion after discard.
  The portal has no v1 runtime regression: that entry, its raw downloader, and their tests
  are retired, so cover only the v2 entry.
- Test relay delivery through the v2 review interface with a fake relay/fetch: absent
  endpoint and token keep the local-only save/discard review and upload nothing; a configured
  `/v2/sessions` endpoint adds Send only for a compiled bundle and never uploads on stop or
  automatically; a raw fallback keeps local save and offers no Send.
  Send posts the exact bytes and optional `comments.txt` to the configured endpoint using only
  the ingest token; a rejection, timeout, or misconfiguration surfaces visibly with retry and
  is never retried automatically or downgraded to another path. Assert that send mode offers
  no local save link, the success path exposes no read link or read credential, and treats
  `{ sessionId, status: 'ready' }` as the whole ingest response. Assert the public config DTO
  still returns only `{ metadata }` and never relay, gateway, or credential configuration.
  The relay's
  own tests cover verbatim storage, distinct-token v2 read authorization, and v1 isolation;
  portal tests do not prove relay behavior or an end-to-end browser deployment.
- Cover the Sessions read gateway through its route interface with a fake relay and a real
  or fixture Better Auth session/member row: member, admin, and owner may list, open detail,
  view each frame, and download a bundle; no/invalid session, no active organization, absent
  member, and a different active organization are rejected before any relay call; every
  response is `no-store`; bundle/frame bytes and comments are streamed without persistence;
  the relay URL and read token never appear in HTML, JSON, headers, errors, or logs; missing,
  partial, or malformed gateway configuration fails closed; a relay 4xx/5xx or timeout is a
  generic failure; POST/PUT/upload and any v1 path are rejected; and one gateway never reads a
  second workspace's relay.
- Cover the role matrix: a member cannot read site keys or manage sites, an admin can manage
  sites and invite members and admins, an owner can also invite and grant the owner role, a
  member cannot invite or promote, and no role is inferred from a client value, cached
  profile, or claim. Cover the invitation and role-update endpoints through the real Better
  Auth handler so the native admin/owner permissions are exercised, not a local hook.
- Keep the real-WASM test opt-in as `embed:verify` (`scripts/verify-wasm.mjs`). It builds the
  WASM and checks golden parity for `fixtures/capture.json` (bundle and keyframes) and
  `fixtures/form-capture.json` (report), asserts that a sensitive form-fixture marker is
  absent from the compiled output, and renders a PNG through the byte renderer. The
  inline-worker test skips when `public/embed/compiler-v2.wasm` is absent. Extend these
  rather than adding a WASM build to `test`, `check`, or root `pnpm check`.
- Add a host-page smoke test over a loopback secure context that loads `/embed/v2.js` with
  the documented CSP, confirms the compiler loads only after stop, and confirms a blocked
  `worker-src`/`'wasm-unsafe-eval'` policy surfaces a failure rather than a silent fallback.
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
- No capture content, ZIPs, compiled evidence, or secrets in Convex; public metadata stays
  public-safe.
- The Sessions view is authenticated and read-only. Every list, detail, frame, and bundle
  request revalidates the Better Auth session, current membership, and the pinned Better Auth
  organization; no upload, session storage, response caching, public/share link, or v1 read
  path was added, and the relay read token stays server-side.
- Site keys and private site configuration are owner/admin-only; the public `{ metadata }`
  DTO is unchanged; owners/admins manage sites and invitations, including inviting new
  admins, while only an owner can grant or change the owner role through Better Auth's
  native protections.
- v2 compiles through the canonical Rust compiler and fails visibly; the raw fallback stays
  local and is never labelled compiled; no path uploads automatically, and only the explicit
  relay Send uploads the approved compiled ZIP directly to the configured `/v2/sessions`
  endpoint. The relay's `/v1/sessions` route remains for standalone/desktop clients outside
  the portal. No path claims pixel redaction, browser ASR, generalized PII detection, or
  compiler attestation from relay storage.
- No deployment, production key, cloud resource, or bypass was introduced implicitly.
