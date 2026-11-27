# Portal agent instructions

`apps/portal` is the configuration portal for Highlite. It configures workspaces and
per-origin browser embeds. **Captures never pass through the portal.**

Read the root [`AGENTS.md`](../../AGENTS.md), the portal [`README.md`](./README.md), and
[Browser evidence compiler](../../docs/browser-evidence-compiler.md) before changing this
app. The last document owns the v2 local-compile contract, CSP, failure semantics, seams,
and launch risks.

## Product boundary

- The portal generates a **versioned v2** script snippet by default. The v2 runtime captures
  with the standalone SDK, then compiles the finished capture locally with the canonical
  Rust compiler built to WebAssembly. `/embed/v1.js` remains the legacy **raw** runtime for
  existing snippets; it exports the SDK ZIP without compiling in the browser.
- Compilation happens on the device after an explicit stop, inside a Blob Worker. There is
  no portal compile endpoint, capture upload, relay ingest, backend compiler, or
  capture-artifact storage in this milestone.
- The canonical compiler (`crates/highlite-compiler`) owns keyframe selection, crop planning,
  annotation burning, report ordering, and summary text. Do not fork those rules into the
  browser runtime or a JavaScript compiler.
- Capture starts only from an explicit user gesture, such as a click. Do not load or run the
  compiler before stop.
- After a full v2 bundle is ready, the review overlay shows the final local frame images and
  offers exactly two decisions: save `highlite-session-compiled.zip` locally, or discard.
  The variant comes from the bundle's processing marker, not from transient progress; a
  compiled marker carries the compiler name and version from the WASM compiler's existing
  provenance. The normal compiled review adds no state badge, ready confirmation, or saved
  confirmation. On a surfaced failure the SDK fallback bundle has no compiled marker, so the
  review must label the result **Raw capture — not compiled**, offer **Save raw ZIP** as
  `highlite-session-raw.zip`, and keep the v1 raw-only `highlite-session.zip` behavior and
  labels unchanged. Nothing is uploaded or downloaded before the user activates the save
  link, and discard releases the SDK bundle and revokes object URLs.
- The review may add one optional UTF-8 plain-text `comments.txt` to whichever raw or compiled
  ZIP is saved. Non-empty general comments are held in memory until save; empty or
  whitespace-only input is omitted. Save and discard remain the only decisions, comments are
  never uploaded, and `comments.txt` is reserved in the browser archive mapping so a compiled
  media artifact with that name is renamed. The legacy v1 path has no review or comments
  field.
- The embed runtime delegates public metadata to the SDK's supported
  `metadata(scope, values)` API. The SDK keeps the legacy `embed` context-chunk wire format;
  do not add a portal-side metadata encoder or change the capture format for portal work.
- Do not redesign `crates/highlite-compiler`, `fixtures/`, or the capture/compile contract for
  portal work. Treat the existing compiler CLI/bundle pipeline as canonical; the browser
  build is another adapter around the same pure compile step.
- Convex persists workspace and per-origin embed configuration only. Never store
  screenshots, audio, narration, transcripts, DOM snapshots, form values, compiled output,
  or ZIP contents there.

If a task needs a capture upload, hosted compilation, artifact hosting, or a compiler
contract change, stop and get an explicit scope change first.

### Capture privacy

- **Screenshot stills are not pixel-redacted.** Disabling form values only stops
  form-value collection; it does not blur, mask, or redact captured pixels.
- **The browser chooses the tab, window, or screen.** The portal cannot silently select or
  switch the capture surface.
- **Captures and compiled evidence are memory-only until download.** Do not add
  persistence, background upload, server storage, or an artifact CDN. Reloading or
  navigating away can discard an unexported session. Reviewer general comments are
  memory-only until save too: they become `comments.txt` only in the saved ZIP, are omitted
  when whitespace-only, and are never uploaded or stored in Convex.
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
- **Compiled artifact-level privacy is future scope.** Compiled bundles and capture ZIP
  contents have no portal storage or hosting in this milestone. If ingest or artifact
  hosting is accepted later, treat artifact-level privacy as a separate requirement.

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

`scripts/build-embed.mjs` builds both JS runtimes, then `scripts/build-wasm.mjs` selects the
workspace wasm cdylib and copies it to `public/embed/compiler-v2.wasm`. `--skip-wasm` or
`HIGHLITE_ALLOW_MISSING_WASM=1` builds only the JS bundles for layout work, not a working v2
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
- `src/embed-v2.ts` is the v2 entry; `src/embed.ts` is the legacy v1 entry. Both share
  `src/lib/embed-runtime.ts`. The v2-only processor, status store, worker source, and archive
  mapping live in `src/lib/embed-compiler.ts`, `embed-compile-status.ts`, and
  `embed-worker-source.ts`; the v2 post-capture review, its optional `comments.txt` notes,
  and local save/discard decisions live in `src/lib/embed-review.ts`. Keep them out of the v1
  entry.
- Do not put capture payloads, ZIP blobs, compiled evidence, or media in the portal.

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
3. **Current membership.** Writes require owner/admin; reads require a member. Demotion or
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

### Public embed output

`GET /api/embed-config?key=pk_...` takes a browser `Origin` header (or a same-origin URL
when absent) and returns `{ metadata }` or `null`; it must stay a fixed, minimal DTO.

- Derive and normalize the origin from the request; compare it exactly with the registered
  origin. Do not accept an arbitrary body origin or add wildcard/subdomain matching.
  `Origin` only scopes the public bootstrap; it never authenticates tenant access.
- Return `null` for unknown or mismatched valid input; reject malformed keys or origins
  with a small 4xx. Do not reveal whether another origin or workspace exists.
- Never return `orgId`, `workspaceId`, name, origin, member data, Better Auth IDs, document
  IDs, signing keys, relay tokens, deployment keys, or credentials. Both the route and
  `embeds.publicConfig` return only `{ metadata }`.
- A public key cannot authenticate ingest. This milestone has no ingest endpoint; do not
  add one by reusing the public key.
- Do not call the tenant helper from the public bootstrap or let it read arbitrary tenant
  collections. It is an explicit, allowlisted exception.

## Errors and validation

- Backend: `convex/lib/errors.ts#appError(code, message)` throws a `ConvexError` with
  `{ code, message }`; the stable part is `code`.
- `workspace_changed` is the stale-organization code. Mutations throw it before touching
  data; the embed list returns `null`.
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
- Do not collect sensitive form values in the portal. Do not add inputs for API keys,
  tokens, passwords, or relay credentials, and do not enable the SDK's form-value
  collection. Keep labels, focus states, keyboard behavior, and error text accessible.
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
  `/embed/v2.js` (and legacy `/embed/v1.js`), and `connect-src` allows it for
  `/api/embed-config`. For v2, `script-src` also needs the narrow `'wasm-unsafe-eval'`
  WebAssembly permission and the host needs `worker-src blob:` for the Blob Worker. Do not
  recommend or add `unsafe-eval`. A host that cannot allow `'wasm-unsafe-eval'` cannot run
  v2 compilation; it must choose v1 explicitly rather than receive a silent fallback.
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
  silently to v1, JavaScript compilation, or a remote compiler.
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
- Ignore build outputs under `public/embed/`: the generated v1 and v2 runtimes, their
  source maps, and `compiler-v2.wasm`; plus `dist/`, `.output/`, and `.wrangler/`.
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
  non-member, member read allowed, member write rejected (except workspace bootstrap),
  owner/admin write allowed, cross-organization isolation, and a stale `expectedOrgId`
  mismatch before any read/write.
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
  before parse, worker/WASM/instantiation failure, worker termination, and no upload. Test the
  v2 review through `createEmbedReviewSession`: compile-gated opening, exact ordered frame
  Blobs, marker-driven raw fallback label and compiled vs raw file names, zero frames, the optional
  `comments.txt` general-comments file (whitespace-only omitted, no upload), discard/URL
  cleanup, failed ZIP retry, and stale completion after discard. Keep a v1 regression proving the raw
  path is unchanged, keeps raw-only labels, and is never relabeled as compiled.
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
- v2 compiles through the canonical Rust compiler and fails visibly; v1 raw behavior is
  unchanged; neither path uploads a capture or claims pixel redaction, browser ASR, or
  generalized PII detection.
- No deployment, production key, cloud resource, or bypass was introduced implicitly.
