# Deployment runbook: optional staging example and production rollout

This document is an **optional operator-run staging example and production rollout runbook**,
not a deployment action itself. Nothing here publishes a Worker, creates a Convex deployment,
provisions a relay, sets a secret, or adds a DNS record. The current product target is **one
production environment**; the staging sequence is optional and is not the only supported path.
Use it only when a separate staging environment is explicitly useful.

For the actual deployed Worker, Convex deployment, and Homebox service, start with the
[production deployment record](../deploy/production/README.md). For a portal-only release,
use the [production Worker release script](../deploy/production/README.md#release-the-portal-worker).
Use this guide for generic procedures and optional staging, not as inventory of live hosts.

This document does not create or update any deployment. An existing development deployment,
if one exists, is outside this runbook; do not copy its origins, tokens, or other public
details into these examples. `apps/portal/wrangler.jsonc` remains the build input, the
Vite/Cloudflare plugin writes the deployable `dist/server/wrangler.json` at build time, and
this repository does not add Cloudflare routes, custom domains, or production secrets. The
files under `deploy/relay` are operator samples, not an activated deployment.

Use reserved `example.com` names in this document as placeholders. Do not copy them into a
hosted deployment without replacing them with the operator's own exact origins.

Labels used in this runbook:

- **Current (portal embed)** — explicit recording start, **Stop & upload**, Convex
  `/api/capture-upload`, transient queued raw source. Endpoint/token are mandatory;
  misconfiguration is a visible failure.
- **Superseded plan (portal embed local compile/relay)** — the earlier browser-compile,
  local-save, and optional direct-to-relay flow. Do not configure or test it as the portal
  embed.
- **Legacy/separate (Sessions relay reads)** — the existing authenticated relay read gateway
  and its relay sessions. It is not fed by the current portal embed.
- **Standalone/CLI (separate)** — SDK/CLI/desktop/native clients and their relay/compiler
  paths outside the portal embed.

Related material:

- [Portal guide](../apps/portal/README.md)
- [Relay guide](../crates/highlite-relay/README.md)
- [Browser evidence compiler contract](browser-evidence-compiler.md)
- [Staging relay service sample](../deploy/relay/highlite-relay@.service)
- [Caddy TLS proxy sample](../deploy/relay/Caddyfile)
- [Staging relay env example](../deploy/relay/relay-staging.env.example)

## What the optional staging example uses

The optional staging example has four independently isolated pieces:

| Piece             | Runs on                | Stores                                                                                    | Never stores                                                      |
| ----------------- | ---------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Portal Worker     | Cloudflare Workers     | Nothing capture-related                                                                   | Captures, ZIPs, frames, comments                                  |
| Convex deployment | Convex                 | Workspace, embed config, Better Auth records, plus the current temporary raw-source queue | Captures other than that temporary source, relay tokens, sessions |
| Relay             | Operator's Linux host  | Verbatim v2 compiled ZIPs under its `v2/` tree                                            | Portal credentials, compiled code                                 |
| Caddy             | Same host as the relay | TLS certificates and Caddy state                                                          | Request/response bodies by default                                |

The browser sends a compiled ZIP **directly** to the relay's `/v2/sessions` route only for the
**legacy/standalone** path. The current portal embed does not do this. After an explicit,
permission-backed start and the pre-recording disclosure, the user activates **Stop & upload**;
that ends capture and uploads the raw source once to the Convex deployment's
`/api/capture-upload` route for transient queuing. The portal Worker reads legacy relay sessions
through a server-side gateway with the relay read token. By default, captures do not pass
through the portal or Convex; the current portal embed upload is the explicit exception. See
[Browser evidence compiler](browser-evidence-compiler.md) for the standalone/CLI contract.

The current portal embed upload is described in
[3.1 Current portal embed upload](#31-current-portal-embed-upload) and
[5.2 Current portal embed raw upload](#52-current-portal-embed-raw-upload). The upload route and
queued panel are deployed; see the [production record](../deploy/production/README.md). Isolated
Convex HTTP/storage checks passed against real loopback Convex, and the synthetic Chromium smoke
passed against a simulated capture stream and a mock upload edge; neither is a hosted
end-to-end production validation. Existing development deployments are outside this runbook;
do not copy their public details or credentials. The Convex deployment
temporarily holds the bounded raw source and its queued metadata in addition to
workspace/embed configuration; it still holds no compiled output or relay data. The legacy
relay and Sessions paths remain separate.

## Environment separation

Staging and production must not share a Worker, Convex deployment, relay process, data
directory, token, Caddy site, or Better Auth organization pin. If you run only one production
environment, use the Production column and skip the staging-specific example steps. If you
also run the optional staging example, use a table like this and fill it in outside the
repository before an operator starts:

| Item                           | Staging                              | Production                                          |
| ------------------------------ | ------------------------------------ | --------------------------------------------------- |
| Portal Worker name             | `highlite-portal-staging`            | `highlite-portal` (generated config name)           |
| Portal origin                  | `https://portal-staging.example.com` | `https://portal.example.com`                        |
| Convex deployment              | `<staging-convex-deployment>`        | `<production-convex-deployment>`                    |
| Convex deploy key              | staging-only key                     | production-only key                                 |
| Relay systemd instance         | `highlite-relay@staging`             | `highlite-relay@production`                         |
| Relay env file                 | `/etc/highlite/relay-staging.env`    | `/etc/highlite/relay-production.env`                |
| Relay data directory           | `/var/lib/highlite-relay-staging`    | `/var/lib/highlite-relay-production`                |
| Relay loopback bind            | `127.0.0.1:8788`                     | `127.0.0.1:8787`                                    |
| Relay public host              | `relay-staging.example.com`          | `relay.example.com`                                 |
| Browser embedding Origin       | `https://app-staging.example.com`    | each exact customer origin                          |
| `HIGHLITE_RELAY_VIEWER_ORG_ID` | staging Better Auth organization ID  | production Better Auth organization ID              |
| Ingest/read tokens             | distinct staging tokens              | distinct production tokens                          |
| Data                           | synthetic only                       | real captures under the operator's retention policy |

The Worker name is the important part of portal separation. The generated config is named
`highlite-portal`; staging must always pass `--name highlite-portal-staging` to
`wrangler deploy`, `wrangler secret`, `wrangler deployments`, and `wrangler rollback`. A
bare `wrangler deploy` after a staging build targets the production name. Do not rely on the
default target.

Convex separation is by deployment and deploy key, not by a `--prod` flag. `convex deploy`
selects the target from `CONVEX_DEPLOY_KEY` (or the project's default production deployment
when `CONVEX_DEPLOYMENT` is set). Use a staging-only key; never use the production key for a
staging command. `convex env set`, `convex export`, and `convex import` take an explicit
`--deployment`; label every staging command with the staging deployment and never use
`--prod` there.

The relay's data directory is the tenant boundary by deployment. One relay and one `v2/` tree
serve one pinned workspace. Do not point two Better Auth organizations at one relay, merge
staging and production data, or restore a production snapshot over staging.

## Prerequisites

Use the repository's pinned tooling. The commands below were checked against the installed
CLIs in this repository at the time of writing: Wrangler 4.168.0, Convex 1.51.0, and the
workspace relay CLI. Re-check `--help` after an upgrade.

- Node.js 22.12 or newer, pnpm 12, and a Rust toolchain.
- The `wasm32-unknown-unknown` Rust target to package the separate standalone compiler asset
  in the Worker build. The current raw-upload `/embed/v2.js` never loads it.
- A Cloudflare account with Workers access and a DNS/TLS plan for the relay host.
- A Convex account and a production deployment; add a separate staging deployment only if you
  use the optional staging example.
- A Linux host with systemd and Caddy 2.x for the relay.
- Cloudflare Email Sending configured for auth mail (beta; see the portal guide).
- A secret store for the relay tokens, Convex deploy key, Sessions gateway values, and capture
  upload values. Do not put those values in this repository.

Local build and check commands:

```sh
pnpm install --frozen-lockfile
rustup target add wasm32-unknown-unknown
pnpm check
cargo build -p highlite-relay --release
pnpm --filter @highlite/portal deploy:dry-run
```

`pnpm check` is the repository gate. `deploy:dry-run` builds the portal and runs
`wrangler deploy --dry-run` with output under `.wrangler/dry-run`; it does not publish. It
needs the WASM target for packaging, not for the raw-upload feature. Record the commit SHA
that produced the binary and Worker build; use that same SHA for the production build and
for the optional staging example if you use it.

## 1. Optional staging example: prepare the relay host

Run on the relay host (not the portal or Convex host). The sample unit is a template:
`%i` selects the instance, env file, and data directory.

```sh
sudo useradd --system --home /var/lib/highlite \
  --shell /usr/sbin/nologin highlite
sudo install -d -o root -g highlite -m 0750 /etc/highlite
sudo install -d -o root -g root -m 0755 /opt/highlite/bin
sudo install -d -o root -g root -m 0755 /usr/local/bin

# Keep versioned binaries so rollback is a symlink swap, not a rebuild.
sudo install -o root -g root -m 0755 target/release/highlite-relay \
  /opt/highlite/bin/highlite-relay-<commit-sha>
sudo ln -sfn /opt/highlite/bin/highlite-relay-<commit-sha> \
  /usr/local/bin/highlite-relay

sudo install -o root -g root -m 0644 deploy/relay/highlite-relay@.service \
  /etc/systemd/system/highlite-relay@.service
sudo install -o root -g highlite -m 0640 deploy/relay/relay-staging.env.example \
  /etc/highlite/relay-staging.env
sudo editor /etc/highlite/relay-staging.env
# Confirm the service user can read it; some editors replace the file.
sudo chown root:highlite /etc/highlite/relay-staging.env
sudo chmod 0640 /etc/highlite/relay-staging.env
sudo stat -c '%U:%G %a %n' /etc/highlite/relay-staging.env
```

The unit runs as `User=highlite`, so a root:root `0600` file is not readable by the
`--env-file` process. Use `root:highlite 0640` with the directory at `0750`, or make the file
owned by `highlite` with mode `0600`. Do not widen it to world-readable.

Replace every placeholder in the env file with staging values:

- distinct ingest and read tokens, generated with a cryptographic random source;
- the exact staging relay host in `HIGHLITE_RELAY_ALLOWED_HOSTS`;
- the exact browser Origin that hosts the embed in
  `HIGHLITE_RELAY_ALLOWED_ORIGINS` (scheme and host, no path or trailing slash);
- the staging data directory, bind, and bounds.

Do not add a second ingest token setting and do not reuse the read token as ingest. V2 reads
reject a read token whose value is also listed for ingest. Keep v1 pipelines, webhooks, and
ASR unset for the staging v2 flow.

Validate the unit before starting it:

```sh
sudo systemd-analyze verify /etc/systemd/system/highlite-relay@.service
sudo systemctl daemon-reload
sudo systemctl enable --now highlite-relay@staging
sudo systemctl status highlite-relay@staging --no-pager
```

`systemd-analyze verify` checks unit syntax; it does not prove the relay can read the env
file, bind the port, or write the data directory. Check those with the health endpoint and
the service logs:

```sh
curl -fsS -H 'Host: relay-staging.example.com' http://127.0.0.1:8788/healthz
sudo journalctl -u highlite-relay@staging --since "10 minutes ago" --no-pager
```

The relay startup line prints the listener and data directory, not a token. If the unit
fails, fix permissions or the env file; do not add a token to the unit or command line.

## 2. Optional staging example: put TLS in front of the relay

Caddy terminates public TLS and proxies to the loopback listener. It does not replace the
relay's bearer-token or Host/Origin checks.

```sh
sudo install -d -o root -g root -m 0755 /etc/caddy
sudo install -o root -g root -m 0644 deploy/relay/Caddyfile /etc/caddy/Caddyfile
sudo editor /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

Before reloading, replace the reserved `relay-staging.example.com` site name, point DNS at
the host, and make TCP 80/443 reachable for certificate issuance and renewal. Leave the
production site block disabled until production is explicitly authorized.

`caddy validate` is the syntax gate; it does not prove DNS, certificate issuance, or that the
upstream is running. The sample's active health check sends the relay's allowed public host
as `Host`; keep that header in sync with `HIGHLITE_RELAY_ALLOWED_HOSTS` or the relay's host
guard rejects `/healthz` and Caddy marks the upstream unhealthy. Verify from outside the
host:

```sh
curl -fsS https://relay-staging.example.com/healthz
curl -sS -o /dev/null -w '%{http_code}\n' \
  https://relay-staging.example.com/v2/sessions
```

The second request has no read token and must not return session data; expect `401`. A
response that lists sessions without a token is a blocker. Browser ingest also requires the
exact `Origin` allowlist, so a browser request from an unlisted origin must be rejected.

The sample is v2-only: Caddy exposes `/v2/*` and `/healthz` and returns `404` for `/v1/*`,
`/`, and other paths. The relay's legacy v1 routes still exist on its loopback listener; if
v1 clients must use this relay, remove the allowlist deliberately and review the extra
pipeline, webhook, and ASR surface. Otherwise keep legacy traffic hidden.

The sample also leaves per-request access logging off. Caddy operational logs still go to
the journal. If you enable access logs, they can record client IPs and session IDs in
`/v2/sessions/{id}`; define redaction and retention first and never log Authorization or
Cookie headers.

Restrict the public firewall to 80/443. The relay port stays loopback-only. If a CDN or WAF
is placed in front of Caddy, configure trusted proxies deliberately and do not treat a
forwarded address as identity or authorization.

## 3. Optional staging example: configure Convex

Choose the canonical staging portal origin before setting `SITE_URL`. The commands below use
the custom-domain placeholder `https://portal-staging.example.com`, attached to the staging
Worker in section 4 with `wrangler deploy --domain`. If the zone is not active in the same
Cloudflare account, use the exact Workers.dev URL printed by the deploy instead, for example
`https://highlite-portal-staging.<account-subdomain>.workers.dev`, and substitute that URL
everywhere this document says `portal-staging.example.com` (including `SITE_URL`, the embed
snippet, and every browser step). Do not mix the custom domain and Workers.dev, and do not
use a preview URL as the canonical origin. If you need the Workers.dev fallback, deploy the
Worker first, then set `SITE_URL` to the exact printed URL before signing in.

Set auth values on the **staging** Convex deployment. Use the explicit deployment every time;
`convex env set` otherwise targets the selected dev deployment. Never use `--prod` for
staging.

```sh
pnpm --filter @highlite/portal exec convex env set SITE_URL \
  'https://portal-staging.example.com' --deployment <staging-convex-deployment>

# Omit the value to read it from stdin and keep it out of shell history.
openssl rand -base64 32 | pnpm --filter @highlite/portal exec convex env set \
  BETTER_AUTH_SECRET --deployment <staging-convex-deployment>

pnpm --filter @highlite/portal exec convex env set CLOUDFLARE_ACCOUNT_ID \
  '<staging-cloudflare-account-id>' --deployment <staging-convex-deployment>
< /run/secrets/cloudflare-email-token pnpm --filter @highlite/portal exec convex env set \
  CLOUDFLARE_EMAIL_API_TOKEN --deployment <staging-convex-deployment>
pnpm --filter @highlite/portal exec convex env set AUTH_EMAIL_FROM \
  '<sender-on-onboarded-domain>' --deployment <staging-convex-deployment>

# Names only; never print values.
pnpm --filter @highlite/portal exec convex env list --names-only \
  --deployment <staging-convex-deployment>
```

`SITE_URL` must exactly match the staging portal origin used by Better Auth links. The
sender must belong to an onboarded Cloudflare Email Sending domain; arbitrary recipients
need the Workers Paid plan. `CONVEX_SITE_URL` is supplied by Convex and must not be set.

Deploy the Convex code with the staging-only deploy key. Do not export the key into logs or
pass it on the command line:

```sh
CONVEX_DEPLOY_KEY="$(< /run/secrets/highlite-convex-staging-key)" \
  pnpm --filter @highlite/portal exec convex deploy \
  --message "staging <commit-sha>"
```

Run this from a clean shell or unset `CONVEX_DEPLOYMENT` first, so the staging key selects
the target rather than a local `.env.local` deployment. Use a different key for production. A
shared key defeats the separation. If the deploy changes indexes or schema, wait for the
reported backfill and verify staging before moving on.

### 3.1 Current portal embed upload

`/api/capture-upload` and the queued panel are deployed; see the
[production record](../deploy/production/README.md). The current portal embed requires the exact
upload endpoint and one server-only signing key; each registered site's upload capability is
derived automatically, so owners and
admins copy the snippet without editing a token. There is no local-compile, local-save, or
relay fallback. Set these variables on the target Convex deployment (the optional staging
example uses the staging deployment); they are not Worker settings and not `VITE_` values. Use
the same explicit `--deployment` for each command and never print the values. The commands
below use the optional staging placeholder; for the production-only path, substitute the
production deployment and production names consistently.

```sh
# One deployment-wide, server-only HMAC key for every site capability.
# At least 43 URL-safe characters; rotating it revokes every issued capability.
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' | \
  pnpm --filter @highlite/portal exec convex env set HIGHLITE_CAPTURE_SIGNING_SECRET \
  --deployment <staging-convex-deployment>

# Independent server-only processor token. Never browser-visible.
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' | \
  pnpm --filter @highlite/portal exec convex env set HIGHLITE_CAPTURE_PROCESSOR_TOKEN \
  --deployment <staging-convex-deployment>

# Better Auth organization ID the processor reads; read it with 4.1.
pnpm --filter @highlite/portal exec convex env set HIGHLITE_CAPTURE_ORG_ID \
  '<staging-better-auth-org-id>' --deployment <staging-convex-deployment>

pnpm --filter @highlite/portal exec convex env list --names-only \
  --deployment <staging-convex-deployment>
```

- The upload endpoint is exactly
  `https://<staging-convex>.convex.site/api/capture-upload`. It is a Convex HTTP route on the
  existing site deployment; do not add a Worker route, Worker secret, or a second Worker name.
- The endpoint and signing key are mandatory for the current portal embed. Missing, partial, or
  mismatched configuration hides the snippet copy with a brief status and fails visibly; it
  must not fall back to local save, browser compile, relay delivery, another endpoint, or
  automatic upload.
- The only upload trigger is the deliberate **Stop & upload**, after the pre-recording
  disclosure. Starting the capture, denying permission, cancelling the start, lifecycle
  cancellation, unload, or a plain stop without that action uploads nothing. Exactly one
  attempt begins; failures are visible with manual retry only, never automatic retry.
- `HIGHLITE_CAPTURE_SIGNING_SECRET` mints and verifies each site's `s1_...` capability from
  its opaque public key, exact registered origin, and trusted organization. It must never be
  browser-visible, placed in a snippet, logged, or reused as a processor, relay, ingest, or
  auth credential. Any visitor to an embedding origin can reuse that site's capability outside
  the browser, so apply upload caps/rate limits and a budget, and revoke by removing the site
  or rotate the signing key deliberately. There is no per-site, per-origin, or
  per-organization token for an operator to create or paste.
- `HIGHLITE_CAPTURE_PROCESSOR_TOKEN` is used only by the server-side source read
  (`GET /api/capture-upload/source?id=<sessionId>`). Keep it independent of the signing key and
  never put it in the snippet, browser bundle, logs, or an error.
- `HIGHLITE_CAPTURE_ORG_ID` is a Better Auth **organization ID**, not a workspace document
  ID, public key, relay tenant, or arbitrary label. It is the explicit pin for the processor
  source read only; the authenticated queued view follows the caller's own current
  organization.
- The intake enforces 7-day retention and at most 20 live slots (reserved + queued) for the
  uploading organization: reservation revalidates the site and checks the live count, expiry
  is applied on read, and an hourly cron reaps expired sources. Both bounds are per
  organization, not per deployment.
- `data-highlite-relay-endpoint` and `data-highlite-relay-token` are **superseded** for the
  portal embed. Do not mix them with the upload pair or offer them as a fallback. The legacy
  relay path remains separate for standalone clients.

Rollout and migration:

- Setting `HIGHLITE_CAPTURE_SIGNING_SECRET` is the only new deployment requirement. Existing
  registered sites immediately derive a capability from their stored public key, exact origin,
  and organization; there is no per-site data migration or token backfill. Reload the admin
  page (and redeploy if an already-open tab still shows the old result) so the reactive list
  re-derives snippets from the new key.
- The old browser-global `HIGHLITE_CAPTURE_INGEST_TOKEN` and `HIGHLITE_CAPTURE_ORIGIN` mode is
  removed. A snippet that still carries a manual pilot token is rejected at startup; replace
  it with the current ready-to-paste snippet. There is deliberately no compatibility branch
  that could bypass site revocation.
- Adding `embeds.by_origin` is an ordinary Convex index addition. Wait for the reported index
  backfill before relying on upload preflight in a large existing deployment.
- Rotating the signing key invalidates every issued capability at once and does not move or
  delete queued sources. Removing a site or organization revokes that site's capability
  immediately. The processor source read keeps its separate token and explicit
  `HIGHLITE_CAPTURE_ORG_ID` pin; the queued member view follows each caller's own current
  organization and is not widened by that pin.

## 4. Optional staging example: build and deploy the staging portal Worker

Build with the staging Convex public URLs. Process environment values take precedence over
`.env.local`; still confirm there is no stale mixed pair in the build environment.

```sh
VITE_CONVEX_URL='https://<staging-convex>.convex.cloud' \
VITE_CONVEX_SITE_URL='https://<staging-convex>.convex.site' \
  pnpm --filter @highlite/portal build
```

The Cloudflare Vite plugin writes the deployable config to
`apps/portal/dist/server/wrangler.json`. It is the flattened build snapshot, and
`wrangler deploy` automatically uses it. Check that it contains the expected compatibility
date and no unexpected vars, then deploy to the staging name. This runbook does not edit
`wrangler.jsonc`; the generated build config plus Worker secrets are sufficient:

```sh
pnpm --filter @highlite/portal exec wrangler deploy \
  --name highlite-portal-staging \
  --domain portal-staging.example.com \
  --message "staging <commit-sha>"
```

`--domain` requires the `example.com` zone to be active in the same Cloudflare account, and
the hostname must not already be attached to another Worker or a conflicting DNS record.
Cloudflare manages the hostname's DNS/TLS when the custom domain attaches. If the zone is
not available, omit `--domain` and use the exact Workers.dev URL printed by Wrangler as the
canonical origin described in section 3. Do not attach the staging Worker to the production
host or leave it on a preview URL.

Do not pass `--env`; Cloudflare environments are selected at build time with
`CLOUDFLARE_ENV`, and this repository has no per-environment blocks. The explicit `--name`
is what keeps staging separate from the generated `highlite-portal` production name.

Verify the exact canonical origin before configuring auth or Sessions:

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' \
  https://portal-staging.example.com/
```

Expect a `200` or a redirect to the sign-in page. A DNS, certificate, or Worker error means
the custom domain is not attached; fix the zone/domain or switch consistently to the exact
Workers.dev URL before continuing. Do not set `SITE_URL` to one origin and browse another.

### 4.1 Create the staging workspace and read its organization ID

The Sessions gateway needs the Better Auth **organization ID** of the one staging workspace.
The portal does not expose it as a copyable UI value, so read it from the signed-in browser's
same-origin Better Auth session. This does not use a token from the command line, and it never
leaves the browser.

1. Open the canonical staging origin, sign in as the owner, create the staging organization
   and workspace, and make sure that workspace is active.
2. In DevTools on that same origin, run only this and copy the returned `id`:

   ```js
   await fetch('/api/auth/organization/get-full-organization', {
     credentials: 'same-origin',
     headers: { Accept: 'application/json' },
   })
     .then((response) => {
       if (!response.ok) throw new Error(`Active organization request failed: ${response.status}`);
       return response.json();
     })
     .then((organization) => organization?.id ?? null);
   ```

   The pinned Better Auth 1.7.28 route is `GET /organization/get-full-organization`; with no
   selector it resolves the current active organization. Do not print or copy the rest of the
   response, cookies, or any request headers. If it returns `null`, select the workspace in
   the portal and retry; a `401`/`403` means the session or current membership is invalid.

Use that ID for `HIGHLITE_RELAY_VIEWER_ORG_ID` below. Set all three Sessions gateway values
as Worker secrets. They are server-only and non-public; using secrets also avoids a Wrangler
configuration change. `wrangler secret put` prompts for the value, so it never appears in
shell history.

```sh
pnpm --filter @highlite/portal exec wrangler secret put \
  HIGHLITE_RELAY_V2_ENDPOINT --name highlite-portal-staging
pnpm --filter @highlite/portal exec wrangler secret put \
  HIGHLITE_RELAY_READ_TOKEN --name highlite-portal-staging
pnpm --filter @highlite/portal exec wrangler secret put \
  HIGHLITE_RELAY_VIEWER_ORG_ID --name highlite-portal-staging

pnpm --filter @highlite/portal exec wrangler secret list \
  --name highlite-portal-staging
```

The endpoint is exactly `https://relay-staging.example.com/v2/sessions` (no trailing slash,
query, or fragment). The read token is the relay's read credential. The organization ID is
the Better Auth organization ID from 4.1, not a workspace document ID or public key.
A partial or malformed set (some values present, or an unsafe value) fails closed with a
generic failure. Leaving all three unset is a supported deployment state: the Sessions view
then shows only the queued-recordings section.

Setting a secret creates a new Worker version and deploys it. Until all three are present,
the portal is reachable; a signed-in member sees the **Queued recordings** section and the
gateway reports the deployment as not configured, while a caller whose membership is not
validated gets a generic response. An incomplete set is a generic unavailable failure rather
than "not set up". Do not add a fallback relay or a public viewer to work around a missing
secret.

Record the deployed version for rollback:

```sh
pnpm --filter @highlite/portal exec wrangler deployments list \
  --name highlite-portal-staging
pnpm --filter @highlite/portal exec wrangler versions list \
  --name highlite-portal-staging
```

## 5. Smoke test (optional staging example or production)

Run this in order against the chosen target. The placeholders below use the optional staging
example; for a production-only rollout, substitute the production Worker, Convex deployment,
relay, and exact origins consistently. Use short synthetic capture content only. A local
`pnpm test:e2e` or `node scripts/browser-smoke.mjs` run is useful, but it exercises the SDK
demo, not this deployed portal/relay/CSP path; it is not environment sign-off.

### 5.1 Prepare the embedding page

1. The staging owner and organization from 4.1 are already active. Open the canonical portal
   origin and create a site whose exact origin is the page that will host the embed, for
   example `https://app-staging.example.com`. The site's exact origin is stored with its
   capability; there is no deployment-wide origin to keep in sync.
2. Use the canonical current attributes. The site list shows the complete ready-to-paste
   tag with `data-highlite-upload-token="s1_..."`; copy it as-is rather than constructing or
   editing a token:

   ```html
   <script
     defer
     src="https://portal-staging.example.com/embed/v2.js"
     data-highlite-key="pk_staging_example"
     data-highlite-upload-endpoint="https://<staging-convex>.convex.site/api/capture-upload"
     data-highlite-upload-token="s1_pk_staging_example_<derived-mac>"
   ></script>
   ```

   Do not add `data-highlite-relay-endpoint` or `data-highlite-relay-token`; those are the
   superseded portal embed plan. If section 3/4 used the Workers.dev origin, the `src` must use
   that exact origin instead of the custom domain; never mix them.

3. Set the host page's CSP with exact origins: the portal origin in `script-src`; the portal
   origin plus the exact Convex `.site` origin in `connect-src`. Do not add `*.convex.site`,
   `unsafe-eval`, `'wasm-unsafe-eval'`, `worker-src blob:`, a relay origin, or any wildcard
   for the current upload flow.

### 5.2 Current portal embed raw upload

1. Open the page in a real secure context (HTTPS, or loopback for local testing) in Chromium
   with DevTools Network open. Clear the network log.
2. Before starting, confirm the embed clearly discloses that **Stop & upload** ends capture
   and submits the source to the site's configured private Convex storage. Start a capture
   from the explicit user control; grant only the permissions the test needs. Confirm starting
   or cancelling the start uploads nothing. Do not enable microphone unless the test is
   specifically about narration.
3. Deliberately activate **Stop & upload**. Confirm:
   - no request to `/api/capture-upload` or `/v2/sessions` happened before that action;
   - no `/embed/compiler-v2.wasm` request and no browser compile;
   - there is no separate review or Send control and no local save link, compiled label, or
     relay Send;
   - exactly one upload attempt starts from the deliberate action and one `POST` goes to the
     exact `https://<staging-convex>.convex.site/api/capture-upload` endpoint with
     `Content-Type: application/zip`;
   - no portal Worker or relay request carries the source; the response identifies the stable
     session and a transient `queued` status, not processed or compiled.
4. Force a failure (bad token or blocked endpoint) and confirm it stays visible with a manual
   retry only. Confirm no automatic retry occurs. Restore the token/endpoint and retry.
5. Replay the same request with the same stable UUID. Confirm the endpoint returns the same
   queued session and does not create a second copy. Do not vary the UUID unless the test is
   specifically about a separate source.
6. Confirm queued visibility only after the separate authenticated read path exists: a current
   member of the workspace that registered the site sees its `queued` source, and a member of
   another organization does not. The processor source read remains pinned by
   `HIGHLITE_CAPTURE_ORG_ID`; do not widen that pin to unrelated organizations. The current
   portal embed must never appear as a relay session.

The browser does not transcribe or compile in this flow. A live capture with narration keeps
audio; no transcript or compiled bundle is expected.

### 5.3 Current portal embed: mandatory config and visible failure

1. Remove or corrupt `data-highlite-upload-token` (or the endpoint) and reload. The embed must
   fail visibly. It must not offer local save, browser compile, relay delivery, a silent
   background queue, or another endpoint.
2. Attempt a deliberate **Stop & upload** from an origin other than the registered site
   origin, then with a stale/foreign capability, then with a body over 12 MiB. Confirm each is
   rejected and the failure is visible; do not add a fallback. Confirm starting the capture
   or cancelling it still uploads nothing.
3. Block the exact Convex `.site` origin in the host CSP. Confirm the upload fails visibly with
   a retry action where safe and does not downgrade to a portal proxy, relay, or local path.
   Restore the correct snippet and CSP afterward.
4. Record the returned session ID in the test notes without recording the site capability. Do
   not run the processor, ASR, or cleanup job.

### 5.4 Member views, roles, and logout (legacy/separate Sessions)

1. Invite a second user as a **member** through the organization plugin and accept the
   invitation in a separate browser profile.
2. The current portal embed does not create relay sessions. If a legacy relay session exists
   from a standalone client, open Sessions and confirm the detail, frames, and bundle download
   work with `Cache-Control: no-store` and no relay URL, read token, or upstream error text.
   The current upload must not appear as a relay session. If the separate authenticated Convex
   queued read path exists, confirm the current queued source is visible to a current member of
   the workspace that registered the site and not to another organization; otherwise record it
   as not run.
3. Because the current upload does not transcribe, a live session has no transcript and no
   **Narration** labels; narration audio may still be present. The pre-transcribed fixture in
   5.5 covers transcript text separately for the legacy path.
4. Confirm the member cannot see site keys, private site configuration, or Admin actions.
   As an admin, confirm sites and team invitations are available. As the owner, confirm the
   owner-only role path is present; do not grant owner to a test member unless the test is
   specifically about that guard.
5. Demote or remove the member, then reload Sessions in that profile. The next request must
   be rejected without serving cached data. Check that no relay call is needed for the
   rejection by watching the portal response, not by exposing relay logs.
6. Sign out and reload. Confirm no tenant, session, frame, or bundle data renders, and the
   browser does not retain a usable read link. Also verify a user in a different organization
   sees no sessions from the pinned workspace.
7. As a member, attempt an upload, delete, or other write against the gateway. The gateway is
   read-only; confirm there is no such route or capability and no gateway capture storage. The
   separate current upload queue is not served by this gateway.

### 5.5 Legacy/standalone pre-transcribed fixture (separate)

The legacy/standalone v2 path never runs speech-to-text in the browser, so transcript behavior
needs a capture whose manifest already contains transcript segments. This check is
**separate** from the current portal embed upload and exercises the legacy relay/Sessions path.
The repository's v2 transcript harness is
`scripts/v2-transcript-fixture.mjs` (owned by the v2 transcript worker). It compiles the
canonical pre-transcribed `fixtures/capture.json` through the production WASM processor and
SDK archive and writes a relay-acceptable ZIP; it never uploads or contacts a relay. Verify
the script is present in the build commit before running this step.

Local preflight:

```sh
pnpm --filter @highlite/portal embed:build
rm -f /tmp/highlite-v2-transcript-staging.zip
node scripts/v2-transcript-fixture.mjs /tmp/highlite-v2-transcript-staging.zip
sha256sum /tmp/highlite-v2-transcript-staging.zip
```

The fixture script writes with exclusive-create semantics, so it refuses to silently
replace an existing file. Remove the previous ZIP (as above) or choose a new path when
rerunning this check.

Use `pnpm --filter @highlite/portal embed:verify` for standalone WASM parity. The current
`scripts/v2-browser-smoke.mjs` tests the raw-upload embed, not standalone relay delivery.

Upload the generated pre-transcribed ZIP to the **staging** relay as an operator-assisted
check of transcript preservation and the legacy Sessions view. This is not the current portal
embed path; the current upload does not use `/v2/sessions`. Use a fresh staging data directory
or a fresh fixture session ID for this check: the fixture is `session-1`, and a duplicate
upload returns `200` while keeping the first stored bytes.

```sh
export HIGHLITE_RELAY_INGEST_TOKEN="$(< /run/secrets/highlite-relay-staging-ingest-token)"
curl -sS -X POST https://relay-staging.example.com/v2/sessions \
  -H "Authorization: Bearer $HIGHLITE_RELAY_INGEST_TOKEN" \
  -H "Content-Type: application/zip" \
  --data-binary @/tmp/highlite-v2-transcript-staging.zip
unset HIGHLITE_RELAY_INGEST_TOKEN
```

The response must contain only `sessionId` and `status: "ready"`. The canonical fixture is
`session-1` with four selected frames. In the staging member detail, `frameCount` must be `4`
and `frameNarration` must be exactly the three aligned entries for frames 1–3:

```json
[
  { "frame": 1, "said": "This is the filter that breaks the chart." },
  { "frame": 2, "said": "And here the retention number drops." },
  { "frame": 3, "said": "I am circling the number that moved." }
]
```

In the UI, frames 1, 2, and 3 must each show the uppercase **Narration** label with that
exact excerpt under the matching frame; frame 4 must show no Narration label. Use DevTools
Network on the same-origin `/api/sessions/session-1` response to compare the
`frameNarration` array; do not copy the relay read token or a direct relay URL. The v2 list
must not include `frameNarration`; it is detail-only. Download the bundle and compare its
SHA-256 with the local fixture ZIP; the relay stores the uploaded bytes verbatim. Confirm
the transcript text is not in the v2 list or ingest response and that no webhook fires (v2
has no webhook path). Keep the fixture synthetic and staging-only.

If the detail returns a different frame number, a shifted excerpt, or a narration label on a
frame without an aligned excerpt, stop: that is a transcript/frame alignment failure, not a
cosmetic issue. Do not fix it by editing the stored ZIP or relabeling frames.

If `scripts/v2-transcript-fixture.mjs` is not available, leave this check **not run** rather
than substituting a raw capture, relay-side ASR, or `pnpm test:parakeet`. A live browser
capture cannot satisfy it. If the transcript worker later adds a browser-driven staging mode
that exercises the explicit **Send capture** action with this fixture, prefer that mode and
record its exact command here.

### 5.6 Current portal embed local contract check

The upload route and queued panel are deployed; see the
[production record](../deploy/production/README.md). Isolated Convex HTTP/storage checks
passed against real loopback Convex, and the synthetic Chromium smoke passed against a simulated
capture stream and a mock upload edge; neither is a hosted end-to-end validation. Run this local check against the local implementation as a
contract check. Prefer a **local** Convex deployment and a loopback test page; keep all writes
inside that local data directory and do not point the test at staging or production. If the
route is unavailable in the local build, record the check as **not run** rather than simulating
a pass.

For the mocked browser smoke, build the raw-upload entry and run the loopback script:

```sh
node apps/portal/scripts/build-embed.mjs --skip-wasm
node scripts/v2-browser-smoke.mjs
```

Use synthetic, short capture content only. Leave microphone off unless the existing
`data-highlite-microphone="true"` opt-in is part of the test. Frames, interaction timing, any
recording/video, audio, and reviewer text are sensitive even in a synthetic capture.

1. Set `HIGHLITE_CAPTURE_SIGNING_SECRET`, `HIGHLITE_CAPTURE_PROCESSOR_TOKEN`, and
   `HIGHLITE_CAPTURE_ORG_ID` from 3.1 on the local deployment, using placeholder values.
   Register the loopback test page's exact origin as a site so the preflight and capability
   resolve against it.
2. Serve a loopback test page whose snippet uses only the upload attributes, with no relay
   attributes:

   ```html
   <script
     defer
     src="https://portal.example.test/embed/v2.js"
     data-highlite-key="pk_local_example"
     data-highlite-upload-endpoint="http://127.0.0.1:3211/api/capture-upload"
     data-highlite-upload-token="s1_pk_local_example_<derived-mac>"
   ></script>
   ```

   The page CSP must allow the portal test origin in `script-src` and the exact
   `http://127.0.0.1:3211` origin in `connect-src`. Do not add `'wasm-unsafe-eval'`,
   `worker-src blob:`, a wildcard, or `*.convex.site` for this flow.

3. Check the preflight and rejection paths with `curl` against the loopback endpoint. Do not
   print capabilities in shell history or logs; read them from local files or the environment.
   Confirm the `OPTIONS` response allows only an exact registered origin, not `*`, and that a
   wrong `Origin`, a missing/stale/foreign capability, and a body larger than 12 MiB are
   rejected.
4. In Chromium with DevTools Network open, confirm the pre-recording disclosure that
   **Stop & upload** ends capture and submits to the configured private storage. Start and
   cancel a capture; confirm nothing uploads. Start again and deliberately **Stop & upload**.
   Confirm:
   - no upload occurs on start, cancellation, lifecycle cancellation, or unload;
   - there is no separate review or Send control;
   - the action sends one `POST` with `Content-Type: application/zip` to the exact
     `/api/capture-upload` endpoint;
   - the result is a transient `queued` stage, not `processed`, and is not labelled compiled
     or transcribed;
   - the browser does not fetch or run the compiler for this path.
5. Force a visible failure (stale capability or blocked endpoint). Confirm there is no automatic
   retry and a manual retry is available. Replay the same request with the same stable UUID;
   confirm the endpoint returns the same queued session and does not create a second copy. A
   changed UUID is a separate source and should only be used when the test intends that.
6. Read the source with a server-side request using only
   `HIGHLITE_CAPTURE_PROCESSOR_TOKEN`. Confirm the browser capability is rejected, no browser
   CORS header exposes the source, and no `getUrl`, signed URL, or public storage URL is
   returned. Do not open the raw ZIP from the public test page; it is untrusted browser output.
7. If the authenticated member read path exists, sign in as a member of the organization that
   registered the site and confirm its queued source is visible and labelled `queued`, while a
   member of another organization sees nothing. The processor source read stays pinned by
   `HIGHLITE_CAPTURE_ORG_ID`; do not widen it. If that read path does not exist, record the
   check as **not run**; do not change auth or add a bypass to demonstrate it.
8. Keep the optional processor stopped for this upload-only check; the hourly cleanup
   cron runs on its own. The 7-day retention and 20-live-slot bounds are enforced in code,
   but are not verified against a hosted deployment until a run confirms expiry and
   over-cap rejection; record that as untested.

Record the endpoint, origin, queued session ID, retry result, and rejection codes without
recording either token. This section does not authorize a deploy or a remote run.

### 5.7 Portal recording processing (optional)

After the upload-only check, use the [processor setup](../apps/portal/README.md#processing-portal-recordings)
in the same isolated environment. Keep the Convex processor pin and the portal artifact reader
pin on the same Better Auth organization. Use independent secrets for source reads and artifact
reads, and a dedicated private processor volume per environment. The legacy relay is unrelated.

Confirm that the processor can finish the unexpired test upload from 5.6, that Sessions shows
the selected frames and correctly aligned narration, and that an authenticated non-member cannot
load either detail or any frame. Confirm a capture without voice can complete without a
fabricated transcript. Do not mark the hosted check passed without running it in that environment.

To pause processing, stop the poller without changing the browser upload configuration. Queued
raw sources can still be processed when the poller resumes, until their original deadline. Keep
the processor volume private and preserve it across service restarts: acknowledged raw sources
have already been deleted from Convex and cannot be rebuilt from the outcome rows alone.

## 6. Rollback

### Portal Worker

```sh
pnpm --filter @highlite/portal exec wrangler versions list \
  --name highlite-portal-staging
pnpm --filter @highlite/portal exec wrangler deployments list \
  --name highlite-portal-staging
pnpm --filter @highlite/portal exec wrangler rollback <version-id> \
  --name highlite-portal-staging \
  -m "rollback staging <reason>" -y
```

Rollback restores Worker code, not secrets, Convex data, or the relay. If the previous
version needs different gateway values, set them explicitly as new secrets and verify again.
Do not roll back by deleting a Worker or its secrets.

### Relay

Keep the previous versioned binary and env file. Roll back the binary symlink and restart:

```sh
sudo ln -sfn /opt/highlite/bin/highlite-relay-<previous-sha> \
  /usr/local/bin/highlite-relay
sudo systemctl restart highlite-relay@staging
curl -fsS -H 'Host: relay-staging.example.com' http://127.0.0.1:8788/healthz
```

If the env file changed, restore the previous `0640 root:highlite` file (or the
`highlite`-owned `0600` file) only after confirming it belongs to the same staging
environment, then restart. Never copy production env or data into staging.
The v2 `v2/sessions` layout is stored data, not a migration; do not delete it to roll back
code.

### Convex

Deploy the previous commit's Convex code with the staging key. Schema and index changes may
not be safely reversible; if the previous schema is incompatible, roll forward with a
compatible fix instead of importing a production snapshot. Use `convex export` before a
risky deploy and record the export location.

### Caddy and DNS

Keep the previous Caddyfile, validate it, then reload:

```sh
sudo cp -a /etc/caddy/Caddyfile /etc/caddy/Caddyfile.previous
# restore the known-good file
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

Certificate issuance and DNS are not part of a Worker or relay rollback. Do not point the
staging host at the production relay as a fallback.

## 7. Backup and restore

### Relay data

`/var/lib/highlite-relay-staging` is the authoritative store for v2 ZIPs, metadata, and
optional `comments.txt`. It also contains the transient `v2/staging` directory, which startup
recovers. Back up the whole tree with an encrypted, access-controlled backup system. The
relay does not expire sessions.

```sh
sudo systemctl stop highlite-relay@staging
sudo restic backup /var/lib/highlite-relay-staging
sudo systemctl start highlite-relay@staging
```

For a live backup, use a filesystem snapshot; a plain recursive copy while uploads are in
flight is not a consistent restore point. Back up the relay env file separately in the secret
store: it contains ingest/read tokens and must not sit in the same unencrypted archive as the
session data.

Restore drill (staging only):

```sh
sudo install -d -o highlite -g highlite -m 0700 /srv/restore/highlite-relay-staging
sudo restic restore latest --target /srv/restore
sudo chown -R highlite:highlite /srv/restore/var/lib/highlite-relay-staging
sudo -u highlite /usr/local/bin/highlite-relay \
  --env-file /etc/highlite/relay-staging.env \
  --bind 127.0.0.1:18788 \
  --data-dir /srv/restore/var/lib/highlite-relay-staging
```

In another shell, check `/healthz` with the allowed Host header, list with the read token,
open a known session, download its bundle, then stop the restore process. For example:

```sh
curl -fsS -H 'Host: relay-staging.example.com' \
  -H "Authorization: Bearer $(< /run/secrets/highlite-relay-staging-read-token)" \
  http://127.0.0.1:18788/v2/sessions
```

Delete the restored copy after the drill. Never restore staging data over production or merge
two data trees.

### Convex

Export the staging deployment, not the dev deployment and not production:

```sh
pnpm --filter @highlite/portal exec convex export \
  --deployment <staging-convex-deployment> \
  --path /secure/backups/highlite-staging-<date>.zip
```

Restore only into a fresh staging/restore deployment with the same code/schema deployed
first. `--replace-all` is destructive; use it only on that isolated target, never against
production.

### Portal and host configuration

The portal Worker has no capture data to back up. Its code is reproducible from the commit and
lockfile. If the current portal embed upload is implemented, its temporary raw sources are
Convex deployment data, not portal data; follow that deployment's backup and retention policy
and do not restore those sources into production. Back up the secret names and locations, not
secret values in git. Keep the systemd unit, Caddyfile, and env file templates under version
control; fill them through the secret store.

Do a restore drill at least quarterly and record the date, backup ID, restored session,
bundle checksum, and restore target.

## 8. Security and observability

- **Tokens.** The ingest token is browser-visible and any visitor to the embedding origin can
  reuse it. Treat it as a scoped capability, rotate it, and keep the read token server-side.
  The relay accepts comma-separated token lists for rotation. Rotate ingest by adding the new
  token to the relay list, updating the embed snippet, then removing the old value; rotate
  read by adding the new token, updating the portal Worker secret, then removing the old
  value. Never log a token or put one in a URL, query string, cookie, or signed link.
- **Portal upload capabilities.** Each site's `s1_...` capability is also browser-visible and
  can be reused outside the browser. It is scoped to one public key, exact origin, and
  organization. Revoke it by removing the site (or its organization), or rotate every
  capability by rotating `HIGHLITE_CAPTURE_SIGNING_SECRET`. Never log it or put it in embed
  metadata, a URL, a cookie, or an error.
- **Origin and host checks.** `HIGHLITE_RELAY_ALLOWED_ORIGINS` and
  `HIGHLITE_RELAY_ALLOWED_HOSTS` must be exact. An empty origin list rejects cross-origin
  browser ingest; it is not a public allow-all. Caddy preserves the Host header by default;
  keep that behavior.
- **TLS.** The relay must serve TLS for any non-loopback host. Caddy automatic HTTPS is the
  sample; monitor certificate expiry and renewal. Do not expose the relay's loopback port
  directly to the internet.
- **V2-only edge.** The Caddy sample exposes only `/v2/*` and `/healthz` and returns `404`
  for `/v1/*`, `/`, and other paths. The relay's v1 compatibility routes still exist on the
  loopback listener. Keep them off the public edge unless a legacy client is explicitly
  supported and its extra pipeline/webhook/ASR surface is reviewed.
- **Read gateway.** All three portal gateway values are Worker secrets. The Worker streams
  `no-store` responses and never writes session JSON, frames, ZIPs, comments, or authorization
  decisions to Convex, R2, KV, D1, or the cache API. The read token must never appear in HTML,
  JSON, headers, errors, or logs.
- **Logs.** Worker observability is already configured with invocation logs off and query
  strings redacted. The sample Caddyfile leaves per-request access logs off; Caddy
  operational logs and systemd journals can still contain service events. If you enable
  access logs, restrict access and set redaction/retention first: paths can include session
  IDs, and credentials or cookies must never be logged. Use `wrangler tail` only in a private
  channel and avoid printing request bodies.
- **Abuse and availability.** The relay bounds upload size, uncompressed size, file count, and
  compile concurrency, but the Caddy sample has no rate limiting. Put a WAF/rate limit in
  front of any public deployment, watch `401`/`403` and `5xx` spikes, and monitor disk growth
  in `v2/`. A single relay host has no automatic failover; a restart makes the Sessions view
  unavailable rather than serving cached data.
- **Staging data.** Use synthetic captures. Do not copy production captures, tokens, Convex
  exports, or relay data into staging. Keep the staging Better Auth organization separate
  from production membership.
- **Host hardening.** The sample unit runs as a dedicated user with `ProtectSystem=strict`,
  a writable `StateDirectory`, `UMask=0077`, and `LimitCORE=0`. A crash must not leave a
  capture ZIP in a world-readable core dump. If a v1 native ASR child needs executable
  memory, relax only the specific setting after testing it.
- **Email.** Cloudflare Email Sending is beta. On Workers Free it sends only to verified
  destination addresses; arbitrary recipients need Workers Paid. A broken sender fails auth
  mail; fix the deployment configuration, not the auth code.
- **Observability checklist.** Alert on relay service restarts, `/healthz` failure, Caddy
  certificate errors, disk usage, backup age, Worker error rate, and an unexpected rise in
  relay authentication failures. The relay has no dashboard or metrics UI; use its health
  endpoint, journald, Caddy logs, and the portal/Convex observability tools.

## 9. Production rollout guardrails

This runbook does **not** execute a production launch. The current product target is one
production environment; the optional staging example is not a required gate.

Production-only path, when explicitly approved:

1. Build the portal with the production `VITE_CONVEX_URL` / `VITE_CONVEX_SITE_URL` pair, then
   deploy the generated config as `highlite-portal` (no staging `--name`). Attach the
   production canonical hostname with `--domain`, or use the exact Workers.dev URL
   consistently; set `SITE_URL` to that same origin.
2. Use the production Convex deployment and production-only deploy key, the
   `highlite-relay@production` instance, its own data directory, and the production Caddy site
   block. Set the production Sessions gateway and capture upload variables as server-side
   configuration; never reuse staging tokens or the staging organization pin.
3. Run the ordered smoke test from section 5 against production with controlled, authorized
   test data. Follow the production retention and deletion policy; do not use customer
   captures for a smoke test.
4. Record the Worker version, relay binary SHA, Convex deploy, Caddyfile revision, and the
   smoke-test result before announcing the environment.

If you also use the optional staging example, promote the same commit SHA and reviewed build
artifacts and compare the smoke result. Do not copy staging data, Convex exports, env files, or
tokens into production. Staging is optional, not a prerequisite for the single production
environment.

## 10. Validation status and limitations

Checked locally for this runbook:

- `wrangler --version` (4.168.0), `wrangler deploy --help`, `wrangler secret put --help`,
  `wrangler deployments list --help`, `wrangler versions --help`, and
  `wrangler rollback --help` confirm the flags used here, including `--name`, `--domain`,
  `--dry-run`, and the rollback version selector.
- Convex 1.51.0 help confirms `convex deploy` selects the deployment by deploy key (or the
  default production deployment), `convex env set` accepts `--deployment`, and
  `convex export`/`convex import` accept `--deployment`.
- Pinned Better Auth 1.7.28 defines `GET /organization/get-full-organization`, which resolves
  the current active organization when no selector is passed; 4.1 uses only that same-origin
  route in the signed-in browser.
- The workspace `highlite-relay --help` confirms `--env-file`, `--bind`, `--data-dir`, and
  the env names used by the staging example. Starting the debug relay with
  `deploy/relay/relay-staging.env.example`, an ephemeral loopback bind, and a temporary data
  directory accepted the example and printed only the listener/data path, not a token.
- The same local relay returned `421` for `/healthz` without the allowed Host header and
  `200` with `Host: relay-staging.example.com`; `/v2/sessions` without a token returned
  `401`. This confirms why the Caddy health check must send the public Host header.
- `systemd-analyze verify` checks the unit syntax. On a host without the installed
  `/usr/local/bin/highlite-relay`, the real unit reports the missing executable; a
  syntax-only copy with `ExecStart=/bin/true` validates cleanly.
- The Caddyfile was validated with `caddy validate` from the official Caddy 2.x container;
  it reported `Valid configuration`. A temporary HTTP version of the same matcher was
  exercised against a loopback relay: `/healthz` returned `200`, `/v2/sessions` without a
  token returned `401`, and `/v1/sessions` and `/` returned `404`. The sample has no
  access-log directive. The active health check cannot reach a relay in this repository, so
  the expected local warning is not a config error. DNS, certificate issuance, and a live
  relay upstream were not exercised.
- A local relay round-trip of the generated transcript fixture returned `frameCount: 4` and
  the exact three `frameNarration` entries in 5.5, while the v2 list omitted
  `frameNarration`. This is a loopback contract check, not a staging member check.
- A local `node scripts/v2-browser-smoke.mjs` run passed in this environment for the
  **legacy/standalone** plan: compiler load only after stop, one explicit Send POST with the
  compiled ZIP, and labelled raw fallback under blocked worker/WebAssembly policies. It uses a
  loopback mock portal and relay and does not prove a staging deployment or the current portal
  embed.
- `node scripts/v2-transcript-fixture.mjs /tmp/highlite-v2-transcript-staging.zip` generated
  the canonical pre-transcribed fixture with three transcript segments, four selected frames,
  and no upload. The staging relay upload and member transcript view were not run here.
- The current `/api/capture-upload` route and queued panel are **implemented here but not
  deployed to production**. The contract, 12 MiB bound, transient queued member panel,
  processor-only source read, and CSP origin are present. Isolated Convex HTTP/storage checks
  passed against real loopback Convex, and the synthetic Chromium smoke passed against a
  simulated capture stream and mock upload edge. Neither proves a hosted end-to-end or
  production deployment. The 7-day retention and 20-live-slot bounds are enforced by the
  reservation, expiry read, and hourly cleanup code, but have not been exercised against a
  hosted deployment. The **Stop & upload** disclosure and one-attempt behavior were
  exercised only in the synthetic smoke, not against a hosted capture stream.

Not validated by this document: a real Cloudflare deployment, DNS or certificate issuance,
a real relay host, the CSP on a customer page, browser/mobile compatibility, rate limiting,
a live backup restore, or any production traffic. The portal and relay route tests do not
prove an end-to-end browser deployment. Complete the ordered smoke test for the target
environment before calling it ready; the staging example is optional, not required for the
single production environment.
