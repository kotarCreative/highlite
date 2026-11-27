# Highlite portal

`apps/portal` is the configuration portal for Highlite workspaces and per-origin browser
embeds. It is built with TanStack Start, React, TypeScript, shadcn/ui, Better Auth
Organizations, Convex, and Cloudflare Workers.

The portal is **configuration-only**. The browser SDK runs on the customer's origin; a
capture is compiled locally when using the v2 embed and exported there as a ZIP. Captures,
screenshots, narration, transcripts, form values, compiled evidence, and ZIP contents do not
pass through, or get stored in, the portal.

## Status: local embed milestone

- The portal generates a **versioned v2 snippet** by default. The v2 runtime captures with
  the standalone SDK, then compiles the finished capture locally with the canonical Rust
  compiler built to WebAssembly.
- `/embed/v1.js` remains the legacy **raw** runtime. Existing snippets keep exporting the
  raw SDK ZIP without a browser compile step.
- Compilation is on-device after an explicit stop. There is no portal compile endpoint,
  capture upload, relay ingest, backend compiler, or capture-artifact storage.
- The canonical compiler (`crates/highlite-compiler`) remains the only keyframe selector,
  annotator, reporter, and summarizer. The browser runtime does not fork those rules.
- The browser does not run speech-to-text. Narration stays audio unless the capture already
  has a transcript; transcription is a separate compiler/CLI step.
- Convex stores workspace and per-origin embed configuration only.
- Better Auth Organizations is the only source of membership and roles.

This is a development guide, not a deployment guide. Nothing here provisions, implies, or
authorizes a production deployment, custom domain, or cloud resources. The repository work
is local-only until a task explicitly asks for deployment. See
[Browser evidence compiler](../../docs/browser-evidence-compiler.md) for the v2 local-compile
contract, CSP requirements, failure semantics, seams, and open launch risks.

## Stack

- TanStack Start and TanStack Router with React 19 and TypeScript
- shadcn/ui primitives in `src/components/ui`, Tailwind CSS v4
- Better Auth 1.7.x through the official `@convex-dev/better-auth` component, using the
  local-install layout and its generated component schema
- The Better Auth `organization` plugin for organizations, members, roles, invitations,
  email verification, and password resets
- Convex for the workspace/embed database, the auth component, and authenticated functions
- Cloudflare Workers (Wrangler) for the portal runtime
- Cloudflare Email Sending (REST) for Better Auth email
- pnpm, oxlint, oxfmt, Vitest, and `convex-test`

## Before you start

- Node.js 22.12 or newer (the Better Auth CLI requires it), pnpm 12, and a Rust toolchain
  (the repository's root checks include Rust).
- Convex 1.25 or newer, with an account or a local Convex deployment.
- A Cloudflare account with Email Sending available and a sending domain on Cloudflare
  DNS. The operator must onboard the domain and satisfy the plan requirements in
  [Cloudflare Email Sending prerequisites](#cloudflare-email-sending-prerequisites); this
  repository neither enables Email Sending nor sends a live test message.
- A Cloudflare API token with the **Email Sending: Edit** permission. Keep it out of the
  repository and terminal logs.

Install workspace dependencies from the repository root:

```sh
pnpm install
```

A working v2 browser compiler needs the Rust WebAssembly target:

```sh
rustup target add wasm32-unknown-unknown
```

If Rust comes from a distribution package, install the distribution's
`wasm32-unknown-unknown` standard-library package instead. Root typechecks and tests,
including `pnpm check`, do not build the browser compiler and do not need the target.
`build` and `deploy:dry-run` fail without it. `dev` warns and can start with the JavaScript
bundles only, but v2 compilation then has no compiler and fails visibly; install the target
for real v2 work.

The embed build script is `apps/portal/scripts/build-embed.mjs`; it calls
`apps/portal/scripts/build-wasm.mjs` and copies the workspace wasm cdylib to
`public/embed/compiler-v2.wasm`. For layout-only work that does not need a working compiler,
`node apps/portal/scripts/build-embed.mjs --skip-wasm` (or
`HIGHLITE_ALLOW_MISSING_WASM=1`) builds only the v1 and v2 JavaScript bundles. Set `CARGO` to
select a different cargo binary, or `HIGHLITE_WASM_PACKAGE` only when choosing a different
workspace wasm crate; leave the package override unset normally.

## 1. Install the Better Auth Convex component locally

Use the official Convex component with the **local install** layout, not the default
component install. Local install keeps the Better Auth schema in this repository, lets
schema-related plugin options work, and makes the organization tables visible to Convex
functions.

Pin Better Auth to the 1.7 line used by the component; this repository currently pins
`better-auth` and the `auth` CLI at 1.7.28. Keep the CLI at the same minor as the
installed package.

The local-install shape is:

1. Define the component in `convex/betterAuth/convex.config.ts` with
   `defineComponent("betterAuth")`.
2. Register that local definition in `convex/convex.config.ts` with `app.use(betterAuth)`.
3. Keep a static `auth` export in `convex/betterAuth/auth.ts` solely for schema
   generation. Do not import environment-dependent runtime code into that file.
4. Generate the component schema with the installed `auth` CLI. The command below uses
   the app-local binary and writes the generated component schema in place:

   ```sh
   pnpm --filter @highlite/portal exec auth generate \
     --config convex/betterAuth/auth.ts \
     --output convex/betterAuth/schema.ts
   ```

   Add `--yes` when overwriting the schema in a non-interactive run. There is no package
   script for this step; `codegen` does not regenerate the component schema.

   Commit the generated `schema.ts` as produced. Never hand-edit or reorder the
   organization, member, invitation, session, account, or verification tables, and never
   copy the plugin's lifecycle code into app code.

5. Configure `createClient` for the local component with `local: { schema }`, export the
   adapter functions, and enable the plugin in the auth options:

   ```ts
   import { organization } from 'better-auth/plugins';

   plugins: [
     organization(),
     // the Convex plugin is also required
   ];
   ```

6. Wire the TanStack Start auth proxy (`/api/auth/...`) and its server utilities to the
   Convex deployment. Follow the official Convex + Better Auth TanStack Start guide for
   the exact helper names; do not invent a parallel auth transport.

Better Auth remains the owner of organization and invitation lifecycle. Do not add
app-side members, invitations, sessions, or verification tables, and do not implement
invite acceptance, verification, reset, or role changes by hand. If the schema needs to
change, change the Better Auth/plugin configuration, run the CLI, and commit the
regenerated schema.

### Organization model

The portal requires an active organization for every user: it never invents a personal
workspace. A user may create an organization and becomes its owner; owners and admins can
write embed configuration, members can read it. Invitations are created and accepted through
the organization plugin.

If a user has no active organization, the portal asks them to create or select one and
must not fall back to a demo or anonymous tenant.

## 2. Configure Cloudflare Email Sending for auth mail

Better Auth sends three kinds of mail through a single Cloudflare Email Sending sender:
verification, password reset, and organization invitations. Do not add Resend, SMTP, or a
second provider.

### Cloudflare Email Sending prerequisites

Cloudflare Email Sending is in beta ([changelog](https://developers.cloudflare.com/email-service/platform/changelog/)).
The operator must provide:

- A sending domain that uses **Cloudflare DNS** and is onboarded under **Compute > Email
  Service > Email Sending > Onboard Domain**. Cloudflare adds bounce (MX), SPF, DKIM,
  and DMARC records; DNS changes can take time to propagate.
- A plan that can reach the recipients. On the **Workers Free** plan, Email Sending sends
  only to **verified destination addresses** in the account. Sending to arbitrary
  recipients requires the **Workers Paid** plan.
- A Cloudflare API token with the **Email Sending: Edit** permission on the account that
  owns the onboarded domain.

See Cloudflare's [send-email guide](https://developers.cloudflare.com/email-service/get-started/send-emails/),
[domain onboarding](https://developers.cloudflare.com/email-service/configuration/domains/),
[pricing](https://developers.cloudflare.com/email-service/platform/pricing/), and
[API token guide](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/).
This repository does not enable Email Sending, create DNS records, or perform a live
delivery.

The sender calls the Cloudflare REST API:

```text
POST https://api.cloudflare.com/client/v4/accounts/{account_id}/email/sending/send
Authorization: Bearer <CLOUDFLARE_EMAIL_API_TOKEN>
```

Use the `from` address from `AUTH_EMAIL_FROM`. That address must belong to the onboarded
sending domain. Keep the API token on the Convex deployment; it must never reach the
browser, the Worker bundle, Wrangler configuration, or logs.

### Convex deployment environment

Set these on every Convex deployment that runs auth. Use the Convex dashboard or CLI, and
do not print values.

| Variable                     | Purpose                                               | Secret?           |
| ---------------------------- | ----------------------------------------------------- | ----------------- |
| `SITE_URL`                   | Canonical portal origin used for links and callbacks  | No                |
| `BETTER_AUTH_SECRET`         | Better Auth signing/encryption secret                 | Yes               |
| `CLOUDFLARE_ACCOUNT_ID`      | Cloudflare account for Email Sending                  | No                |
| `CLOUDFLARE_EMAIL_API_TOKEN` | Cloudflare API token allowed to send email            | Yes               |
| `AUTH_EMAIL_FROM`            | Onboarded sender address for auth mail                | No                |
| `CONVEX_SITE_URL`            | Built-in Convex `.site` origin; set by the deployment | No; do not set it |

`pnpm --filter @highlite/portal exec convex env set NAME` targets the currently selected
dev deployment by default. Add `--prod` for the project's production deployment, or
`--deployment <name|reference>` for another deployment (including
`--deployment local`). Set values on the same deployment whose URLs are in `.env.local`;
do not assume the default dev deployment is the intended target. Omit the value to enter a
secret interactively instead of putting it in shell history.

Locally, `SITE_URL` is the exact origin printed by the portal dev server, normally
`http://localhost:3000`. In any other environment it is the canonical portal origin, not
a wildcard or a preview URL. Better Auth links break if it disagrees with the browser
origin.

Generate `BETTER_AUTH_SECRET` with a cryptographically secure method such as
`openssl rand -base64 32`, then set it through the dashboard or a command that does not
echo it. Never reuse a development secret in another deployment.

`CONVEX_SITE_URL` is supplied by Convex. Do not define, override, or copy it into the
portal environment.

## 3. Configure the portal environment

Copy the checked-in example and fill in one environment's pair:

```sh
cp apps/portal/.env.example apps/portal/.env.local
```

Hosted Convex deployments use the `.convex.cloud` and `.convex.site` origins:

```dotenv
VITE_CONVEX_URL=https://your-deployment.convex.cloud
VITE_CONVEX_SITE_URL=https://your-deployment.convex.site
```

A local Convex backend typically uses these loopback origins:

```dotenv
VITE_CONVEX_URL=http://127.0.0.1:3210
VITE_CONVEX_SITE_URL=http://127.0.0.1:3211
```

| Variable               | Where it lives           | Purpose                                      | Secret?           |
| ---------------------- | ------------------------ | -------------------------------------------- | ----------------- |
| `VITE_CONVEX_URL`      | `apps/portal/.env.local` | Convex client URL: `.cloud` or local `:3210` | No; do not commit |
| `VITE_CONVEX_SITE_URL` | `apps/portal/.env.local` | Convex auth URL: `.site` or local `:3211`    | No; do not commit |

Use **both values from the same intended environment**. `.convex.cloud` and `.convex.site`
are hosted origins; `http://127.0.0.1:3210` and `http://127.0.0.1:3211` are the usual
local backend pair. Do not mix a hosted URL with a loopback URL, or mix two different
deployments. If the local backend prints different ports, use its actual pair.

`convex dev` normally writes the pair. Confirm both are present without printing the file;
if either is missing, copy **both** URLs from the same deployment's CLI output or dashboard
and restart Vite. Do not add a fallback that guesses a deployment URL.

The Worker build inlines these public values. Do not build a production Worker with a
`.env.local` that points at a dev or local deployment; match the build environment to the
intended deployment.

`.env.example` contains placeholders only. `.env.local` and other `.env.*` files are
git-ignored; never print their contents while debugging.

## 4. Run the portal locally

Start the Convex development loop from the repository root:

```sh
pnpm --filter @highlite/portal exec convex dev
```

The first successful run pushes the schema and functions (including the local Better Auth
component) and writes the deployment URLs. Keep it running while you edit Convex code.
The component schema must already be generated and committed; regenerate it whenever the
Better Auth version or organization options change.

In a second terminal:

```sh
pnpm --filter @highlite/portal dev
```

This is the package's local development script. Open the URL it prints.

Useful checks:

```sh
pnpm --filter @highlite/portal build
pnpm --filter @highlite/portal preview   # Vite preview of the build
pnpm --filter @highlite/portal start     # alias of preview
pnpm --filter @highlite/portal embed:build
pnpm --filter @highlite/portal embed:verify
pnpm --filter @highlite/portal deploy:dry-run
pnpm --filter @highlite/portal cf-typegen
pnpm --filter @highlite/portal typecheck
pnpm --filter @highlite/portal test
pnpm --filter @highlite/portal check
pnpm --filter @highlite/portal codegen
```

`preview` and `start` both run `vite preview`; neither is a production server. `build` and
`deploy:dry-run` require the `wasm32-unknown-unknown` target described above. `dev` builds
the JS bundles even when the target is missing, but logs a warning and cannot compile in v2
without it. `embed:build` and `embed:verify` also need the target. `typecheck`, `test`,
`check`, and `preview` do not build the WASM; keep the real-WASM parity test opt-in so
ordinary checks stay target-free. `embed:verify` is that opt-in check: it builds the WASM,
checks the shared capture and form-report golden output, and renders a PNG.

Run the root `pnpm check` before committing; it includes the portal typecheck and test
scripts as well as the repository formatting, lint, and Rust checks. Root aliases are
`pnpm typecheck:portal`, `pnpm test:portal`, `pnpm codegen:portal`, and `pnpm check`.
Package scripts are owned by the app/infra owners: use the scripts in
`apps/portal/package.json` and do not invent replacements.

### Worker build check

The portal targets Cloudflare Workers. Keep the Wrangler compatibility date current and
avoid Node-only server APIs. Validate the Worker bundle with the checked-in script:

```sh
pnpm --filter @highlite/portal deploy:dry-run
```

It builds the portal and runs `wrangler deploy --dry-run` with output under
`.wrangler/dry-run`; it does not publish. It is not part of `check`, so run it separately
after Worker or Wrangler changes. Do not run a real deploy, create a Worker, attach a
domain, or add CI secrets as part of local repository work.

After changing Wrangler configuration or bindings, run:

```sh
pnpm --filter @highlite/portal cf-typegen
```

This runs `wrangler types` and writes `worker-configuration.d.ts` by default. Treat that
file as generated: commit it as the tooling produces it and do not hand-edit it.

### Verify the wiring

1. Sign up. The verification email should arrive through Cloudflare Email Sending; follow
   its link and sign in.
2. Create an organization. Confirm the creator is the owner and that it becomes active.
3. Invite a second user. Confirm the invitation email arrives, the link opens the portal,
   and accepting it adds the user to the organization.
4. As a member, confirm configuration is readable but embed writes are rejected.
5. As an owner or admin, confirm embed writes succeed.
6. Sign in as a user in another organization and confirm no workspace, embed, or document
   from the first organization is visible.
7. Switch organizations in the same session. A stale request must be rejected with
   `workspace_changed` (or an empty list) and must not write either workspace.
8. Request a password reset and confirm the reset email works.
9. Sign out and reload; tenant data must not render.
10. If `SITE_URL`, the Cloudflare mail configuration, or a session is invalid, auth and
    tenant calls must fail closed. Fix the configuration; do not add an auth bypass.

### Verify the auth rate limiter

The limiter is enabled explicitly with database-backed counters; confirm the configured
values in `convex/auth.ts` rather than assuming them. It is a coarse availability control,
not an authorization boundary: auth decisions still come from Better Auth and the current
member row. Before relying on the limits outside local development, check the real request
path; this needs no new secret or service.

1. Treat forwarded client-IP headers as untrusted on the public Convex `.site` endpoint.
   The portal's Worker proxy deliberately does not rewrite them, and a caller can reach
   `.site` directly, so a forwarded address proves nothing there. Never derive identity or
   authorization from one.
2. Check which limiter key the runtime resolves. A previous local real test showed that
   when no client IP was available, requests fell back to a shared limiter bucket, so one
   client's attempts could consume another's budget. That is availability behavior, not
   per-client protection.
3. With two controlled legitimate clients (for example, two browsers or profiles), verify
   the limit applies per client where the runtime resolves distinct keys, and confirm that
   exhausting one does not unexpectedly block the other. If both resolve to one key, record
   that shared-bucket behavior instead of assuming isolation.
4. Use only those two clients and their normal sign-in/sign-up flow. Do not probe the
   limiter with hostile or high-volume traffic.
5. If a trusted-proxy guard is added later, test that requests sent directly to the Convex
   `.site` endpoint cannot bypass it. Until such a guard exists, do not describe the current
   limiter as one.
6. Keep the proxy a same-origin facade. Limiter or IP-handling changes must not alter the
   tenant helper or make request headers an auth source; session and membership checks stay
   in Convex.

Record the environment, request path, resolved key, and observed limits for the run.

## Architecture and security model

- **Better Auth Organizations is the source of truth for tenancy.** The organization
  plugin owns organizations, membership, roles, invitations, verification, and resets.
  Convex does not mirror members or invitations.
- **The Better Auth component is installed locally.** Its schema is generated by the
  Better Auth CLI from the configured plugins. Treat it as generated; never hand-write
  organization, member, invitation, session, account, or verification tables.
- **One Convex workspace per organization**, keyed by the validated organization ID. The
  idempotent `workspaces.ensure` mutation materializes the caller's own workspace; it
  accepts `expectedOrgId` only as an equality assertion, never as a tenant selector.
  Embeds belong to a workspace and are scoped by an exact website origin.
- **Every private tenant read/write validates the Better Auth session and current
  membership server-side.** The shared helper in `convex/lib/tenant.ts` validates the
  session through the component, resolves the active organization, and loads the caller's
  current member row to obtain the role. It never trusts a role from a JWT, a signed claim,
  the client, or an earlier session. A removed or demoted member loses access immediately.
- **Owner/admin writes, member reads, for now.** Embed creation/removal requires the
  organization plugin's owner or admin role; listing/reading configuration requires
  current membership. The only non-privileged mutation is the idempotent workspace
  bootstrap.
- **Tenant selection is server-derived; `expectedOrgId` is only an assertion.** The
  server derives the organization and membership from the validated session. UI calls also
  send `expectedOrgId`; a mismatch throws `workspace_changed` (the list query returns
  `null`) before any workspace/embed read or write. It never selects or overrides a
  tenant. Fetching by `_id` alone is still not enough.
- **No Clerk and no role-claim authorization.** Do not decode a role from a token, add
  Clerk, or build a second membership system. The Better Auth component and current member
  row are the only tenancy sources.
- **Fail closed.** Missing/invalid session, missing active organization, absent member
  row, or unknown role throws a structured error. There is no demo tenant, anonymous
  workspace, or dev auth switch.
- **Public embed output is minimal.** The public `GET /api/embed-config?key=...` endpoint
  matches the publishable key plus the exact normalized request origin and returns only
  `{ metadata }` for a valid match, `null` for no match, and a small 4xx for malformed
  input. The backend `embeds.publicConfig` lookup is constrained to that same
  `{ metadata }` DTO. It never returns organization IDs, workspace IDs, auth-provider IDs,
  name/origin fields, member data, document IDs, or credentials. The public key is
  publishable and **cannot authenticate ingest**; this milestone has no ingest endpoint.
- **Public metadata is public.** `embeds.metadata` is returned to unauthenticated browsers
  for the matching origin. Do not put secrets, tokens, user data, or capture content in
  it.
- **Embed policy has one owner.** `convex/lib/embedPolicy.ts` owns origin, public-key, and
  bounded metadata rules. `convex/lib/validation.ts` adapts them to Convex errors, and
  `src/lib/embed.ts` adapts them to browser errors; neither restates the bounds.
- **No capture data in Convex.** Configuration only.

**Organization-switch behavior:** the Convex provider stays mounted; the workspace data
subtree is keyed by the Better Auth active organization. After a switch, a request can
briefly still carry the previous active organization, so a post-switch list waits until
the validated session's organization matches its `expectedOrgId` and returns `null`
(rendering the switching state) until it does; writes reject a mismatch with
`workspace_changed` before touching data. The validated session and current membership
still select the tenant, so a stale request can only reach the old organization, never the
newly selected workspace. `expectedOrgId` is the stale-UI guard, not an authentication
source.

See [`AGENTS.md`](./AGENTS.md) for the implementation rules and the shared helper/error
patterns.

## Embed and capture

The portal generates a script snippet for an exact origin. Generated snippets load the
**v2** runtime, which compiles the finished capture locally:

```html
<script
  defer
  src="https://portal.example.com/embed/v2.js"
  data-highlite-key="pk_your_publishable_key"
></script>
```

`/embed/v2.js` is the default integration. It captures with the standalone SDK, then loads
the canonical Rust compiler from `/embed/compiler-v2.wasm` into a Blob Worker **after stop**
and compiles on the device. The SDK's existing ZIP export packages the compiled manifest,
summary, ordered `report.json`, optional `analysis.json`, the frames Rust selected, cropped,
and annotated, and optional reviewer `comments.txt` from the review. Nothing is uploaded to
the portal, Convex, a relay, or a compile service. If compilation fails, the review labels
the result **Raw capture — not compiled** and the ZIP remains the **raw** capture.

`/embed/v1.js` remains the legacy **raw** runtime for existing snippets. It captures and
exports the SDK ZIP without compiling in the browser, has no compile status or review
overlay (and therefore no comments field), and keeps its raw-only `highlite-session.zip`
download and labeling:

```html
<script
  defer
  src="https://portal.example.com/embed/v1.js"
  data-highlite-key="pk_your_publishable_key"
></script>
```

Both paths are versioned runtime paths, not a published CDN. Treat `v1` and `v2` as
versions: publish a new path for breaking changes instead of repurposing an existing one.
Do not use an unversioned `latest` artifact. A host that cannot meet the v2 CSP can install
v1 explicitly; v2 must not fall back silently and label a raw capture as compiled. See
[Browser evidence compiler](../../docs/browser-evidence-compiler.md) for the full contract.

The runtime defaults to floating UI, explicit user-started capture, permission-prompted
frames, interactions on, form values off, no relay/upload, and microphone off. Microphone
narration is opt-in only:

```html
<script
  defer
  src="https://portal.example.com/embed/v2.js"
  data-highlite-key="pk_your_publishable_key"
  data-highlite-microphone="true"
></script>
```

- Capture starts only from the SDK's explicit start control (or an intentionally wired
  user gesture). Do not auto-start on page load, and do not load the compiler before stop.
- The runtime fetches only public metadata from
  `https://portal.example.com/api/embed-config?key=...` with the browser's real
  `Origin`. The publishable key identifies configuration; it is not authentication.
  `Origin` only scopes the public bootstrap for normal browser clients and can be set by
  terminal/non-browser clients; it never authenticates tenant reads or writes.
- At session start the runtime hands sanitized public metadata to the SDK's supported
  `metadata(scope, values)` API. The SDK writes the legacy `embed` context chunks, so the
  capture wire format and existing consumers are unchanged; the portal runtime has no second
  metadata encoder. Public metadata restrictions still apply.
- v2 compilation happens in a Blob Worker after the capture stops. The WASM asset is
  served by the portal, but the capture, frames, audio, manifest, and compiled output stay
  in browser memory. The worker is not an upload path.
- After the v2 bundle is fully compiled, a Shadow DOM review overlay shows only the final
  frame images that will be in the ZIP, in order in one horizontal, scroll-snapped row, and
  offers two decisions: **Save compiled ZIP** (`highlite-session-compiled.zip`) or
  **Discard**. Native swipe/scroll moves the row;
  **Previous**/**Next** controls appear only when it overflows and the named rail is
  keyboard-operable, while comments keep their caret keys. The review derives the raw fallback
  label from the bundle's processing marker, not from transient progress; a compiled marker
  carries the compiler name and version from the WASM compiler's existing provenance. The
  normal compiled review adds no state badge and no ready or saved confirmation. The ZIP is
  prepared locally without downloading; only activating the native save link downloads it.
  On a surfaced compile failure the SDK fallback bundle has no compiled marker, so the same
  review is labelled **Raw capture — not compiled**, offers **Save raw ZIP**
  (`highlite-session-raw.zip`), and contains the raw capture. The overlay keeps only concise
  preparing progress while save is unavailable, a preparation failure with retry, and that
  required raw fallback label around the title, screenshots, optional comments, and actions.
  Nothing is uploaded in either case. The review also offers one optional general-comments
  field; non-empty UTF-8 text is held in memory until save and written to `comments.txt` in
  whichever ZIP is saved, while empty or whitespace-only input is omitted. Save and discard
  remain the only decisions, and comments are never uploaded. `comments.txt` is reserved in
  the browser archive mapping, so a media artifact with that name is renamed. Discard clears
  the SDK's stopped bundle, clears the comments, and revokes preview and ZIP object URLs.
- v2 does not run speech-to-text in the browser. Use an existing manifest transcript if
  present; otherwise narration remains audio and transcription is a later compiler/CLI
  step. Do not imply v2 produced a transcript it did not produce.
- If the worker, WASM asset, WebAssembly instantiation, or CSP fails, surface the known
  failure. Do not present the raw capture or ZIP as compiled, and do not silently switch
  to v1 or a remote compiler.
- **Screenshot stills are not pixel-redacted.** `formValues: false` only prevents
  form-value collection; it does not blur, mask, or redact captured pixels. Review the
  chosen surface before sharing.
- **The browser chooses the captured tab, window, or screen.** The portal and snippet
  cannot silently select or switch the browser's share target; that choice remains with
  the person in the browser picker.
- **Microphone is off by default.** The embed requests it only when the site opts in with
  `data-highlite-microphone="true"`; omit that attribute to avoid an audio prompt.
- **Captures stay in browser memory until download.** This slice does not persist or upload
  a capture. Reloading or navigating away can discard an unexported session. Reviewer
  general comments are also memory-only until save, are omitted when whitespace-only, and are
  never uploaded; discard clears them.
- Keep `capture.formValues` off. The portal and embed must not collect sensitive form
  values, and the embed's own UI must not add fields for secrets or credentials.
- The compiler applies structured value and URL rules, not generalized PII detection. The
  SDK omits values unless the embed opts in, always excludes sensitive fields, and omits
  query strings by default; `crates/highlite-compiler/src/sanitize.rs` strips credentials,
  query strings, and fragments from known URL fields and drops uncaptured form values without
  modifying the raw capture. This is deterministic structured-data hygiene, not
  anonymization of pixels or free text.
- Capture requires a secure context: HTTPS, or a loopback origin such as
  `http://localhost`, `http://127.0.0.1`, or `http://[::1]`. Arbitrary plain HTTP origins
  are not supported.

### CSP and embedding

Use exact CSP origins, never `*`. A v2 host also needs the WebAssembly and Blob Worker
permissions:

```http
# Customer page response
Content-Security-Policy:
  script-src 'self' https://portal.example.com 'wasm-unsafe-eval';
  connect-src 'self' https://portal.example.com;
  worker-src blob:;
```

- The v2 runtime is loaded from the portal origin, so `script-src` must allow that exact
  origin.
- `'wasm-unsafe-eval'` is the narrow permission for WebAssembly compilation. Do not
  recommend or add `unsafe-eval`; a host that cannot allow `'wasm-unsafe-eval'` cannot run
  v2 compilation and should install v1 explicitly.
- `worker-src blob:` is required because v2 creates its compiler worker from a Blob. Do
  not add `blob:` to `script-src` just for the worker.
- The runtime fetches `/api/embed-config` and `/embed/compiler-v2.wasm` from the portal, so
  `connect-src` must allow the portal origin. The host page does not need a direct Convex
  or Better Auth connection for this snippet; the portal route performs that lookup
  server-side.
- `/embed/compiler-v2.wasm` is public code, not capture data. `public/_headers` serves it as
  `application/wasm` with `Access-Control-Allow-Origin: *` (no credentials),
  `Cross-Origin-Resource-Policy: cross-origin`, and cache revalidation
  (`Cache-Control: public, max-age=0, must-revalidate`), not immutable caching: the path
  stays fixed across compiler versions, and the worker fetches it with `cache: 'no-cache'`
  so a new build is not pinned by an old page. Vite dev uses `no-cache`; Vite preview mirrors
  the revalidation and CORS headers because it does not read `public/_headers`.
- The public config route still returns `Access-Control-Allow-Origin` only for the exact
  embedding origin it verified. Do not broaden that route to `*`; the wildcard above applies
  only to the fixed static compiler asset.
- The source SDK and the v2 review overlay inject inline Shadow DOM styles. A strict CSP
  needs an appropriate `style-src` strategy (for example hashes that cover both style sheets,
  or a scoped policy); do not broadly recommend `unsafe-inline`. A hash-based policy pins
  exact stylesheet bytes, including the review overlay's general comments textarea styles,
  so a site that pins hashes must recompute them from the updated runtime styles on upgrade.
  This adds no new directive and no literal hash here.
- If the host uses nonce-only `script-src`, it must add the nonce to the embed script tag.
  The portal-generated snippet does not include a nonce. A nonce does not replace
  `'wasm-unsafe-eval'` or `worker-src blob:`.
- If the host embeds the **portal** in a frame (rather than only the SDK snippet), allow
  the portal origin in `frame-src` on the host. On the portal response, set
  `frame-ancestors` to the exact configured embed origins. Do not use a wildcard.
- If the portal serves its own CSP, its pages need a CSP entry for the Convex deployment
  origin (typically the `.convex.cloud` origin). The Convex browser client also opens a
  WebSocket, so include both `https://<deployment>.convex.cloud` and
  `wss://<deployment>.convex.cloud` in `connect-src`; for a local backend, pair
  `http://127.0.0.1:3210` with `ws://127.0.0.1:3210`. Auth calls can go through the
  portal's same-origin `/api/auth` proxy, so the browser does not need Convex deployment
  secrets. Add the `.convex.site` origin only if the browser contacts it directly.
- Register exact embed origins. Subdomains, paths, queries, fragments, credentials, and
  wildcards are not accepted by the origin normalizer. Plain HTTP is allowed only for
  loopback development.

## Testing

Backend tests use `convex-test` with Vitest. Frontend tests are co-located under
`src/**/*.test.{ts,tsx}`; backend and integration tests live under
`convex/**/*.test.ts` and `tests/**/*.test.ts`. The Vitest projects run frontend tests in
`node` and Convex tests in `edge-runtime`.

Normal portal tests do not build or require the WASM target. Exercise the v2 boundary
through its compile interface with a fake compiler, and cover:

- lazy load only after stop, successful output mapping, worker/WASM/instantiation failure,
  secure-context rejection, over-limit compiled output before parse, and the rule that a
  failure never produces a compiled claim;
- the v2 review through `createEmbedReviewSession`: compile-gated opening, ordered frame
  Blobs, marker-driven compiled/raw copy and filenames, zero frames, the optional
  `comments.txt` general-comments file (whitespace-only omitted, no upload), discard/URL
  cleanup, failed ZIP retry, and stale completion after discard;
- a v1 regression proving the legacy runtime still exports the raw SDK ZIP and is not
  relabeled as compiled;
- a browser smoke test over a loopback secure context that loads `/embed/v2.js` under the
  documented CSP, confirms the compiler loads only after stop, and confirms a blocked
  `worker-src` or `'wasm-unsafe-eval'` policy shows a failure rather than a silent fallback.

`pnpm --filter @highlite/portal embed:verify` is the opt-in real-WASM check. It builds the
WASM and checks golden parity: compiles `fixtures/capture.json` and asserts the canonical
bundle/keyframes, compiles `fixtures/form-capture.json` and asserts its report, asserts that a
sensitive marker in the form fixture never appears in the compiled output, and renders a PNG.
The inline-worker test skips when `public/embed/compiler-v2.wasm` is absent. Extend these for
CLI parity; PNG bytes need not match if the encoders differ, but the evidence must. Do not
make the default `test` or root `pnpm check` build the WASM.

Authorization tests must exercise a real Better Auth component/session or a fixture that
creates the session and current member row. Do not fabricate a role claim or test a
signed-in role guess. Cover at least:

- no session, invalid session, no active organization, and a user who is not a member;
- member reads allowed, member privileged writes rejected, owner/admin writes allowed (the
  idempotent workspace bootstrap is the one member-callable mutation);
- `expectedOrgId` equality only: a stale/mismatched assertion returns `workspace_changed`
  (or the documented null) before any read/write, and never selects a different tenant;
- cross-organization isolation, including fetching another organization's workspace/embed
  by ID and switching organizations without touching the previous workspace;
- exact origin normalization (HTTPS, loopback HTTP, paths, queries, credentials, and
  non-loopback HTTP rejection);
- public lookup unknown key/origin mismatch, and a DTO assertion that excludes tenant IDs,
  auth-provider IDs, member data, and credentials.

If a hosted ingest path is ever accepted, add a separate acceptance test proving compiled
bundles and capture artifacts (ZIP contents, keyframes, media) are never publicly listed or
retrievable. This milestone has no ingest endpoint or artifact hosting.

`convex-test` is a mock and does not enforce every real backend or Better Auth session
behavior, so also smoke-test the real browser flow after auth or tenancy changes.

## Agent/Convex AI files

The Convex CLI can maintain its own agent guidance:

```sh
pnpm --filter @highlite/portal exec convex ai-files install
```

Run it only when needed. It refreshes a Convex-managed section in `apps/portal/AGENTS.md`,
writes `convex/_generated/ai/guidelines.md`, and may install agent skills. Review the
diff, keep the manual rules outside the managed section, and never hand-edit generated
guidelines or `convex/_generated/**`.

Generated bindings and build outputs:

- Track `src/routeTree.gen.ts`, `convex/_generated/**`, the generated Better Auth
  component schema (`convex/betterAuth/schema.ts`, plus any generated schema split), and
  `worker-configuration.d.ts` from `cf-typegen`; these are generated and should be
  committed as the tooling produces them.
- Ignore build outputs under `public/embed/`: the generated v1 and v2 runtimes, their
  source maps, and `compiler-v2.wasm`; plus `dist/`, `.output/`, and `.wrangler/`.
- Never hand-edit either category. Regenerate bindings or generated schemas with
  `codegen`, `cf-typegen`, or the installed `auth` CLI and let the build recreate outputs.

## Troubleshooting

**`useConvexAuth()` stays false after sign-in.** Confirm the TanStack Start `/api/auth`
proxy is mounted, `convex/auth.config.ts` uses the Better Auth provider, the Convex
deployment has `SITE_URL` and `BETTER_AUTH_SECRET`, and `.env.local` has `VITE_CONVEX_URL`
and `VITE_CONVEX_SITE_URL` from the **same** environment (hosted `.cloud`/`.site`, or local
`:3210`/`:3211`). Restart `convex dev` and Vite after changing deployment configuration.
Use Convex's auth state for readiness, not Better Auth's session hook.

**Auth still fails after setting Convex variables.**
`pnpm --filter @highlite/portal exec convex env set` writes to the currently selected dev
deployment by default. Confirm the target matches the URLs in `.env.local`; use `--prod` or
`--deployment <name|reference>` when it does not. List names only, for example
`pnpm --filter @highlite/portal exec convex env list --names-only --deployment <name>`, and
never print values.

**"No active organization" or a missing member error.** The user has no active Better Auth
organization, or has no current member row in it. Have them create or select an
organization and confirm membership through the plugin. Do not add a fallback tenant.

**An invitation fails or the email never arrives.** Confirm the sending domain is onboarded
for Cloudflare Email Sending on the account that owns the token, `AUTH_EMAIL_FROM` is on
that domain, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_EMAIL_API_TOKEN` are set on the
correct Convex deployment, the token has **Email Sending: Edit**, and `SITE_URL` matches
the origin users open. The Workers Free plan can send only to verified destination
addresses; arbitrary recipients need Workers Paid. Check deployment logs without printing
the token. Do not add another email provider.

**Verification or password reset mail fails.** It uses the same Cloudflare sender and
deployment variables as invitations. Fix the onboarded domain, sender, token permission, or
plan; do not disable verification as a workaround.

**Owner/admin write returns forbidden.** The caller's current member row in the active
organization does not have the owner or admin role. Recheck membership, refresh the
session, and retry. Do not bypass the server check or trust a role from the client.

**An organization switch shows `workspace_changed` or an empty list.** That is the
stale-organization guard. The validated session and `expectedOrgId` did not match yet; let
the switch settle, then retry or reload. Do not retry with an organization ID taken from UI
state.

**Origin is rejected.** Use a bare origin such as `https://app.example.com`, without a
path, query, fragment, credentials, or wildcard. Use HTTPS except for a loopback
development origin.

**`VITE_CONVEX_URL` or `VITE_CONVEX_SITE_URL` is undefined.** Run `convex dev`, then check
that `.env.local` has both names from the same environment. If the CLI wrote only one or
neither, copy both from the same deployment's CLI output or the Convex dashboard and
restart Vite. For a local backend, expect `http://127.0.0.1:3210` and
`http://127.0.0.1:3211`. Do not hardcode a deployment URL into committed config.

**Generated types or the Better Auth schema are stale.** Run
`pnpm --filter @highlite/portal codegen` for Convex/router bindings,
`pnpm --filter @highlite/portal cf-typegen` for Worker types, and the installed `auth` CLI
for the component schema:

```sh
pnpm --filter @highlite/portal exec auth generate \
  --config convex/betterAuth/auth.ts \
  --output convex/betterAuth/schema.ts \
  --yes
```

Commit the generated output; do not edit it by hand. Regenerate after changing Better Auth
or organization plugin options.

**The Worker dry-run fails.** Check the Wrangler compatibility date and remove Node-only
server dependencies. Run `pnpm --filter @highlite/portal deploy:dry-run`; it must not
publish anything. Use it as a build check, not a deployment.

**The portal build fails while building the v2 embed, or dev warns and v2 will not compile.**
Install the Rust `wasm32-unknown-unknown` target with
`rustup target add wasm32-unknown-unknown`, or install the distribution's equivalent
standard-library package. `build` and `deploy:dry-run` fail without it; `dev` continues with
JS only and logs a warning. Run `pnpm --filter @highlite/portal embed:verify` to check the
real WASM. Root typechecks and tests, `typecheck`, `test`, `check`, and `preview` do not
build it. Do not add a root wasm build just to make ordinary checks pass.

**v2 capture stops but nothing compiles, or the page reports a compile failure.** Confirm a
secure context, then check the host CSP: the portal origin in `script-src` and
`connect-src`, `'wasm-unsafe-eval'` in `script-src`, and `worker-src blob:`. Confirm the
WASM response has an `application/wasm` MIME type and is readable cross-origin by the
embedding worker. Surface the failure; do not add `unsafe-eval`, a remote compiler, or a
silent v1 fallback that is described as compiled.

**The v2 output has no transcript.** Expected: the browser compiler does not run
speech-to-text. Use an existing manifest transcript, or transcribe the captured audio later
with the compiler/CLI. Do not claim the browser produced a transcript it did not produce.

**The v2 output has no frames or is missing visual evidence.** The user may have denied
display capture, or the page never supplied pixels. The compiler reports missing visual
evidence rather than fabricating frames. Do not enable a capture surface the browser did not
approve.

**Capture or microphone fails.** Use HTTPS or a loopback origin, start from a user
gesture, and check the host page's CSP for the portal origin that serves `/embed/v2.js` (or
the legacy `/embed/v1.js`). If a portal frame is used, check both `frame-src` and the
portal's `frame-ancestors`.

## Security notes

- Never print or commit secrets. Do not run commands that dump environment values into
  shared logs.
- This guide creates local development configuration only. It does not configure
  production Convex, Cloudflare hosting, DNS, CI secrets, or a deployment.
- Better Auth and Cloudflare Email Sending require operator configuration, including a
  onboarded sending domain. Missing configuration fails closed.
- Authentication is permanent. There is no development bypass or fallback organization.
- The embed public key is publishable configuration, not an ingest credential. Keep the
  public DTO minimal and secret-free.
- v2 compilation runs on-device after stop. It does not upload a capture or compiled bundle,
  transcribe narration, or pixel-redact captured stills.
