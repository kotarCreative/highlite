# Deployment preparation: operator-run staging

This document is an **operator-run staging runbook**, not a deployment. Nothing here
publishes a Worker, creates a Convex deployment, provisions a relay, sets a secret, or adds a
DNS record. It prepares the pieces that an operator may use when they have an explicit
staging target and the credentials to reach it.

The repository still does not configure a hosted portal or relay deployment. In particular,
`apps/portal/wrangler.jsonc` is the build input, the Vite/Cloudflare plugin writes the
deployable `dist/server/wrangler.json` at build time, and this repository does not add
Cloudflare routes, custom domains, or production secrets. The files under `deploy/relay` are
operator samples, not an activated deployment.

Use reserved `example.com` names in this document as placeholders. Do not copy them into a
hosted deployment without replacing them with the operator's own exact origins.

Related material:

- [Portal guide](../apps/portal/README.md)
- [Relay guide](../crates/highlite-relay/README.md)
- [Browser evidence compiler contract](browser-evidence-compiler.md)
- [Staging relay service sample](../deploy/relay/highlite-relay@.service)
- [Caddy TLS proxy sample](../deploy/relay/Caddyfile)
- [Staging relay env example](../deploy/relay/relay-staging.env.example)

## What is deployed

A staging environment has four independently isolated pieces:

| Piece             | Runs on                | Stores                                         | Never stores                       |
| ----------------- | ---------------------- | ---------------------------------------------- | ---------------------------------- |
| Portal Worker     | Cloudflare Workers     | Nothing capture-related                        | Captures, ZIPs, frames, comments   |
| Convex deployment | Convex                 | Workspace, embed config, Better Auth records   | Captures, relay tokens, sessions   |
| Relay             | Operator's Linux host  | Verbatim v2 compiled ZIPs under its `v2/` tree | Portal credentials, compiled code  |
| Caddy             | Same host as the relay | TLS certificates and Caddy state               | Request/response bodies by default |

The browser sends a compiled ZIP **directly** to the relay's `/v2/sessions` route only after
the user explicitly activates **Send capture**. The portal Worker reads sessions through a
server-side gateway with the relay read token. Captures never pass through the portal or
Convex. See [Browser evidence compiler](browser-evidence-compiler.md) for the contract.

## Environment separation

Staging and production must not share a Worker, Convex deployment, relay process, data
directory, token, Caddy site, or Better Auth organization pin. Use a table like this and fill
it in outside the repository before an operator starts:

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
- The `wasm32-unknown-unknown` Rust target for a working v2 browser compiler.
- A Cloudflare account with Workers access and a DNS/TLS plan for the relay host.
- A Convex account and separate staging/production deployments.
- A Linux host with systemd and Caddy 2.x for the relay.
- Cloudflare Email Sending configured for auth mail (beta; see the portal guide).
- A secret store for the relay tokens, Convex deploy key, and the three portal gateway
  values. Do not put those values in this repository.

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
needs the WASM target. Record the commit SHA that produced the binary and Worker build; the
same SHA must be used for staging and for the eventual production promotion.

## 1. Prepare the relay host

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

## 2. Put TLS in front of the relay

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

## 3. Configure Convex for staging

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

## 4. Build and deploy the staging portal Worker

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
Missing, partial, or malformed values make the Sessions view fail closed.

Setting a secret creates a new Worker version and deploys it. Until all three are present,
the portal is reachable but the Sessions gateway returns its generic unavailable response.
Do not add a fallback relay or a public viewer to work around a missing secret.

Record the deployed version for rollback:

```sh
pnpm --filter @highlite/portal exec wrangler deployments list \
  --name highlite-portal-staging
pnpm --filter @highlite/portal exec wrangler versions list \
  --name highlite-portal-staging
```

## 5. Staging smoke test

Run this in order on the staging host and staging portal. Use synthetic capture content only.
A local `pnpm test:e2e` or `node scripts/browser-smoke.mjs` run is useful, but it exercises
the SDK demo, not this deployed portal/relay/CSP path; it is not staging sign-off.

### 5.1 Prepare the embedding page

1. The staging owner and organization from 4.1 are already active. Open the canonical portal
   origin and create a site whose exact origin is the page that will host the embed, for
   example `https://app-staging.example.com`. Add that same origin to
   `HIGHLITE_RELAY_ALLOWED_ORIGINS`.
2. Copy the generated v2 snippet and add the staging relay attributes:

   ```html
   <script
     defer
     src="https://portal-staging.example.com/embed/v2.js"
     data-highlite-key="pk_staging_example"
     data-highlite-relay-endpoint="https://relay-staging.example.com/v2/sessions"
     data-highlite-relay-token="<staging-ingest-only-token>"
   ></script>
   ```

   The token is browser-visible by design and must be ingest-only. Never put the relay read
   token, a portal token, or a read link in the page. If section 3/4 used the Workers.dev
   origin, the `src` must use that exact origin instead of the custom domain; never mix them.

3. Set the host page's CSP with exact origins: the portal origin in `script-src`, the portal
   and relay origins in `connect-src`, `'wasm-unsafe-eval'` in `script-src`, and
   `worker-src blob:`. Do not add `unsafe-eval` or a wildcard. Keep `style-src` scoped to the
   runtime's styles.

### 5.2 Browser → local compile

1. Open the page in a real secure context (HTTPS, or loopback for local testing) in Chromium
   with DevTools Network open. Clear the network log.
2. Start a capture from the explicit user control; grant only the permissions the test
   needs. Do not enable microphone unless the test is specifically about narration.
3. Stop the capture. Confirm:
   - no request to `/v2/sessions` has happened yet;
   - `/embed/compiler-v2.wasm` is requested only after stop;
   - the review shows the local final frames and the optional comments field;
   - a successful compile has no state badge; with no relay configured it offers the local
     save, and with the staging relay configured it offers **Send capture** instead of a
     local save. A compile failure says **Raw capture — not compiled**, offers **Save raw
     ZIP**, and offers no Send.
4. Confirm no ZIP is downloaded until the local save link is activated. Do not click Send
   yet.

The browser compiler does not transcribe. A live capture with narration keeps audio; no
transcript is expected. The separate pre-transcribed fixture in 5.5 covers existing
transcript text.

### 5.3 Explicit Send

1. With a compiled bundle, activate **Send capture** exactly once. Confirm:
   - one `POST` to `https://relay-staging.example.com/v2/sessions` with
     `Content-Type: application/zip`;
   - no portal or Convex request carries the ZIP;
   - the response is `201` (first) or `200` (duplicate) and contains only
     `{ "sessionId": "...", "status": "ready" }`;
   - the review does not show a read link, read token, bundle URL, or relay credentials;
   - send mode offers no local save link for a compiled bundle; the raw fallback stays local
     and never offers Send.
2. Negative check: make the relay token invalid or block the relay origin in the host CSP.
   The review must stay open with a visible failure and a retry action. It must not retry
   automatically, switch endpoints, proxy through the portal, or downgrade to v1. Restore the
   correct token/CSP afterward.
3. Record the returned session ID in the test notes without recording the ingest token.

### 5.4 Member Sessions check, roles, and logout

1. Invite a second user as a **member** through the organization plugin and accept the
   invitation in a separate browser profile.
2. As the member, open Sessions. Confirm the just-sent session appears, the detail opens,
   frames render, and the bundle downloads. Confirm every response carries
   `Cache-Control: no-store` and contains no relay URL, read token, or upstream error text.
   Because the browser does not transcribe, this live session's detail has no
   `frameNarration` and its frames show no **Narration** labels; narration audio may still be
   present. The pre-transcribed fixture in 5.5 covers transcript text separately.
3. Confirm the member cannot see site keys, private site configuration, or Admin actions.
   As an admin, confirm sites and team invitations are available. As the owner, confirm the
   owner-only role path is present; do not grant owner to a test member unless the test is
   specifically about that guard.
4. Demote or remove the member, then reload Sessions in that profile. The next request must
   be rejected without serving cached data. Check that no relay call is needed for the
   rejection by watching the portal response, not by exposing relay logs.
5. Sign out and reload. Confirm no tenant, session, frame, or bundle data renders, and the
   browser does not retain a usable read link. Also verify a user in a different organization
   sees no sessions from the pinned workspace.
6. As a member, attempt an upload, delete, or other write against the gateway. The gateway is
   read-only; confirm there is no such route or capability and no capture storage appears in
   Convex.

### 5.5 Separate pre-transcribed fixture

The v2 browser path never runs speech-to-text, so transcript behavior needs a capture whose
manifest already contains transcript segments. The repository's v2 transcript harness is
`scripts/v2-transcript-fixture.mjs` (owned by the v2 transcript worker). It compiles the
canonical pre-transcribed `fixtures/capture.json` through the production WASM processor and
SDK archive and writes a relay-acceptable ZIP; it never uploads or contacts a relay. Verify
the script is present in the build commit before running this step.

Local preflight:

```sh
pnpm --filter @highlite/portal embed:build
node scripts/v2-browser-smoke.mjs
rm -f /tmp/highlite-v2-transcript-staging.zip
node scripts/v2-transcript-fixture.mjs /tmp/highlite-v2-transcript-staging.zip
sha256sum /tmp/highlite-v2-transcript-staging.zip
```

The fixture script writes with exclusive-create semantics, so it refuses to silently
replace an existing file. Remove the previous ZIP (as above) or choose a new path when
rerunning this check.

`scripts/v2-browser-smoke.mjs` is a loopback mock-portal/mock-relay smoke. It checks the
documented CSP, that the compiler loads only after stop, that nothing uploads before Send,
that a raw fallback never offers Send, and that one explicit Send makes exactly one
`/v2/sessions` POST. It does not contact staging.

Upload the generated pre-transcribed ZIP to the **staging** relay as an operator-assisted
check of transcript preservation and the Sessions view. This is not the browser Send path;
the live browser test in 5.3 covers that path. Use a fresh staging data directory or a fresh
fixture session ID for this check: the fixture is `session-1`, and a duplicate upload returns
`200` while keeping the first stored bytes.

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

The portal has no capture data to back up. Its code is reproducible from the commit and
lockfile. Back up the secret names and locations, not secret values in git. Keep the systemd
unit, Caddyfile, and env file templates under version control; fill them through the secret
store.

Do a restore drill at least quarterly and record the date, backup ID, restored session,
bundle checksum, and restore target.

## 8. Security and observability

- **Tokens.** The ingest token is browser-visible and any visitor to the embedding origin can
  reuse it. Treat it as a scoped capability, rotate it, and keep the read token server-side.
  The relay accepts comma-separated token lists for rotation. Rotate ingest by adding the new
  token to the relay list, updating the embed snippet, then removing the old value; rotate
  read by adding the new token, updating the portal Worker secret, then removing the old
  value. Never log a token or put one in a URL, query string, cookie, or signed link.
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

## 9. Production promotion guardrails

This runbook does **not** authorize a production launch. When production is explicitly
approved:

1. Promote the same commit SHA and build artifacts that passed staging. Do not rebuild from
   an unrecorded working tree.
2. Rebuild the portal with the production `VITE_CONVEX_URL` / `VITE_CONVEX_SITE_URL` pair,
   then deploy the generated config as `highlite-portal` (no staging `--name`). Attach the
   production canonical hostname with `--domain`, or use the exact Workers.dev URL
   consistently; set `SITE_URL` to that same origin. Set the three production gateway values
   as that Worker's secrets; never reuse staging tokens or the staging organization pin.
3. Use the production Convex deployment and production-only deploy key, the
   `highlite-relay@production` instance, its own data directory, and the production Caddy
   site block. Do not copy staging data, Convex exports, or env files into production.
4. Run the ordered smoke test from section 5 against production with controlled, authorized
   test data. Follow the production retention and deletion policy; do not use customer
   captures for a smoke test.
5. Record the Worker version, relay binary SHA, Convex deploy, Caddyfile revision, and the
   smoke-test result before announcing the environment.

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
- A local `node scripts/v2-browser-smoke.mjs` run passed in this environment: compiler load
  only after stop, one explicit Send POST with the compiled ZIP, and labelled raw fallback
  under blocked worker/WebAssembly policies. It uses a loopback mock portal and relay and
  does not prove a staging deployment.
- `node scripts/v2-transcript-fixture.mjs /tmp/highlite-v2-transcript-staging.zip` generated
  the canonical pre-transcribed fixture with three transcript segments, four selected frames,
  and no upload. The staging relay upload and member transcript view were not run here.

Not validated by this document: a real Cloudflare deployment, DNS or certificate issuance,
a real relay host, the CSP on a customer page, browser/mobile compatibility, rate limiting,
a live backup restore, or any production traffic. The portal and relay route tests do not
prove an end-to-end browser deployment. Complete the ordered staging smoke test before
calling a staging environment ready.
