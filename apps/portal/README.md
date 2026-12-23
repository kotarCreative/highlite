# Highlite portal

`apps/portal` is the portal for Highlite workspaces, per-origin browser embeds, and the
workspace's authenticated, read-only Sessions view. It is built with TanStack Start, React,
TypeScript, shadcn/ui, Better Auth Organizations, Convex, and Cloudflare Workers.

The portal-served embed has one current flow: after an explicit, permission-backed start and a
clear pre-recording disclosure, the browser records raw source. The user deliberately
activates the in-embed **Stop & upload**, which ends capture and submits the source once to the
portal's Convex `.site` route `/api/capture-upload`, where it is transiently queued. The
portal embed does not compile in the browser, does not show a separate Send/review control,
does not save a local ZIP, and does not send to a relay. The upload endpoint and token are
mandatory operator configuration; if either is missing or mismatched, the embed fails visibly
instead of falling back to another mode. The legacy Sessions view is a separate authenticated
read path over one dedicated v2 relay and is not fed by the portal embed.

Labels used in this guide:

- **Current (portal embed)** — explicit recording start, **Stop & upload**, Convex raw-source
  upload, transient queued source.
- **Superseded plan (portal embed local compile/relay)** — the earlier browser-compile,
  separate review/Send, local-save, and optional `data-highlite-relay-*` delivery. It is not a
  portal embed mode; do not recommend or configure it.
- **Legacy/separate (Sessions relay reads)** — the existing authenticated relay read gateway.
  It remains for stored relay sessions and is not connected to the portal embed.
- **Standalone/CLI (separate)** — SDK/CLI/desktop/native clients and the canonical
  compiler/relay paths outside the portal embed.

## Status: local milestone

- **Current portal embed.** After an explicit, permission-backed start, the embed records raw
  source. A visible disclosure before recording states that **Stop & upload** ends capture and
  submits the source to the site's configured private Convex storage. That deliberate action
  starts exactly one upload attempt; there is no upload during recording, on a cancelled
  start, on permission denial, on lifecycle cancellation, or on unload. There is no separate
  Send/review control and no browser compilation, local save, or relay path. The canonical
  attributes are `data-highlite-upload-endpoint` (exact `<convex.site>/api/capture-upload`) and
  `data-highlite-upload-token` (the automatic `s1_...` site capability). The endpoint and one
  deployment-wide signing key are required; missing or malformed configuration is a visible
  failure. Owners/admins copy the ready-to-paste snippet as-is; there is no per-site token to
  create, fetch, or paste.
- **Superseded portal embed plan.** The earlier v2 local-compile, separate review/Send, local
  `highlite-session-*.zip` save, and optional direct-to-relay flow are not portal embed modes.
  They must not be offered as fallbacks or alternatives. The repository still contains that
  older code; treat it as migration debt, not a supported flow.
- **Current upload behavior.** Deliberate **Stop & upload** starts exactly one upload attempt;
  there is no upload on start, cancellation, lifecycle cancellation, or unload. A failure
  stays visible with a manual retry; there is no automatic retry. The browser sends one stable
  UUID per source and reuses it on a manual retry; the endpoint is idempotent, bounded to
  50 MiB, and returns a transiently queued source. The shared SDK budget stops continuous
  source video at 8 MiB or two minutes and reports that it was truncated, while the completed
  capture remains uploadable. The upload flow warns as the archive approaches 50 MiB and a
  provably oversized archive fails before the ZIP is built, without offering a retry. The
  upload is not compiled, transcribed, or processed in this flow, and it is never labelled as
  any of those.
- **Canonical compiler.** `crates/highlite-compiler` remains the only keyframe selector,
  annotator, reporter, and summarizer for standalone/CLI/server work. The portal embed does
  not fork those rules or run a browser compiler. The v2 relay remains separate for legacy
  standalone clients; its `/v1/sessions` and `/v2/sessions` routes are not portal embed
  destinations.
- **No browser speech-to-text.** The portal embed uploads raw source and does not transcribe.
  Narration stays audio unless the source already contains a transcript; transcription is a
  separate processor/compiler/CLI step.
- **Legacy Sessions view.** The workspace Sessions view is authenticated and read-only. Any
  current member can list stored relay sessions, open the detail, view frames, and download a
  bundle. The Worker holds the relay read token server-side and rechecks live membership on
  every request. It is not the portal embed queue and never receives the raw upload.
- **Queued portal sources.** Each queued source belongs to the workspace
  that registered its site; current members of that workspace see their own queue and nothing
  from another organization. Sources are labelled `queued`, never as processed, compiled, or
  relay sessions. Isolated Convex HTTP/storage checks passed against real loopback Convex, and
  the synthetic Chromium smoke passed against a simulated capture stream and a mock upload
  edge; neither is a hosted end-to-end deployment.
- **Server-processed recordings.** An optional [private capture processor](#processing-portal-recordings)
  compiles queued portal uploads and serves selected frames with their associated narration to
  authenticated workspace members. It is separate from the legacy relay.
- Owners and admins manage sites and team invitations in the Admin area, including inviting
  new admins; only an owner can grant or change the owner role. Members do not see site keys
  or private site configuration. The public `{ metadata }` embed-config DTO is unchanged.
- Convex stores workspace and per-origin embed configuration plus the current temporary raw
  source and its queued metadata; it does not store compiled output or relay data.
- Better Auth Organizations is the only source of membership and roles.

This is a development guide, not a deployment guide. It does not provision, imply, or authorize
a production deployment, custom domain, hosted relay, or cloud resources, and it does not
perform a deployment. The legacy relay and Sessions read gateway are between the site operator
and a relay they run, separate from the portal embed upload. The gateway variables below are
documented as placeholders only. For an optional staging example plus a production rollout
outline that keeps staging and production Worker names, Convex deployments, relays, data, and
organization pins separate, see [the deployment runbook](../../docs/deployment.md). It is
preparation only and does not authorize a production launch. For the standalone/CLI
local-compile contract, CSP requirements, failure semantics, seams, and open launch risks,
see [Browser evidence compiler](../../docs/browser-evidence-compiler.md); that document does
not define a portal embed compile mode.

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

The raw-upload `/embed/v2.js` does not use WebAssembly. The portal release build still
packages the separate [standalone compiler asset](../../docs/browser-evidence-compiler.md),
which needs the Rust WebAssembly target:

```sh
rustup target add wasm32-unknown-unknown
```

If Rust comes from a distribution package, install the distribution's
`wasm32-unknown-unknown` standard-library package instead. Root typechecks and tests,
including `pnpm check`, do not build the browser compiler and do not need the target.
`build` and `deploy:dry-run` need it for packaging. `dev` warns if it is missing and can
still serve the current raw-upload embed.

The embed build script is `apps/portal/scripts/build-embed.mjs`; it calls
`apps/portal/scripts/build-wasm.mjs` and copies the workspace wasm cdylib to
`public/embed/compiler-v2.wasm`. To build the current embed without that standalone asset,
`node apps/portal/scripts/build-embed.mjs --skip-wasm` (or
`HIGHLITE_ALLOW_MISSING_WASM=1`) builds only the v2 JavaScript bundle. Set `CARGO` to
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
workspace. A user may create an organization and becomes its owner. Owners and admins can
manage sites and team invitations, including inviting new admins; only an owner can grant or
change the owner role, using Better Auth's native creator-role protection. Any current member
can use the read-only Sessions view; members do not see site keys or private site
configuration. Invitations are created and accepted through the organization plugin.

The multi-role rules come from the Better Auth plugin's current member row, not from a Convex
mirror or a client claim:

| Capability                                    | Member | Admin | Owner                                    |
| --------------------------------------------- | ------ | ----- | ---------------------------------------- |
| View/list/download v2 sessions                | Yes    | Yes   | Yes                                      |
| View team membership                          | Yes    | Yes   | Yes                                      |
| View site keys and private site configuration | No     | Yes   | Yes                                      |
| Create/edit/remove sites (embeds)             | No     | Yes   | Yes                                      |
| Invite a member                               | No     | Yes   | Yes                                      |
| Invite an admin                               | No     | Yes   | Yes                                      |
| Grant the admin role                          | No     | Yes   | Yes                                      |
| Grant or change the owner role                | No     | No    | Yes; native guard, not offered by the UI |

The current invite UI offers member and admin choices to owners and admins. The installed
Better Auth organization plugin permits an admin or owner to invite an admin and to update
member/admin roles; its native `creatorRole` protection keeps granting, changing, or inviting
`owner` to an owner. The role source is still Better Auth, not a mirrored role list.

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

### Sessions read gateway configuration

The Sessions view needs three **server-only** values. None is a `VITE_` variable, so none is
inlined into the browser bundle:

| Variable                       | Meaning                                                                         | Secret? |
| ------------------------------ | ------------------------------------------------------------------------------- | ------- |
| `HIGHLITE_RELAY_V2_ENDPOINT`   | Exact relay read URL, always `<origin>/v2/sessions`; no trailing slash or query | No      |
| `HIGHLITE_RELAY_READ_TOKEN`    | That relay's read credential; held by the Worker, never sent to the browser     | **Yes** |
| `HIGHLITE_RELAY_VIEWER_ORG_ID` | Better Auth organization ID of the single workspace this deployment serves      | No      |

`HIGHLITE_RELAY_V2_ENDPOINT` is the exact `/v2/sessions` read URL: HTTPS, with plain HTTP
allowed only for a loopback relay used in local tests, and no trailing slash, query, fragment,
credentials, or wildcard. `HIGHLITE_RELAY_VIEWER_ORG_ID` is a Better Auth **organization ID**,
not a workspace document ID, embed public key, relay tenant name, or arbitrary label. It pins
the deployment to one workspace; there is no multi-tenant selector.

Configure these as Worker secrets or vars for the intended deployment (for example
`wrangler secret put HIGHLITE_RELAY_READ_TOKEN`) or in the local server environment. Never
give them a `VITE_` prefix or put them in client code; do not put them in Convex, the public
config DTO, site metadata, a URL, or logs, and do not enter them in the portal UI.
`.env.example` shows placeholder names only.

- The gateway is read-only: `/api/sessions`, `/api/sessions/{id}`,
  `/api/sessions/{id}/frames/{n}`, and `/api/sessions/{id}/bundle.zip` are same-origin GETs.
  There is no upload, send, delete, compile, or v1 route.
- The browser's `workspace` query is an equality assertion against the Worker pin, never a
  tenant selector. The pin is checked before auth I/O, then the session and live membership
  are revalidated for that exact organization.
- Each list, detail, frame, and bundle request revalidates the session, live membership, and
  the pinned organization; responses are `no-store` and are never written to Convex, R2, KV,
  D1, or the cache API. The list is bounded (at most 100 rows, with a `truncated` flag).
- Missing, partial, or malformed configuration fails closed. An active organization other
  than the pinned one, or a caller who is not a current member, gets no data and no relay
  request.
- A deployment that intentionally has no legacy relay sets none of the three values. The
  gateway then answers `503 { "error": "not_configured" }`, but only after the caller's live
  session and current membership are validated; anonymous and non-member callers get the same
  generic response as on any other deployment. The Sessions page treats that exact outcome as
  "compiled sessions aren't set up" and omits compiled entries, leaving the unified sessions
  list with processed and queued rows and its empty/setup copy. An incomplete or malformed set
  (some values present, or an unsafe value) is a generic `unavailable` failure instead, and a
  configured relay that fails stays `unavailable`, so neither is shown as "not set up".
- One deployment serves one workspace and one relay. Do not point two organizations at one
  relay, accept a relay URL from a request, or promise tenant isolation the relay cannot
  prove.
- The embedding relay Send stays direct from the browser to `/v2/sessions`; the gateway is not
  part of ingest. The current portal embed upload is a separate Convex HTTP path; this gateway
  accepts no uploads.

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
`deploy:dry-run` require the `wasm32-unknown-unknown` target for the separate compiler asset.
`dev` can serve the raw-upload embed without it. `embed:build` and `embed:verify` also need
the target by default. `typecheck`, `test`,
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
3. Invite a second user. As an owner and as an admin, confirm both member and admin
   invitations are offered; as a member, confirm neither is offered. Confirm the email
   arrives, the link opens the portal, and accepting adds the user to the organization.
4. As a member, confirm site keys and private site configuration are not visible, and embed
   writes and invitations are rejected.
5. As an owner or admin, confirm sites and team management work, including inviting an
   admin. Only an owner can grant or change the owner role; the UI does not offer it.
6. With a local fake or test relay configured, confirm all three roles can list, open, view
   frames, and download a bundle, and that every response is `no-store`.
7. Remove or demote a member and confirm the next Sessions request is rejected without
   touching the relay. A caller whose active organization is not the pinned organization must
   get no data, and missing or malformed gateway configuration must fail closed.
8. Check the browser bundle, Convex documents, responses, and logs for the relay read token;
   none may contain it. The relay URL and token must not appear in the embed either.
9. Sign in as a user in another organization and confirm no workspace, embed, or document
   from the first organization is visible.
10. Switch organizations in the same session. A stale request must be rejected with
    `workspace_changed` (or an empty list) and must not write either workspace; the Sessions
    view must not read the other organization's relay.
11. Request a password reset and confirm the reset email works.
12. Sign out and reload; tenant and session data must not render.
13. If `SITE_URL`, the Cloudflare mail configuration, a session, or the gateway configuration
    is invalid, auth, tenant, and session calls must fail closed. Fix the configuration; do
    not add an auth bypass or a public fallback relay.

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
  Embeds belong to a workspace and are scoped by an exact origin or an HTTPS direct one-label
  wildcard such as `https://*.example.com`.
- **Every private tenant read/write validates the Better Auth session and current
  membership server-side.** The shared helper in `convex/lib/tenant.ts` validates the
  session through the component, resolves the active organization, and loads the caller's
  current member row to obtain the role. It never trusts a role from a JWT, a signed claim,
  the client, or an earlier session. A removed or demoted member loses access immediately.
- **Site configuration is owner/admin-only; sessions are member-readable.** Viewing site
  keys or private embed configuration and creating/removing embeds require the organization
  plugin's owner or admin role. Any current member may use the read-only Sessions view.
  Owners and admins manage team invitations, including inviting new admins; only an owner
  can grant or change the owner role through Better Auth's native creator-role protection.
  The only non-privileged mutation is the idempotent workspace bootstrap.
- **The Sessions view is a transient read gateway, not storage.** The portal Worker validates
  the Better Auth session and current member row, confirms the active organization equals
  `HIGHLITE_RELAY_VIEWER_ORG_ID`, and proxies read-only GETs to the one dedicated v2 relay.
  List, detail, frame, and bundle requests each recheck authorization; responses are
  `no-store` and never written to Convex, R2, KV, D1, or the cache API. The relay read token
  stays in the Worker; the browser sees only same-origin portal responses.
- **One workspace, one relay, fail closed.** The relay's `v2/` namespace is dedicated to the
  pinned workspace. There is no per-session tenant field, no relay/tenant selector, and no
  promise of isolation between workspaces sharing a relay. Missing or malformed gateway
  configuration, a non-member, or a different active organization yields no data and no relay
  call.
- **No public viewer and no auth linking.** Sessions routes require an authenticated current
  member; there are no share links, anonymous thumbnails, or automatic mapping of relay
  sessions to Better Auth users. Membership comes only from the plugin's invitation flow.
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
  matches the publishable key plus the normalized concrete request origin against the site's
  exact-origin or HTTPS direct subdomain wildcard rule and returns only
  `{ metadata }` for a valid match, `null` for no match, and a small 4xx for malformed
  input. The backend `embeds.publicConfig` lookup is constrained to that same
  `{ metadata }` DTO. It never returns organization IDs, workspace IDs, auth-provider IDs,
  name/origin fields, member data, document IDs, or credentials. The public key is
  publishable and **cannot authenticate ingest**; the portal Worker has no ingest endpoint.
  The current portal embed uses its own `s1_...` site-scoped upload capability for the Convex
  `/api/capture-upload` route, never the public key or a read token. Legacy standalone relay
  clients use the relay's own ingest token outside the portal embed. The public key is not an
  upload capability.
- **Legacy site metadata is public and no longer edited.** Existing `embeds.metadata` rows
  are still returned to unauthenticated browsers for the matching origin so old data remains
  readable, but the site form no longer edits that map, new sites write `{}`, and the embed
  does not turn it into session labels. Do not put secrets, tokens, user data, or capture
  content in it. Session labels come only from the host page's
  [`window.highlite`](#host-session-labels).
- **Embed policy has one owner.** `convex/captures/embedPolicy.ts` owns origin, public-key, and
  bounded metadata rules. `convex/lib/validation.ts` adapts them to Convex errors, and
  `src/lib/embed.ts` adapts them to browser errors; neither restates the bounds.
- **No capture data in Convex.** Configuration only, apart from the current temporary raw
  source described in
  [Current portal embed raw upload](#current-portal-embed-raw-upload).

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

## Automations

In the workspace navigation, open **Automations**. The list shows the workspace's named
automations with `Enabled`, `Paused`, or `Draft` status; an in-progress run is shown separately.
Each row opens a dedicated detail page with that automation's active exact workflow canvas and
only its own recent runs. **Edit** reopens the same guided editor with the saved name, prompt,
models, connections, and latest plan. **Delete** confirms before permanently removing the
automation, its saved and enabled revisions, and its run history; any active or queued runs stop
and its activation can no longer dispatch captures.

Choose **New automation** to open the three-step guided editor: **Name & prompt**, **Models &
tools**, and **Generate, review & save**, with **Back**/**Continue** and current-step validation. A
saved automation with valid settings opens directly on review; otherwise it opens the first step
that needs attention.

On **Name & prompt**, give the automation a name, describe its goal in the workflow prompt, and
assign it to one registered site or leave it on **All sites**. A site-targeted automation runs only
when a processed capture was uploaded from that exact site; **All sites** keeps the workspace-wide
behavior (and remains the compatibility state for older automations without a target). The trigger
is fixed: a new portal recording from the assigned site (or any site) finishes processing
successfully.

On **Models & tools**, choose a generation provider and then a specific model, select up to five
MCP connections it may use, and choose whether to allow an optional runtime judgment provider and
model. Choose a **Runtime model** when the prompt should analyze the recording or include relevant
screenshots; leaving it **Off** keeps the plan deterministic and generation returns an actionable
error instead of a runnable plan when analysis is required. The selected generation and runtime
models are saved with the draft and bound to the exact enable approval; the enabled revision pins
the runtime model so changing a provider connection default later does not silently change it.

On **Generate, review & save**, use **Generate plan** to draft from the saved prompt and optional
instructions. If a required detail is missing, the assistant can show a provisional outline and ask
a question; answer it or select a suggested reply. The outline cannot run or be enabled. The
optional chat can also request changes or clarifications; the authoring model receives the prompt,
follow-up turns, any plan being edited, and eligible MCP tool metadata (names, descriptions, modes,
and input schemas), and never sees a recording. Tool metadata is eligible up to the 32 KiB MCP
transport bound. The exact schema validates the plan; runtime grants conservatively remove only
JSON Schema annotations when needed to stay within the executor's 8 KiB protocol bound and fail
closed if still too large. It proposes a bounded plan; the server validates the exact tools,
argument mappings, and live connection pins. Validation failures are returned to the authoring
model for a bounded number of repair attempts before an error is shown, then the executable
flowchart appears. Select a step and describe a change, or ask for an edit to the whole plan. Undo
and redo let you compare versions during this editing session. Chat history and undo history are
not saved with the automation. **Code Mode** shows the compiled source. **Simulation** lets you
explore branches locally with synthetic inputs and mock responses; it does not call integrations
or verify live access.

Use **Save & enable** to save the latest revision and enable it automatically. There is no separate
approval checkbox. If enabling fails, the saved revision stays intact, the previous active revision
remains active, and the error stays visible for retry.

For a saved automation, the optional **Patch saved plan** disclosure allows a focused change
without regenerating the plan from the prompt. Open the disclosure, describe only the change you
want, such as “Use a concise Linear title based on what failed in the recording. Keep the issue
description and destination unchanged.”, and select **Preview patch** to review the affected steps.
**Regenerate full plan** regenerates from the saved prompt. Rejected patches get the same bounded
validation repair turns. **Save & enable** saves the patched revision and enables it automatically.
The original prompt stays unchanged, and the previous active revision remains active if enabling
fails.

For example: “When a recording shows a bug, create a Linear issue for the Engineering team.”
Select a Linear connection that permits writes and a runtime model so the plan can decide whether
the recording shows a bug. Use your actual Linear team name or key in place of Engineering.

A workspace can keep up to **20** named automations, with at most **5** enabled. One processed
capture fans out to at most **5** enabled automations, deduplicated per capture and automation.
The existing **20 runs per hour** workspace-wide cap applies across all automations; exhausted
capacity skips remaining dispatch rather than exceeding the limit. Each automation's runs, status,
and approval are isolated from every other automation. An older unnamed singleton keeps a clear
display name and remains compatible without conversion, replay, or implicit activation.

A generated plan is a bounded, versioned graph. It may contain many ordered,
reachable MCP steps, conditions, judgments, and writes, with these step types:

- an empty-input guard that stops before any model or tool call;
- read MCP tool calls, with typed arguments sourced from the recording text, a literal, an
  earlier read result, or (where the schema accepts it) a selected-frame attachment token;
- optional model judgments that return a typed boolean decision and a bounded reason, and may pull
  recorded session context or selected screenshots through broker-backed read-only tools;
- optional bounded agent steps that let the runtime model choose among an exact approved MCP tool
  list (for example to inspect selected frames and attach the relevant one) for at most 6 model
  turns and 8 total tool calls, using broker-resolved `$frame:<index>:<part>` placeholders for
  selected-frame data and returning bounded text for later steps;
- deterministic conditions on judgment decisions, with separate true/false branches;
- approved write MCP tool calls, with typed arguments sourced from the recording text, an earlier
  read result, a top-level scalar field from an earlier MCP JSON result, an earlier judgment
  reason, a selected-frame attachment part (`base64`, `sha256`, or `filename`), or a literal.
  Catalog writes are pinned by the operator as `automatic` (create-only); workspace MCP writes are
  allowed by the connection's configured preset and remain explicit in the exact approved plan.
  Selected-frame base64 tokens are resolved only in the Convex broker from the private artifact
  reader, never in the sandbox;
- terminal stop steps.

The graph is forward-only and every step must be reachable from the start. A data source must be
guaranteed on every path to the step that uses it. Graph size and run budgets are separate: up to
64 steps, but at most **20 shared broker calls** (MCP + judgment), **8 judgments**, and **10 write
steps** per run. Exceeding a shared budget is rejected with a clear error rather than silently
truncating or executing an oversized plan. The operator catalog still caps writes at one per
connection per run, while workspace MCP writes count against the shared budgets; each write step
is granted once atomically, and an uncertain write is never retried. Plans execute in one sandbox;
there is no checkpointing or multi-worker segmentation, so a slow run can still hit the
single-worker timeout and end without a retry.

If no runtime judgment model is selected, the plan is deterministic and makes **no model call at
runtime**, even with multiple reads and branches. The authoring model is used only for Generate,
never as an implicit runtime step. OpenAI authoring uses `gpt-6-luna` when the connection's
**Default model** is blank; a saved model takes precedence. The model never chooses tools outside
the selected eligible list or widens arguments. Catalog tools use their operator-pinned modes.
Workspace custom/OAuth MCP connections follow their configured preset in both generation and
runtime: **Read-only** allows reads only, a legacy non-destructive write connection allows reads
and non-destructive writes, and **Full access** allows all discovered tools including destructive
ones. Every write or destructive step remains explicit in the reviewed plan that saving enables.

Editing the prompt, authoring/judgment model, or MCP connections requires regenerating and
saving the plan. Changing the assigned site or name bumps the revision, and **Save & enable**
publishes the exact saved revision, site target, and connection pins automatically. Approval
tokens bind the site target and are revalidated by the server; if enabling fails, the previous
active revision stays on its old target. Removing the assigned site makes the draft preview
unavailable and disables that assignment without implicitly moving it to another site; edit and
choose an available site or **All sites**. Pausing stops new dispatch and revokes further broker
requests.

Only recordings uploaded from the assigned site (or any site for **All sites**) with the
disclosure required by the approved plan after activation qualify. Captures retain the
server-resolved site ID from upload; legacy captures without a site ID do not match targeted
automations. Any plan with a judge or agent step requires marker version 4; deterministic plans
with writes require marker version 3; deterministic read-only plans require marker version 2.
Failed processing, prior uploads, and the legacy relay never trigger runs. The model receives
bounded captions and narration plus optional read output. A judge or agent may also call the
built-in read-only `session_context` and `session_frame` tools through the Convex broker to pull
bounded sanitized recorded browser interaction/page context, narration segments, annotations,
frame metadata, and selected screenshot images on demand. A bounded agent step may call only the
exact approved MCP tools in its plan list, with every call validated by the broker, each write
tool claimed at most once, and selected-frame placeholders resolved server-side. Selected MCP
tools may receive relevant details in their arguments. Audio/video, the raw ZIP, and host labels
are excluded. Judge decisions/reasons may include bounded multiline Markdown (up to 8,000
characters) for content-generation steps. The run may make many ordered MCP, judgment, and agent
calls within the shared budgets above. An uncertain write is never retried. Each run also stores
a bounded, normalized trace of MCP result text and judge/agent text for the authenticated run
detail panel. Credential echoes and control characters are stripped, tool arguments, judge
prompts/context, and provider bodies are not stored, and the trace expires with the recording.
Run status and trace expire with the recording, not with data stored on third-party sites.

MCP servers are either added by a workspace admin, which is trusted at workspace level and is not
reviewed by the deployment operator, or pinned in the optional operator catalog. Generation and
runtime use catalog connections according to their operator pins and workspace connections
according to their configured permission preset. Workspace MCP connections use either a bearer
token or OAuth client credentials. OAuth access tokens are minted at run start, stored encrypted
with the run, and never sent to the isolated executor. Every call still transits Convex; the
isolated executor never contacts an MCP server directly.

### Isolated executor setup

The [executor Worker](automation-executor/) runs the approved plan in a fresh Dynamic Worker with
outbound network access disabled. Its only binding is a per-run broker interface for the tool-free
judgment and granted MCP tools. The sandbox does not receive model keys, MCP tokens, the executor
key, or Convex database bindings. Convex is the credential broker and checks the live authorization
for each request. There is no built-in web access. Production requires a Cloudflare
[Workers Paid plan](https://developers.cloudflare.com/dynamic-workers/pricing/).

On **Convex**, configure the existing processor artifact reader
(`HIGHLITE_CAPTURE_ARTIFACT_ORIGIN`, `HIGHLITE_CAPTURE_ARTIFACT_TOKEN`, and
`HIGHLITE_CAPTURE_ARTIFACT_ORG_ID`, matching `HIGHLITE_CAPTURE_ORG_ID`),
`HIGHLITE_INTEGRATION_SECRET_KEY`, `HIGHLITE_AUTOMATION_EXECUTOR_URL` (exact executor `/run` URL),
and `HIGHLITE_AUTOMATION_EXECUTOR_KEY` (a distinct high-entropy base64url secret). On the trusted
executor host configure the same key and `HIGHLITE_AUTOMATION_BROKER_URL` (exact Convex site URL
ending in `/api/session-automation/broker`). Never set any of these as `VITE_` variables or pass
them to the Dynamic Worker. See [MCP servers](../../docs/integrations.md#mcp-servers) for the two
setup paths: workspace-added servers and the optional operator catalog. Missing executor
configuration fails closed; there is no in-process fallback.

## Embed and capture

The current portal embed records after an explicit, permission-backed start and uploads a
temporary raw source to the portal's Convex `.site` route `/api/capture-upload` when the user
deliberately activates the in-embed **Stop & upload**. Before recording, it discloses that
this action ends capture and submits the source to the site's configured private Convex
storage. It does not compile in the browser, does not show a separate Send/review control,
does not save a local ZIP, and does not send to a relay. The required snippet attributes are
`data-highlite-upload-endpoint` (exactly `<convex.site>/api/capture-upload`) and
`data-highlite-upload-token` (the automatic `s1_...` site capability). The
[current upload contract](#current-portal-embed-raw-upload) below is the
portal embed path.

### Host session labels

A host page can attach a small, flat map of string labels to the capture without a portal
setting:

```js
// Optional: listen only if the script is deferred and you want the install signal.
window.addEventListener('highlite:ready', () => {
  window.highlite.addVar('env', 'production');
  window.highlite.addVar('user', 'sam');
});

// Later, during recording or before Stop & upload:
window.highlite.addVar('user', 'sam.rivera');
window.highlite.removeVar('user');
window.highlite.clearVars(); // logout or SPA user change
```

- **Installed synchronously.** `window.highlite` is available as soon as the valid embed
  script starts. A later deferred inline script or a `DOMContentLoaded` handler can call it
  immediately. `highlite:ready` is an optional event for listeners registered before the
  embed executes; do not depend on it if you call the API directly.
- **Conflict-safe and duplicate-safe.** If the host already defines `window.highlite`, the
  embed never overwrites or breaks that value; session labels are then unavailable. A
  second embed script reuses the first API object and label store instead of replacing it.
- **Bounded and explicit.** Labels are held in memory only: at most 20 entries, 40-character
  keys, 128-character values, and 1 KiB of UTF-8 JSON. `addVar`/`removeVar` return `false`
  for invalid input and never throw or echo the rejected value. Values reject control
  characters.
- **One snapshot at Stop & upload.** The embed reads the current labels when the deliberate
  finish starts and freezes them for that capture. Changing `addVar`, calling `clearVars`,
  or changing users after Stop does not alter the automatic upload or a manual retry. Labels
  are never transmitted while recording, on a cancelled start, on permission denial, on
  unload, or on a programmatic stop.
- **Wire format.** The one upload carries
  `X-Highlite-Session-Metadata: <base64url UTF-8 JSON object>`. The Convex route validates
  the same shared policy, rejects an invalid header with a generic `400`, accepts older
  clients that omit it, and stores the map only on the queued row. Idempotent retries keep
  the first committed metadata. The labels are not in `manifest.json`, the ZIP, or the
  public embed-config response.
- **Privacy.** Treat labels as untrusted display text. Do not add passwords, tokens, email
  addresses, free-form notes, or capture content. A username is personal data: send it only
  when the host's own disclosure and policy permit it. Labels are visible only to current
  members of the uploading workspace's queue; they never authorize access.

### Superseded plan / legacy: v2 relay delivery (not portal embed)

The material in this subsection describes the earlier **superseded portal embed plan** and
the **legacy/separate relay path** for standalone SDK/CLI/desktop clients. Do not configure
relay attributes on the current portal embed; relay ingest and reads remain outside it. The
earlier local-compile and optional relay snippet is retained only to label the old plan
clearly, not as a recommendation.

A standalone relay client can send an approved capture to an operator-run relay after its
own local review. The configured target is `/v2/sessions`, which accepts only a compiled ZIP
from that client; the portal embed has no relay or `/v1/sessions` compatibility branch.

The legacy/standalone relay client is configured outside the portal embed. Its relay endpoint
and token are documented in the [relay README](../../crates/highlite-relay/README.md). The
`data-highlite-relay-*` names below are **historical portal-embed names** and must not be used
on the current portal embed.

- **Compiled evidence only for `/v2/sessions`.** Send appears only for a bundle with the
  compiled processing marker, after the local preview and optional comments. In the relay
  path, stopping the capture uploads nothing, and there is no automatic upload, retry, or
  background transfer.
  If browser compilation is unsupported or fails, the review keeps its existing **Raw capture
  — not compiled** label and **Save raw ZIP** local export and offers no Send; it never
  uploads the raw fallback. Without both attributes the review stays local-only.
- **Exact endpoint.** `data-highlite-relay-endpoint` must be an exact
  `https://…/v2/sessions` URL for compiled delivery. Plain HTTP is supported only for a
  loopback relay used in development. The relay must serve TLS for any non-loopback host. The
  v2 embed does not accept a `/v1/sessions` target; that route remains for standalone SDK,
  desktop/native, and manual raw clients.
- **What is sent.** On `/v2/sessions`, Send uploads the exact compiled ZIP the review
  approved, including the optional `comments.txt`. The relay stores those bytes verbatim under
  its separate v2 storage namespace and does not recompile, re-render, transcribe, or
  regenerate frames, annotations, reports, or contact sheets. The ingest response is only
  `{ sessionId, status: 'ready' }`; it carries no summary, read link, bundle URL, comments,
  or credentials. The stored file is the browser's output, not proof of compiler
  attestation.
- **Ingest token only.** `data-highlite-relay-token` is browser-visible by design and must
  authorize only the ingest route. It is the relay's existing ingest credential
  (`HIGHLITE_RELAY_INGEST_TOKEN(S)`), the same role used by v1 ingest, so no second ingest
  setting is needed. It must never be the relay's read token, an admin token, or a portal
  token. V2 reads use the relay read token and reject a read token whose value is also listed
  for ingest; keep ingest and read roles separate on the relay. Legacy v1 relay clients keep
  their historical shared-token behavior, but that is not a v2 or browser promise. The embed
  must not list sessions or render read links; operators read relay sessions through the
  authenticated HTTP read routes, or through the portal's authenticated Sessions view when
  the deployment configures its read gateway (see [Sessions view](#sessions-view)).
- **Read access stays server-side.** The v2 list, detail, bundle, and frame routes require
  the relay's read token and exact Origin/Host allowlists. The portal gateway keeps that token
  in Worker code and exposes only authenticated, same-origin, `no-store` reads. Leave the
  relay routes, the read token, and any read links out of the snippet and the embed UI.
- **Comments stay contained.** Reviewer comments travel only on an explicit Send, only inside
  the uploaded ZIP's `comments.txt`. The relay may expose them only in the authenticated v2
  session detail and the downloadable bundle, never in v2 list or ingest responses, and never
  in a webhook (v2 has no webhook path).
- **Isolated from v1 workflows.** The relay's v2 sessions are not recipe, provider, pipeline,
  webhook, ASR, or re-render inputs. The portal Sessions view is v2-only and never lists or
  links v1 sessions, so the browser-compiled v2 ZIP cannot be mistaken for a
  relay-recompiled v1 session. Neither the relay nor the portal serves a v2 session as a v1
  one.
- **Relay policy.** Enable exact origins with `HIGHLITE_RELAY_ALLOWED_ORIGINS` and exact
  hosts with `HIGHLITE_RELAY_ALLOWED_HOSTS`; an empty origin allowlist rejects cross-origin
  browser ingest. Keep ingest and read credentials separate; v2 reads reject a read token that
  is also listed for ingest, while v1 and v2 ingest intentionally share the existing ingest
  token. Existing upload size and storage bounds apply; do not add a v2-only compile or ASR
  setting.
- **Failure is visible.** A rejected, unreachable, timed-out, or misconfigured relay leaves
  the review open with a visible failure and a retry action. In send mode the review offers
  Send and discard, not a local save link; a local save is present only when no relay is
  configured or for a v2 raw fallback kept local. Do not retry automatically, switch
  endpoints, proxy an upload through the portal, or use the relay's `/v1/sessions` raw path.
- **Relay ingest is not portal-brokered.** The public config DTO remains `{ metadata }`; it
  never carries a relay endpoint, relay token, or upload capability. The legacy Sessions
  gateway's endpoint, read token, and organization pin are Worker configuration, not Convex
  documents or site metadata. A relay is operator-run, not a hosted or cloud deployment from
  this repository. The separate current portal embed upload is a Convex HTTP route with its
  own operator-supplied token; it does not change this relay contract.

For the legacy/standalone client only, its embedding page's CSP must allow the exact relay
origin in `connect-src` in addition to the portal origin; see
[CSP and embedding](#csp-and-embedding). The relay side of this contract, including v2 route,
authorization, and storage behavior, is documented in the
[relay README](../../crates/highlite-relay/README.md). The portal's relay tests and the
relay's route tests cover their respective sides; they do not prove an end-to-end browser
deployment.

### Current portal embed raw upload

The current portal embed records raw source after an explicit, permission-backed start and a
clear pre-recording disclosure, then uploads that raw source once when the user deliberately
activates the in-embed **Stop & upload**. That action ends capture and submits the source to
the portal's Convex deployment at `/api/capture-upload`, where it enters a transient queued
stage. This flow does not compile in the browser, does not show a separate Send/review
control, does not save a local ZIP, does not send to a relay, and does not produce a final
bundle. The endpoint and a server-only signing key are mandatory deployment configuration.
Each registered site's capability is then derived automatically and included in its
ready-to-paste snippet, so the site owner copies the tag without editing a token. A missing or
mismatched pair is a visible configuration failure, not an invitation to use the superseded
local/relay modes.

```html
<script
  defer
  src="https://portal.example.com/embed/v2.js"
  data-highlite-key="pk_your_publishable_key"
  data-highlite-upload-endpoint="https://<deployment>.convex.site/api/capture-upload"
  data-highlite-upload-token="s1_pk_your_publishable_key_<derived-mac>"
></script>
```

- **Exact endpoint.** `data-highlite-upload-endpoint` must be the exact Convex `.site`
  origin plus `/api/capture-upload`, with no trailing slash, query, fragment, wildcard, or
  alternate path. Use HTTPS; plain HTTP is allowed only for a loopback Convex site in local
  tests. This is a Convex HTTP route, not a portal Worker route.
- **Automatic site-scoped capability.** `data-highlite-upload-token` is the
  `s1_<publicKey>_<43-char-mac>` value the portal derives for that site. It is an HMAC-SHA256
  of the opaque public key, canonical registered origin rule, and trusted Better Auth organization
  under `HIGHLITE_CAPTURE_SIGNING_SECRET`, so every site gets a distinct capability. Owners and
  admins copy the complete snippet as-is; they do not create, fetch, paste, or rotate a
  per-site token. The capability is not the processor token, a relay token, a Better Auth
  session, or a portal credential, and the bare public key never authorizes uploads. If the
  signing key is absent, the UI hides the copy action and shows a short status instead of a
  placeholder.
- **Who configures what.** The deployment operator sets
  `HIGHLITE_CAPTURE_SIGNING_SECRET` once (plus the independent processor settings). The
  workspace owner or admin then registers a site and copies its complete snippet; there is no
  per-site, per-origin, or per-organization token step and no credential form in the portal.
- **No alternate portal embed mode.** Do not combine the upload pair with
  `data-highlite-relay-endpoint`, `data-highlite-relay-token`, browser compilation, or local
  save. Those are the **superseded plan**. A missing or invalid upload pair is a
  configuration failure; the runtime must not silently pick another path.
- **Disclosure before recording.** The first permission prompt explains that **Stop & upload** ends capture
  and submits the source to the site's configured private Convex storage. During upload, the
  launcher shows a spinner; once the source is queued, a checkmark appears briefly before
  fading back to the normal button. This is the only finish action; there is no separate
  review or Send step.
- **One attempt at deliberate Stop & upload.** The source uploads only when the user
  deliberately activates **Stop & upload**. Stopping otherwise, starting the capture, denying
  permission, cancelling the start, leaving the page, or lifecycle cancellation uploads
  nothing. Exactly one attempt begins from that action; a failure stays visible with a manual
  retry, and there is no automatic retry, background transfer, or automatic fallback.
- **Visible failure.** A missing/malformed endpoint or token, mismatched Origin, rejected
  token, unreachable endpoint, or oversized source must surface a clear failure with a retry
  action where retry is safe. An oversized source is provably over the 50 MiB archive cap and
  is never retryable; the flow estimates the store-only archive before ZIP creation and still
  checks the exact generated bytes. Never hide a failure behind local save, browser compile,
  relay delivery, another endpoint, or a silent background queue.
- **Transient queued stage.** The flow distinguishes `queued` from `processed`; it implements
  a transient queued stage only. A queued source is not a processed session, compiled bundle,
  transcript, or ready result. Do not label it as any of those.
- **Idempotent manual retry.** The browser chooses a stable UUID for the source and reuses it
  on a manual retry. The endpoint is idempotent on that UUID: a retry after a timeout returns
  the existing queued session instead of storing a second copy.

Backend contract (see the [production deployment record](../../deploy/production/README.md) for live targets):

| Route and method                                 | Purpose                                | Required credential                               |
| ------------------------------------------------ | -------------------------------------- | ------------------------------------------------- |
| `POST /api/capture-upload`                       | Queue a raw source ZIP                 | Matching concrete Origin plus the site capability |
| `OPTIONS /api/capture-upload`                    | Preflight for a registered site origin | Matching concrete Origin; no credentials or `*`   |
| `GET /api/capture-upload/source?id=<sessionId>`  | Read the stored source for processing  | Processor token only; no browser CORS             |
| `GET /api/capture-upload/work`                   | Discover unexpired queued sources      | Processor token only; no browser CORS             |
| `POST /api/capture-upload/outcome?id=…&status=…` | Report a terminal processing outcome   | Processor token only; no browser CORS             |

- **POST.** `Content-Type: application/zip`, at most 50 MiB, a stable client UUID, a concrete
  `Origin` matching the registered site rule, and the site's `s1_...` capability are required.
  Resolve the active embed by the capability's public key and matching Origin before reading bytes, derive its organization from
  the site's workspace, and verify the HMAC against `HIGHLITE_CAPTURE_SIGNING_SECRET`. A
  deleted site, a stale capability, and a capability for another origin or organization fail
  closed. Reject an oversized body before storing it. The response identifies the stable
  session and its transient `queued` status; the exact DTO is fixed with the implementation.
- **OPTIONS.** A preflight cannot carry the capability, so it only checks that the normalized
  `Origin` belongs to a live registered site and returns only that origin plus the allowed
  upload method and headers. Do not use `*`, reflect an arbitrary origin, or allow credentials.
  POST authorization is always independent.
- **Source read.** `GET /api/capture-upload/source?id=<sessionId>` requires
  `HIGHLITE_CAPTURE_PROCESSOR_TOKEN`, never a site capability, and must not be a browser CORS
  route. It returns the stored ZIP for server-side processing under the explicit
  `HIGHLITE_CAPTURE_ORG_ID` pin. Storage is private: no `getUrl`, signed URL, public bucket, or
  shared cache.
- **Queued visibility.** Queued sources belong to the workspace that registered the uploading
  site. `listQueued` returns only the authenticated caller's own current organization, with no
  deployment-wide pin; no client org ID, Origin, capability, or session ID chooses the tenant.
  Isolated Convex HTTP/storage checks passed against real loopback Convex; the synthetic Chromium smoke
  uses a simulated capture stream and mock upload edge, so it is not a hosted end-to-end
  validation.
- **Untrusted source.** Never open, execute, or extract the uploaded ZIP on receipt, and do
  not encourage anyone to open it directly from a public embed. It is untrusted browser
  output; the processor reads it server-side under its own bounds. Any operator inspection
  uses a synthetic archive the operator controls.

Configure the current upload on the **Convex deployment**, not the Worker. These are
server-side names; none is a `VITE_` value, public config field, site metadata, or Worker
secret:

| Variable                           | Meaning                                                                                | Secret? |
| ---------------------------------- | -------------------------------------------------------------------------------------- | ------- |
| `HIGHLITE_CAPTURE_SIGNING_SECRET`  | Server-only HMAC-SHA256 key for every site capability; at least 43 URL-safe characters | **Yes** |
| `HIGHLITE_CAPTURE_ORG_ID`          | Better Auth organization ID used only by the processor source-read pin                 | No      |
| `HIGHLITE_CAPTURE_PROCESSOR_TOKEN` | Independent processor credential for the source read; never browser-visible            | **Yes** |

Set them with `convex env set` on the intended deployment and never print the values.
`HIGHLITE_CAPTURE_SIGNING_SECRET` is one deployment-wide key, not a per-site, per-origin, or
per-organization value; the portal derives each snippet's capability automatically. Rotating
it revokes every issued capability, and removing a site or organization revokes that site's
capability. `HIGHLITE_CAPTURE_ORG_ID` is a Better Auth organization ID, not a workspace
document ID, embed public key, or relay tenant. The processor token is independent of the
signing key and must never appear in a snippet, browser bundle, HTML, JSON, logs, or an error.
The upload endpoint adds no Worker route or Worker secret. Because a capability sits in a
public page, any visitor can reuse it outside the browser: enforce upload rate/caps and a
budget, and revoke or rotate deliberately.

Use a **short synthetic capture** for operator tests. Do not use customer data. Leave
microphone off unless the site already opted in with the existing
`data-highlite-microphone="true"`; frames, interaction timing, any recording/video, audio, and
reviewer text are all sensitive. The intake enforces 7-day retention and at most 20 live slots
(reserved + queued) per organization: reservation revalidates the site and checks the live
count, expiry is applied on every read, and an hourly cron reaps expired rows with their
private files. Both bounds are per organization, not per deployment.

The upload endpoint itself never compiles, transcribes, or publishes media. The optional
processor below consumes the queue separately; there is no browser compiler, local save,
relay Send, or public storage URL.

### Processing portal recordings

Without a running processor, the upload queue remains visible and raws expire after seven
days. Enabling the [capture processor](../capture-processor/README.md) lets it pick up new and
already queued, unexpired uploads for the pinned organization. No snippet change or re-upload
is needed. The processor transcribes recorded narration locally with Parakeet. Install and
configure a local model before startup. The site's microphone opt-in and the browser's permission
requirement are unchanged, and audio is not sent to a third-party endpoint. Sessions shows the
compiler's selected frames and any associated narration separately from relay sessions. A
recording with no narration can still compile. The processed list shows up to 50 recent outcomes,
including failures.

Configure the local transcription model **before** starting the processor if you need narration
for existing uploads: the source is removed after a terminal outcome, so turning on ASR later
does not add transcripts to already processed recordings.

1. On the matching Convex deployment, set `HIGHLITE_CAPTURE_ORG_ID` to the Better Auth
   organization ID and `HIGHLITE_CAPTURE_PROCESSOR_TOKEN` to an independent high-entropy secret.
2. Run one processor instance for that Convex deployment and organization, as an unprivileged
   account with its own private, persistent, capacity-limited directory. See the processor guide
   for compiler/ASR setup and for putting its read routes behind TLS. Never share or repoint a
   processor data directory between tenants or environments. Bound intake rate at the edge before
   enabling public sites: a site's scoped upload capability can be reused by visitors, and queued
   uploads now consume processor resources as well as storage.
3. Set Worker/SSR `HIGHLITE_CAPTURE_ARTIFACT_ORIGIN` to the processor's HTTPS origin (loopback
   HTTP is local-only), `HIGHLITE_CAPTURE_ARTIFACT_TOKEN` to its separate read credential, and
   `HIGHLITE_CAPTURE_ARTIFACT_ORG_ID` to the same Better Auth organization ID. Do not use `VITE_`
   or put these credentials into a snippet. The legacy relay's variables are not used.
4. With a short synthetic portal recording, verify queued intake, successful compilation,
   and authorized frame/detail reads. Verify also with microphone disabled and with an
   account outside the workspace. This guide does not provision or deploy anything.

The processor claims one job at a time over a server-only channel. The claim is atomic and
returns an expiring per-job lease; the same unexpired lease is required to read that source and
to record the outcome, so an abandoned worker cannot race a newer claim. A live lease hides the
row from new claims, an expired lease is recoverable, and a complete published result is
re-acknowledged after a lost outcome response without recompiling. After a retry, the last token
stays as a stale marker, so a tokenless or expired-token caller is rejected during backoff; only
rows that were never claimed keep the legacy tokenless protocol.

Only a terminal `processed` or `failed` outcome removes the raw ZIP; a retryable
source/ASR/publication failure keeps it and persists a bounded exponential next-attempt deadline
on the row, so a processor restart cannot reset the backoff. Only explicit job-specific failures
consume the finite retry budget (five); a lost acknowledgement or an expired-lease reclaim does
not. Invalid archives, unavailable audio, and malformed ASR output are terminal failures, and a
queued row with a malformed ID or expiry is skipped instead of blocking other work.

The processor publishes only the selected frame PNGs, a bounded sanitized session-context JSON
view (recorded browser actions, narration, annotations, and frame metadata), and associated
transcript/captions. After the processor reports a terminal outcome, Convex removes the raw ZIP
and keeps only the result state and existing labels until the original seven-day deadline.
Artifacts expire at that same deadline; no raw ZIP, compiled bundle, audio track, or full archive
is offered through the portal. Every frame, context, and detail read revalidates current
membership and the processed row; no public links or caches are used. The first processor
deployment covers one workspace, not every workspace with an embed.

In **Sessions**, open a processed recording to see **Interaction evidence**: an ordered list of
recorded actions with elapsed timestamps and links to related selected frames. A linked frame
may show a nearby moment rather than the exact action. The portal reads just the action text,
ordering, timestamps, and frame references needed for the list, independently of the selected
frames. Older recordings without a context artifact can still show their frames and narration.
Legacy relay sessions are unchanged.

For the host page, add the exact Convex `.site` origin to `connect-src`; see
[CSP and embedding](#csp-and-embedding). Do not add `*.convex.site` or any wildcard.

Rollout is ordered and needs no browser change: deploy this Convex schema and route set first,
then upgrade the processor. The schema only adds optional lifecycle fields, and the legacy
read-only `GET /api/capture-upload/work` route remains for a not-yet-upgraded processor. Do not
run an old and a new processor against the same organization at the same time; an old processor
does not send a lease, and after a new claim its outcome is rejected as stale. Existing queued
rows without lifecycle fields are immediately eligible, and the browser contract is unchanged.

A local smoke test for an implementing operator:

1. Use a local Convex deployment (`http://127.0.0.1:3211` as the site origin) and a loopback
   test page. Set `HIGHLITE_CAPTURE_SIGNING_SECRET`, `HIGHLITE_CAPTURE_PROCESSOR_TOKEN`, and
   `HIGHLITE_CAPTURE_ORG_ID` to placeholder values; never point a local test at a shared or
   production deployment. Register the loopback origin as a site so the preflight can find it.
2. Confirm `OPTIONS /api/capture-upload` returns the concrete registered origin, not `*`, and
   only the upload method/headers.
3. POST a small synthetic ZIP twice with the same UUID. Confirm the first result is queued,
   the duplicate returns the same session, and no second copy is stored. Repeat with a
   different UUID only if the test explicitly covers separate sessions.
4. Confirm a wrong Origin, a stale/foreign capability, and a body over 50 MiB are rejected;
   confirm `GET /api/capture-upload/source?id=...` rejects the site capability and accepts only
   the processor token from a server-side request with no browser CORS.
5. In a real browser on a loopback secure context, load the snippet and confirm the
   pre-recording disclosure is visible. Confirm starting, denying permission, or cancelling
   uploads nothing; only deliberate **Stop & upload** sends one `application/zip` POST to the
   exact endpoint. Confirm there is no separate Send/review control, no compiler runs in this
   path, a failure stays visible with manual retry only, and the transient queued state is
   visible to a signed-in member of the upload's own organization and not to another
   organization through the unified sessions list. The Chromium smoke uses a simulated capture stream
   and mock upload edge, not the live deployment.
6. Confirm a missing endpoint or signing key hides the copy action with a brief status and
   does not fall back to local save, compile, relay, or a silent queue.
7. Do not run the processor, ASR, or a cleanup job. Retention and quota expiry are enforced in
   code, but remain unverified against a hosted deployment.

The [production deployment record](../../deploy/production/README.md) lists the live configuration.
The [generic deployment runbook](../../docs/deployment.md) describes rollout and optional staging
procedures; neither document authorizes a deployment.

The current portal embed defaults to floating UI, explicit user-started capture,
permission-prompted frames, interactions on, form values off, an exact required upload
endpoint/token, and no relay. The portal's **Copy snippet** action always issues the install
snippet with the microphone attribute shown below, so copied installs allow narration; the
runtime itself still keeps microphone access off unless the attribute is present. Replace a
site's existing snippet to apply a change. Highlite reuses a remembered grant and asks for
access when permission has not been granted. Visitors can skip audio; if the browser has
blocked the mic, they can change the microphone permission in the site's browser settings
before trying again.

```html
<script
  defer
  src="https://portal.example.com/embed/v2.js"
  data-highlite-key="pk_your_publishable_key"
  data-highlite-upload-endpoint="https://<deployment>.convex.site/api/capture-upload"
  data-highlite-upload-token="s1_pk_your_publishable_key_<derived-mac>"
  data-highlite-microphone="true"
></script>
```

- Capture starts only from the SDK's explicit start control (or an intentionally wired user
  gesture) and browser permission. Do not auto-start on page load. Before recording, show the
  clear disclosure that **Stop & upload** ends capture and submits the source to the
  configured private Convex storage. The current upload flow does not load or run a compiler
  at all.
- The runtime fetches only public metadata from
  `https://portal.example.com/api/embed-config?key=...` with the browser's real `Origin`.
  The publishable key identifies configuration; it is not authentication. `Origin` only
  scopes the public bootstrap for normal browser clients and can be set by terminal/non-browser
  clients; it never authenticates tenant reads or writes.
- The embed no longer applies the portal's legacy site metadata as session labels. It loads
  the public config only to prove the key/origin configuration exists. The SDK's static
  `metadata(scope, values)` API remains unchanged for standalone callers.
- **Stop & upload ends capture and uploads once.** It is the only finish action; there is no
  separate review or Send control. It does not compile, does not show a compiled or processed
  badge, does not offer local save, and does not offer relay delivery. Nothing uploads on
  capture start, permission denial, cancelled start, lifecycle cancellation, unload, or plain
  stop without that deliberate action. Exactly one attempt begins; a failure stays visible
  with a manual retry and no automatic retry. Discard clears the SDK's stopped bundle and
  revokes preview and object URLs.
- The current flow does not run speech-to-text in the browser. If the source has no transcript,
  narration remains audio; transcription is a separate processor/compiler/CLI step. Do not
  imply the browser produced a transcript, a compiled bundle, or a processed session.
- A missing or malformed upload endpoint/token, a rejected token, an unreachable endpoint, or
  an oversized source is a known failure. Do not present the raw source as processed, and do
  not silently switch to local save, compilation, relay delivery, or another endpoint.
- **Screenshot stills are not pixel-redacted.** `formValues: false` only prevents
  form-value collection; it does not blur, mask, or redact captured pixels. Review the
  chosen surface before sharing.
- **The browser chooses the captured tab.** The portal and snippet cannot silently select
  or switch the browser's share target; the person confirms a tab in the browser picker, and
  the SDK rejects window or full-screen selections.
- **Microphone is off by default.** The embed requests it only when the site opts in with
  `data-highlite-microphone="true"`; omit that attribute to avoid an audio prompt.
- **Captures stay in browser memory until the deliberate Stop & upload.** Nothing is persisted
  or uploaded on capture start, cancellation, or plain stop. Reloading or navigating away can
  discard an unexported session. A successful **Stop & upload** submits the raw source to the
  transient queue; it remains a temporary, bounded, private source, not a processed or
  compiled session. Reviewer text, if present, is sensitive and travels only with that one
  deliberate upload.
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

Use exact CSP origins, never `*`. The current portal embed uploads raw source; it does not
compile or use a Blob Worker:

```http
# Customer page response for the current portal embed
Content-Security-Policy:
  script-src 'self' https://portal.example.com;
  connect-src 'self' https://portal.example.com https://<deployment>.convex.site;
```

- The current runtime is loaded from the portal origin, so `script-src` must allow that exact
  origin.
- `connect-src` must allow the portal origin for `/api/embed-config` and the exact Convex
  `.site` origin used by `data-highlite-upload-endpoint`. Add only that origin; never
  `*.convex.site`, `*`, a relay origin, or a portal upload proxy.
- The current raw-upload flow does not require `'wasm-unsafe-eval'` or `worker-src blob:`.
  Those belong to the **superseded portal embed local-compile plan** and standalone
  integrations. Do not add them just to run the portal upload, and never add `unsafe-eval`.
  If the older runtime still requests compiler assets, treat that as migration debt, not a
  supported portal mode.
- **Legacy/separate relay clients** outside the portal embed use their own documented CSP and
  relay origin rules. Relay delivery also requires the relay to serve TLS for any
  non-loopback host, to allow the exact client origins and relay hosts on ingest and v2 reads,
  and to accept only an ingest-only token in that client. Use the relay's existing
  `HIGHLITE_RELAY_INGEST_TOKEN(S)`; do not add or expect a second ingest setting. Never reuse
  the portal public key or a read token as the ingest credential, and keep the read role
  separate: v2 reads reject a read token that is also listed for ingest. The relay's list,
  detail, bundle, and frame routes stay read-token protected and server-side; the portal embed
  never calls them.
- **Superseded plan / standalone only:** `/embed/compiler-v2.wasm` is public code, not capture
  data. When that older path is served, `public/_headers` serves it as `application/wasm` with
  `Access-Control-Allow-Origin: *` (no credentials),
  `Cross-Origin-Resource-Policy: cross-origin`, and cache revalidation
  (`Cache-Control: public, max-age=0, must-revalidate`), not immutable caching. The current
  portal embed must not load it.
- The public config route still returns `Access-Control-Allow-Origin` only for the concrete
  embedding origin it verified, even when the site has a wildcard rule. Do not broaden that
  route to `*`; the wildcard above applies only to the fixed static compiler asset.
- The SDK injects inline Shadow DOM styles. Use an appropriate `style-src` strategy such
  as hashes or a scoped policy, not broadly recommended `unsafe-inline`. A host that pins
  hashes must recompute them if the embedded stylesheet bytes change.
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
- Register an exact embed origin or an HTTPS direct one-label wildcard such as
  `https://*.example.com` (matching `https://app.example.com`, not the root or deeper
  subdomains). Paths, queries, fragments, credentials, nested wildcards, and wildcard ports are
  rejected. Plain HTTP is allowed only for loopback exact origins. CORS always echoes the
  concrete request origin, never the wildcard.

## Integrations

Owners and admins can connect OpenAI, Anthropic, and MCP servers from the **Integrations** page.
Credentials are used for read-only connection checks and for explicitly enabled
[automations](#automations). Legacy native Jira connections cannot be used in automations.
See [the integrations guide](../../docs/integrations.md) for the architecture, provider registry,
and security model.

- Provider credentials are **write-only** in the portal. They are encrypted with AES-256-GCM
  before storage and never returned, logged, or prefilled.
- The encryption key is the server-only Convex deployment variable
  `HIGHLITE_INTEGRATION_SECRET_KEY` (32 random bytes, base64 or base64url). Generate it with
  `openssl rand -base64 32` and set it with
  `pnpm --filter @highlite/portal exec convex env set HIGHLITE_INTEGRATION_SECRET_KEY`.
  Never put it in a `VITE_` variable, Worker configuration, the browser, or metadata.
- Connections use the same tenant helper as the rest of the portal: admin/owner-only, scoped to
  the live Better Auth organization, and never fetched by `_id` alone.
- Connection tests are read-only and never send capture content. Model tests use fixed provider
  API paths on approved hosts. An MCP test checks that the configured endpoint answers and counts
  tools allowed by the connection settings without listing names or invoking a tool.
- OpenAI and Anthropic each have a **Default model** dropdown with bundled suggestions. The list
  does not verify access for your API key; choose **Enter a custom model ID** for a model not shown.
  **Use provider default** keeps the same default as leaving the setting blank.
- To add an MCP server, choose **Custom MCP server**, enter the public HTTPS URL, choose
  **Read-only** (default) or **Full access**, and save a bearer token. There is no configurable
  change limit. Generated automations follow that preset: Read-only allows reads only, legacy
  non-destructive write connections allow reads and non-destructive writes, and Full access
  allows all advertised tools including destructive ones. Existing non-destructive write settings
  stay until an admin chooses a new permission. Every write remains an exact reviewed plan step
  with explicit approval. Convex is the only egress point; redirects, plain HTTP, and private or
  loopback hosts are rejected.
- For hosted endpoints and credential requirements, see
  [Test Linear, Jira Cloud, and GitHub](../../docs/integrations.md#test-linear-jira-cloud-and-github).
- An admin-added MCP server is trusted at workspace level. This POC does not review the server
  or its advertised tools and does not restrict egress to reviewed hosts; hardening and
  allowlisting are a later decision.
- The optional operator [catalog](../../docs/integrations.md#mcp-servers) pins reviewed endpoints
  and tool modes. It remains the path for restricting egress to reviewed hosts; a workspace does
  not need it to add its own server.

Adding a provider is one entry in `convex/integrations/integrationProviders.ts`; the catalog and form are
generated from it.

## Admin area

The Admin area is visible only to a current owner or admin of the active organization. It
contains site management (embeds, site keys and snippets, exact or wildcard origins, public metadata) and
team management (the roster, invitations, and invitation revocation); members can view the
Team page's membership list but cannot invite or revoke. A member does not see the Admin
area, site keys, or private site configuration; hiding it is presentation only, and the
server rejects every write and private read that the current member row does not allow.

- Site keys and snippets are owner/admin-only. A member who needs access must be invited as
  an admin by an owner or admin. The unauthenticated `{ metadata }` embed-config DTO is the
  only public read and is unchanged.
- Owners and admins can invite members and admins. Only an owner can grant or change the
  owner role, which the installed Better Auth plugin protects natively; the portal does not
  add a separate grant hook.
- Roles are read from the Better Auth member row on each request. There is no Convex role
  mirror, duplicated permission list, or trusted client role; demotion and removal apply on
  the next request.
- Invitation acceptance, role changes, verification, and resets use the organization plugin's
  APIs. Do not hand-roll that lifecycle or add membership tables.

## Sessions view

The portal includes one **legacy/separate** authenticated, read-only Sessions view for stored
relay sessions. It is not a separate app, service, hostname, or relay-served dashboard, and it
does not participate in portal embed ingest. The current portal embed uploads raw source to a
Convex HTTP route, not to this gateway:

```mermaid
flowchart LR
  B[Browser session<br/>Better Auth cookie] -->|same-origin GET| P[Portal Worker<br/>read gateway]
  P -->|verify session,<br/>live membership,<br/>pinned org| C[(Convex auth<br/>component)]
  P -->|GET with read token<br/>server-side only| R[Dedicated v2 relay<br/>one workspace]
  R -->|list, detail, frames,<br/>bundle bytes| P
  P -->|no-store response| B
  E[Current portal embed] -.->|Stop & upload, raw source| U[(Convex /api/capture-upload<br/>transient queue)]
  L[Legacy standalone client] -.->|relay ingest| S[(Relay /v2/sessions)]
```

- **Read-only v2, legacy/separate.** The list, detail, frame, and bundle download use the
  same-origin routes `/api/sessions`, `/api/sessions/{id}`, `/api/sessions/{id}/frames/{n}`,
  and `/api/sessions/{id}/bundle.zip`, which read the relay's existing `/v2` read routes.
  There is no upload, send, delete, compile, re-render, ASR, pipeline, webhook, or v1 read path
  in this gateway; the current portal embed upload is not part of it. Frames render inline;
  the bundle downloads as `highlite-{sessionId}.zip`.
- **Authorization on every read.** Each list, detail, frame, and bundle request validates the
  Better Auth session server-side, loads the caller's current member row, and requires the
  session's active organization to equal `HIGHLITE_RELAY_VIEWER_ORG_ID`. The browser's
  `workspace` query is only an equality assertion against that pin, checked before auth I/O;
  it never selects the workspace. No role or authorization result is cached. A missing or
  expired session is a 401, a non-member or workspace mismatch is a 403, a missing relay
  session is a 404, and missing configuration or a relay failure is a generic 503.
- **Bounded list.** The list returns at most 100 sessions and sets `truncated` when more
  exist; frames are 1-based and capped at 24.
- **Roles.** Member, admin, and owner can all view and download. Owner/admin additionally get
  the Admin area for sites and team invitations, including inviting new admins. Only an owner
  can grant or change the owner role, enforced by Better Auth's native creator-role
  protection. Site keys and private site configuration are not shown to members; the public
  `{ metadata }` DTO is unchanged.
- **Transient and no-cache.** Session JSON, frames, comments, and ZIP bytes stream through
  the Worker and are never stored in Convex, R2, KV, D1, or the cache API. Gateway responses
  are `Cache-Control: no-store`; there are no signed or long-lived read URLs.
- **Secrets stay server-side.** `HIGHLITE_RELAY_READ_TOKEN` is read only by Worker code. It is
  never in the browser bundle, HTML, JSON, cookies, URLs, logs, Convex, the embed, or an error
  message. The UI has no relay URL or token field.
- **Fail closed.** A partial or malformed configuration returns a generic unavailable
  response. A Worker with none of the three relay values reports `not_configured` only to a
  caller whose live membership was just validated; the Sessions page then omits compiled
  entries and shows the unified list from the processed and queued reads. Non-members, an absent
  member row, and a different active organization get no data and no relay request. Relay
  4xx/5xx/timeout is a generic failure without upstream text.
- **No public viewer or auth linking.** There are no anonymous sessions, share links, public
  thumbnails, or automatic mapping of relay sessions to users. Membership still comes only
  from Better Auth invitations.
- **Dedicated storage, no multi-tenant promise.** One deployment serves one workspace and one
  relay. The relay's `v2/` namespace is assumed to belong to that workspace by deployment
  configuration; the portal does not add tenant IDs to sessions or claim isolation between
  workspaces sharing a relay. Do not point two organizations at the same relay.
- **Legacy relay ingest is separate.** Standalone/legacy clients may still send an approved
  compiled ZIP directly to `/v2/sessions` after their own review. The current portal embed
  never does this: it uploads raw source to `/api/capture-upload`, not a compiled ZIP to this
  gateway. Queued sources are read-only and show the queued state icon with an accessible
  `queued` label in the unified list; their authenticated view follows each caller's own current
  organization, while the processor's source read keeps its separate
  `HIGHLITE_CAPTURE_ORG_ID` pin. The legacy gateway accepts no captures, comments, or
  attachments.

This guide does not deploy the gateway or a relay, and it sets no real values. To
exercise the view locally, run the portal against a local test relay with placeholder
configuration and fake session data; keep the run local and do not publish or create cloud
resources.

## Testing

### Public landing page

The signed-out landing page uses the Highlite SDK for a short, ephemeral trial. Set
`VITE_HIGHLITE_TRIAL_ENDPOINT` to the full HTTPS trial compiler endpoint at portal build time
(loopback HTTP for local development). This is a public URL, never a credential. Configure
the compiler to accept the exact portal origin. If a page CSP is configured, allow that
compiler origin in `connect-src` and returned PNG previews in `img-src` (`data:`). The trial
does not require a workspace or create a Sessions entry.

To check locally, open the floating Highlite launcher in the bottom-right corner, choose
whether to allow microphone narration, share the landing tab, and annotate it. **Stop & process**
sends the source directly to the trial compiler. Its selected frames and transcript open in a
dialog automatically; closing the dialog discards the results from the page. Also try cancelling
the permission prompt and navigating away before finishing: neither should send a recording.
The standard installed workspace embed still uses its own **Stop & upload** flow.

To test the highlighter, click and hold a non-interactive area of the homepage for half a
second, then drag once the cursor changes. Releasing stops drawing immediately, and the ink
fades after three seconds. Reduced-motion mode removes the ink without a gradual fade.

### Portal and embed tests

Backend tests use `convex-test` with Vitest. Frontend tests are co-located under
`src/**/*.test.{ts,tsx}`; backend and integration tests live under
`convex/**/*.test.ts` and `tests/**/*.test.ts`. The Vitest projects run frontend tests in
`node` and Convex tests in `edge-runtime`. The shared private reader runs the same
`shared/**/*.test.ts` cases in both environments.

Run individual read modules from the repository root without a live workspace or upstream:

```sh
# Private server transport and config, in both runtimes
pnpm --filter @highlite/portal exec vitest run shared/private-read
# Browser requests, cancellation, workspace switches, admission, and access decisions
pnpm --filter @highlite/portal exec vitest run src/features/read-gateway
# Feature contracts and route wiring
pnpm --filter @highlite/portal exec vitest run src/features/sessions src/features/recordings
```

Normal portal tests do not build or require the WASM target. Keep the superseded compiler
tests as legacy/standalone coverage, and cover the current portal embed through its upload
boundary:

- **Superseded plan compiler coverage:** lazy load only after stop, successful output mapping,
  worker/WASM/instantiation failure, secure-context rejection, over-limit compiled output
  before parse, and the rule that a failure never produces a compiled claim;
- **Current portal embed upload:** the pre-recording disclosure is present; no upload on start,
  permission denial, cancellation, lifecycle cancellation, or unload; exactly one attempt on
  deliberate **Stop & upload**; no separate Send/review control; missing endpoint or signing
  key hides the snippet copy with a brief status and no local save, compile, relay, or silent
  fallback; the exact Convex `.site` `/api/capture-upload` endpoint receives the source with the
  site-scoped capability; no browser compiler, no local ZIP, and no relay request; distinct
  capabilities per key/origin/tenant, stale and foreign rejection, and deleted-site revocation;
  the 50 MiB bound; stable-UUID idempotency; visible failure with manual retry and no automatic
  retry; `queued` never relabelled `processed`; processor-only source read with no browser CORS
  or `getUrl`; and queued visibility limited to the caller's own organization.
- **Session labels:** `window.highlite.addVar`/`removeVar`/`clearVars` bounds and conflict
  handling, a deliberate-stop snapshot frozen across retry, UTF-8 `X-Highlite-Session-Metadata`
  on the actual POST, invalid headers rejected generically, old clients without the header,
  first-retry metadata immutability, tenant-only queue DTOs, and generic filter empty-versus-
  no-match states. The route and unified sessions list are deployed; see the
  [production record](../../deploy/production/README.md). Isolated Convex HTTP/storage checks
  passed against real loopback Convex. The synthetic Chromium smoke passed against a simulated
  capture stream and mock upload edge. Do not report these as a hosted end-to-end or production
  validation.
- **Legacy/separate relay delivery:** the current portal embed rejects relay attributes and
  never calls the relay. The old portal review/Send implementation has been removed; the
  relay's own tests cover its standalone v2 ingest contract.
- **Legacy/separate Sessions gateway:** keep its existing route-interface coverage; do not
  connect it to the portal embed upload.
- a browser smoke test over a loopback secure context that loads `/embed/v2.js` under the
  documented CSP, confirms the pre-recording disclosure, no upload on start/cancel/unload, one
  upload on deliberate **Stop & upload** to the exact Convex endpoint, no separate Send/review
  control, and a missing/malformed endpoint or token shows a visible failure rather than a
  fallback. Standalone compiler parity is tested separately.

`pnpm --filter @highlite/portal embed:verify` is the opt-in real-WASM check. It builds the
WASM and checks golden parity: compiles `fixtures/capture.json` and asserts the canonical
bundle/keyframes, compiles `fixtures/form-capture.json` and asserts its report, asserts that a
sensitive marker in the form fixture never appears in the compiled output, and renders a PNG.
The same command then runs the inline-worker suite against that build. Verification requires
Cargo's reported artifact even when `HIGHLITE_ALLOW_MISSING_WASM=1`. Normal tests exercise
worker loading with an injected fetch and skip the real compiler, regardless of leftover files
under `public/embed`. For the native ABI alone, run `cargo test -p highlite-compiler-wasm`.

Authorization tests must exercise a real Better Auth component/session or a fixture that
creates the session and current member row. Do not fabricate a role claim or test a
signed-in role guess. Cover at least:

- no session, invalid session, no active organization, and a user who is not a member;
- member private-site-config reads rejected, member privileged writes rejected, owner/admin
  site-config reads and writes allowed (the idempotent workspace bootstrap is the one
  member-callable mutation);
- the role matrix: member/admin/owner can view and download sessions; member cannot see site
  keys or invite/promote; admin can manage sites and invite members and admins; an owner can
  also grant or change the owner role through the plugin's native guard;
- the Sessions gateway through its route interface with a fake relay and a real or fixture
  session/member row: list, detail, frames, and bundle download allowed for each role;
  rejected before any relay call for no/invalid session, no active organization, non-member,
  or a different active organization; every response `no-store`; no persistence or caching;
  the relay URL and read token absent from HTML, JSON, headers, errors, and logs; an absent
  configuration reported as `not_configured` only after membership validation while a partial
  or malformed one stays a generic failure; relay failure generic and never shown as
  `not_configured`; POST/PUT/upload and v1 paths rejected; no second workspace read;
- `expectedOrgId` equality only: a stale/mismatched assertion returns `workspace_changed`
  (or the documented null) before any read/write, and never selects a different tenant;
- cross-organization isolation, including fetching another organization's workspace/embed
  by ID, switching organizations without touching the previous workspace, and confirming the
  gateway does not read the other organization's relay;
- origin rule normalization (exact HTTPS, loopback HTTP, direct one-label HTTPS wildcards,
  paths, queries, credentials, and invalid wildcards or non-loopback HTTP rejection);
- public lookup unknown key/origin mismatch, and a DTO assertion that excludes tenant IDs,
  auth-provider IDs, member data, credentials, and gateway configuration.

The portal Worker has no ingest endpoint or artifact hosting. The current portal embed uploads
a raw source to the Convex `/api/capture-upload` route. The legacy relay path remains separate
for standalone clients. Add a separate acceptance test proving uploaded raw sources stay
private and distinct from processed output, are never publicly listed or retrievable, and that
reviewer text stays out of ingest responses and session lists. Isolated Convex HTTP/storage
checks passed against real loopback Convex, and the synthetic Chromium smoke passed against a
simulated capture stream and mock upload edge; neither side proves a hosted end-to-end browser
deployment. The relay's own tests cover v2 verbatim storage, distinct read-token and Origin/Host
enforcement, and isolation from v1 recipes, providers, pipelines, and webhooks; portal tests do
not cover those.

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
- Ignore build outputs under `public/embed/`: the generated v2 runtime, its source map,
  and `compiler-v2.wasm`; plus `dist/`, `.output/`, and `.wrangler/`.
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

**The Sessions view says it is unavailable.** The deployment is missing
`HIGHLITE_RELAY_V2_ENDPOINT`, `HIGHLITE_RELAY_READ_TOKEN`, or
`HIGHLITE_RELAY_VIEWER_ORG_ID`, or one is malformed. The endpoint must be the relay's exact
`/v2/sessions` URL. Set all three as server-only Worker
values for that deployment; do not use a `VITE_` name, add a browser relay field, or fall
back to a public/default relay. In local development, use a loopback test relay and
placeholder values; nothing needs to be deployed.

**The Sessions view is empty or refuses reads for a member who should have access.** Check
that the validated session's active organization equals the configured Better Auth
organization ID, and that the user has a current member row in that organization. A different
organization, an absent member row, or a demoted member is rejected intentionally; do not
widen the pin, disable the membership check, or add a tenant selector. If the relay itself
rejects the read, confirm its read token and Origin/Host allowlists; do not expose the relay
read token to the browser to debug it.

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

**A member cannot see site keys or the Admin area.** That is the intended role boundary:
private site configuration and team management are owner/admin-only. Use the Sessions view
for member-readable evidence, or invite the member as an admin from an owner or admin
account. Do not widen reads or reveal keys to fix the UI.

**An organization switch shows `workspace_changed` or an empty list.** That is the
stale-organization guard. The validated session and `expectedOrgId` did not match yet; let
the switch settle, then retry or reload. Do not retry with an organization ID taken from UI
state.

**Origin is rejected.** Use a bare origin such as `https://app.example.com` or an HTTPS direct
one-label wildcard such as `https://*.example.com`, without a path, query, fragment, or
credentials. Wildcards cannot use HTTP or match multiple labels. Plain HTTP is allowed only for
a loopback development origin.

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

**The v2 relay Send fails.** Confirm the endpoint is the relay's exact `/v2/sessions` URL over
HTTPS (or loopback HTTP in development), the site snippet carries the relay's browser-visible
ingest-only token (`HIGHLITE_RELAY_INGEST_TOKEN(S)`, not a read or admin token), the host CSP
allows that exact origin in `connect-src`, and the relay allowlists the embedding origin and
itself. A rejected, timed-out, or misconfigured Send is reported with a retry action; send
mode has no local save link. Do not retry automatically, proxy an upload through the portal,
use the relay's `/v1/sessions` raw path, or add a read token to the embed. Check
the relay's own v2 route tests before assuming the server side is verified.

**v2 capture stops but nothing compiles, or the page reports a compile failure.** Confirm a
secure context, then check the host CSP: the portal origin in `script-src` and
`connect-src`, `'wasm-unsafe-eval'` in `script-src`, and `worker-src blob:`. Confirm the
WASM response has an `application/wasm` MIME type and is readable cross-origin by the
embedding worker. Surface the failure; do not add `unsafe-eval`, a remote compiler, or a
silent fallback that is described as compiled.

**The v2 output has no transcript.** Expected: the browser compiler does not run
speech-to-text. Use an existing manifest transcript, or transcribe the captured audio later
with the compiler/CLI. Do not claim the browser produced a transcript it did not produce.

**The v2 output has no frames or is missing visual evidence.** The user may have denied
display capture, or the page never supplied pixels. The compiler reports missing visual
evidence rather than fabricating frames. Do not enable a capture surface the browser did not
approve.

**Capture or microphone fails.** Use HTTPS or a loopback origin, start from a user
gesture, and check the host page's CSP for the portal origin that serves `/embed/v2.js`.
If a portal frame is used, check both `frame-src` and the portal's `frame-ancestors`.

## Security notes

- Never print or commit secrets. Do not run commands that dump environment values into
  shared logs.
- This guide creates local development configuration only. It does not configure
  production Convex, Cloudflare hosting, DNS, CI secrets, or a deployment.
- Better Auth and Cloudflare Email Sending require operator configuration, including a
  onboarded sending domain. Missing configuration fails closed.
- Authentication is permanent. There is no development bypass or fallback organization.
- The legacy relay endpoint/token stay outside the portal embed, in the standalone client
  configuration. The current embed's upload endpoint is the exact Convex `.site` route and its
  token is the automatic site-scoped capability, never the bare public key or a read
  credential. Do not add either to the public config DTO.
- The Sessions gateway holds `HIGHLITE_RELAY_READ_TOKEN` only in Worker server code. Never
  send it to the browser, log it, put it in a URL, or return it in an error. Gateway responses
  are `no-store`; the legacy gateway stores no session, comment, frame, or ZIP data and adds no
  cache. The only Convex capture content is the current temporary raw source and its transient
  queue metadata, including the bounded host labels. Treat host labels as untrusted display
  text and never log, reflect, or authorize from them.
- The gateway is not multi-tenant. Pin one dedicated relay and one Better Auth organization
  per deployment, fail closed on missing configuration or an organization mismatch, and do
  not promise isolation between workspaces sharing a relay. There is no public viewer, share
  link, or automatic auth linking.
- The current portal embed records raw source after an explicit, permission-backed start and
  submits it only when the user deliberately activates **Stop & upload**, after the
  pre-recording disclosure. It does not upload on start, cancellation, lifecycle cancellation,
  unload, or a plain stop without that action; it has no separate Send/review control, no
  automatic retry, and no browser compiler. It does not transcribe narration or pixel-redact
  captured stills. The legacy/standalone v2 compile and relay path remains separate: when a
  standalone client opts into relay delivery, its explicit Send uploads the reviewed compiled
  ZIP to `/v2/sessions`, and a raw fallback stays local. The relay token there is ingest-only,
  not a read or admin credential. Keep ingest and read roles separate; v2 reads reject a read
  token that is also listed for ingest, and read/admin tokens stay out of every embed. Neither
  a stored ZIP nor a relay record proves compiler attestation. The relay's `/v1/sessions` route
  remains for standalone SDK, desktop, and native clients, outside the portal.
