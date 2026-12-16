# Portal integrations

The portal's integration layer connects external providers to a workspace. Admins add a
credential, test it read-only, and manage the connection. An enabled [session automation](../apps/portal/README.md#automations)
can use an OpenAI or Anthropic model and selected MCP tools.

This is separate from the relay's legacy `jira-issue` and `opencode` recipes. Those live in
`crates/highlite-relay`, use local relay configuration, and are not reused by the portal.

## What is supported

- Workspace-scoped provider connections, admin/owner-only.
- **OpenAI** and **Anthropic** model connections, plus workspace-added MCP servers and an
  optional operator-reviewed MCP catalog.
- Write-only credentials, encrypted with AES-256-GCM before storage.
- A read-only connection test per provider.
- Enable/disable, settings updates, credential rotation, and removal.

Out of scope: OAuth authorization-code or user-delegated flows, refresh-token rotation, arbitrary
model provider base URLs, webhooks, chat delivery, and sharing captures beyond the bounded text
allowed by the automation. Client-credentials OAuth for server-to-server MCP connections is
supported.

## MCP servers

There are three ways to connect a remote MCP server. All appear under **MCP tools** on the
Integrations page and share the same tool-permission and automation rules.

All three use the official MCP TypeScript client (`@modelcontextprotocol/client`, the split stable
package) inside Convex, wrapped by `apps/portal/convex/integrations/mcp.ts`. The client owns JSON-RPC
framing, session negotiation, protocol-version agreement, and SSE parsing; the wrapper keeps the
broker's invariants: the exact configured HTTPS endpoint is the only destination, redirects are
never followed and the optional server-initiated GET stream is not opened, request and streamed
response bytes are bounded, the bearer or minted client-credentials token is the only credential
sent, the MCP session id stays stable, and no request, notification, or tool call is retried.
Version negotiation is pinned to the legacy 2025 `initialize` handshake (no discovery probe), and
`mcp_oauth` still mints its token at the workspace's exact configured token endpoint rather than
through OAuth discovery.

### Workspace-added servers (default)

A workspace admin adds a server directly: choose **Custom MCP server**, enter the exact MCP
server URL, choose the tool permissions, and save a bearer token. Repeat for each server; a
workspace can have multiple custom MCP connections.

- The URL must be public HTTPS. Security checks reject plain HTTP, redirects, private and
  loopback hosts, credentials in the URL, and non-HTTP schemes before a connection is tested.
- The token is write-only and encrypted with `HIGHLITE_INTEGRATION_SECRET_KEY`; it is never
  returned, logged, or sent to the browser.
- Convex remains the only egress point. The browser never contacts the MCP server directly, and
  each test or tool call is made server-side by Convex.
- Tool permissions offer two choices:
  - **Read-only** exposes only tools whose MCP annotations set `readOnlyHint: true`. Generated
    automations can use those reads but cannot make writes through the connection.
  - **Full access** also exposes write and destructive tools. It does not change what the supplied
    credential can access, and generated automations follow this preset for both reads and
    writes, including destructive tools, in an exact approved plan.
  - Existing non-destructive write settings stay in effect until an admin explicitly chooses a
    new permission. They are never upgraded to Full access automatically. A legacy
    non-destructive write connection allows reads and non-destructive writes in generated
    automations, but not destructive tools.
- Unannotated tools are treated as writes. A server that does not publish MCP annotations will
  therefore expose no tools in Read-only and has no eligible tools for generated automations
  under Read-only. Under a legacy non-destructive write or Full access preset, unannotated tools
  are eligible only as write steps.
- MCP annotations are server-provided hints, not a security boundary. A compromised or
  misconfigured server can mislabel a destructive tool as read-only. Only connect trusted servers,
  and prefer the operator catalog when a deployment must restrict tools and hosts.

An admin-supplied server is trusted at workspace level. This POC does not review the server,
its advertised tools, or where its hostname resolves, and it does not restrict egress to a
reviewed host list. Treat the token as least-privilege and the server as an admin-chosen
dependency. Hardening and allowlisting are a later decision. Do not claim SSRF-proof behavior
or reviewed-tool guarantees for these connections.

Workspace-added MCP connections have no configurable change limit. Automation generation and
runtime both follow the connection's permission preset: **Read-only** allows reads only; a legacy
non-destructive write connection allows reads and non-destructive writes; **Full access** allows
all discovered tools, including destructive ones. Every write or destructive step remains explicit
in the reviewed plan and requires exact approval, and all steps run within the shared per-run
budgets; each write step is claimed once and an uncertain write is never retried. The optional
operator catalog stays separately pinned with its deployment-configured `read`/`automatic` tool
modes and permits at most one write per connection per run. Recording disclosure marker versions
remain cumulative: judges require version 4 for on-demand recorded interactions and screenshots;
deterministic writes require version 3 and deterministic reads require version 2.

Highlite follows MCP tool-list pagination within its discovery limits. The authoring model
receives a bounded, prompt-relevant metadata shortlist on its first turn and may search more
eligible metadata on demand rather than receiving the full catalog. It can only put tools from
that shortlist or its searches into a new plan and cannot invoke them while drafting. A patch
starts from the saved revision, retains untouched steps, and revalidates the resulting plan with
current permissions. Authoring accepts tool metadata up to the MCP transport bound of 32 KiB
and keeps the exact schema for plan validation. A 36 KiB shortlist/search budget fits one large
schema with its bounded metadata. Runtime grants stay compatible with the executor's 8 KiB
protocol bound by removing only JSON Schema annotation keywords at actual schema nodes when needed, preserving validation
and structural keys; a schema that still cannot fit fails closed before dispatch. Diagnostics
report counts and a known official Linear `save_issue` inclusion boolean without logging
arbitrary tool names, schemas, or model output.

### OAuth client credentials

Choose **OAuth MCP server** when the MCP server uses OAuth 2.0 client credentials for
server-to-server access. Configure:

- **MCP server URL** — the exact public HTTPS MCP endpoint.
- **Token endpoint** — the exact public HTTPS OAuth token endpoint.
- **Client ID** — the OAuth client identifier.
- **Client secret** — write-only and encrypted with the other integration credentials.
- **Client authentication** — `client_secret_basic` or `client_secret_post`.
- **Scope** and **Resource / audience** — optional values sent with the token request.

The client secret never reaches the browser or the automation sandbox. At the start of an
automation run, Convex exchanges the client credentials for an access token, encrypts that
token, and stores it with the run. The sandbox only receives a broker binding scoped by its
opaque per-run permit; the Convex broker swaps that capability for the current access token
before contacting the MCP server. An expired token is minted again on demand. Tokens and the run
record expire together.

A token-endpoint failure, a rejected client, an oversized or malformed response, or a non-Bearer
token fails the connection test or run with an opaque error. Redirects and non-public token
endpoints are rejected.

### Optional operator catalog

Set `HIGHLITE_MCP_SERVERS` in the **Convex deployment**, not in the browser or executor, to pin
known endpoints and their tool modes. For example:

```json
[
  {
    "id": "triage",
    "label": "Issue triage",
    "url": "https://mcp.example.com/tools",
    "tools": [
      { "name": "find_issue", "mode": "read" },
      { "name": "create_triage_ticket", "mode": "automatic" }
    ]
  }
]
```

Use a trusted Streamable HTTP MCP server and its exact HTTPS endpoint. Workspace admins select a
catalog entry and save a write-only bearer token; the URL and tool modes are fixed by the
operator. The catalog is a security control, not a tool hint: review the actual server
implementation, keep credentials least-privilege, and use tools that enforce project/destination
constraints on the server. Never list unrestricted fetch, shell, destructive tools, or updates
to existing issues. Names, endpoint, and modes are pinned to the enabled revision. Tool
discovery is not authorization, and metadata advertised by the server cannot add tools. The
connection test never calls a tool.

A catalog entry may additionally expose the one reviewed issue-create action by pinning both its
destination and the exact upstream tool:

```json
{
  "id": "issues",
  "label": "Issue tracker",
  "url": "https://issues.example.com/mcp",
  "tools": [{ "name": "create_issue", "mode": "automatic" }],
  "issueAction": { "destination": "acme/issues", "tool": "create_issue" }
}
```

`issueAction.tool` must be one of that entry's `automatic` tools. The destination is
operator-owned and is the only value the reviewed action may pass; the workspace draft, embed,
recording, and script cannot choose or widen it. The operator must verify that the tool creates
one new non-offensive ticket from exactly `{ destination, title, body }` and cannot update,
comment on, transition, delete, or route elsewhere. A workspace draft that selects a catalog
entry without this pin cannot enable the reviewed write.

The catalog remains the path for restricting egress to reviewed hosts. Use it when a workspace
must be limited to operator-approved endpoints rather than any public HTTPS server an admin
chooses.

## Architecture

```text
portal /integrations (admin)
        │
        ▼
Convex action  connect / rotateSecret / test
        │  validate provider config and secret
        │  AES-256-GCM encrypt (server key)
        ▼
internal mutation  integrationStore
        │
        ├── integrations        non-secret config + state
        └── integrationSecrets  iv + ciphertext only
```

### Provider registry

`apps/portal/convex/integrations/integrationProviders.ts` is the single registry. Each entry declares:

- `id`, `name`, `category`, `description`, `docsUrl`;
- non-secret `configFields` (text or select, validation bounds, defaults);
- write-only `secretFields`;
- `capabilities`;
- `testConnection`, a read-only probe with a fixed API path and a restricted HTTPS destination
  (the custom MCP entry instead probes its validated admin-supplied HTTPS endpoint);
- workflow operations where supported, also with fixed API paths and restricted destinations, or
  the validated MCP endpoint for the custom entry.

The catalog returned to the portal is derived from this registry, so the UI never hardcodes a
provider list. Model providers keep their API paths and hosts fixed in code. `mcp_custom` and
`mcp_oauth` accept admin-supplied URLs; those URLs are validated as public HTTPS MCP endpoints
with no redirects before any call, and are never used as model provider endpoints. `mcp_oauth`
also validates its token endpoint the same way.

### Data model

`integrations` stores `workspaceId`, `providerId`, label, non-secret config, connection state,
last test time/error code, and timestamps. It never stores a credential.

`integrationSecrets` stores `workspaceId`, `integrationId`, `providerId`, `keyVersion`, `iv`,
and `ciphertext`. Browser-facing functions only check that a matching credential exists;
only server actions receive and decrypt ciphertext.

One workspace can have at most one connection per model or catalog provider. Custom MCP servers
are the exception: a workspace can add multiple `mcp_custom` and `mcp_oauth` connections, each
with its own URL, label, and credential. The mutation checks uniqueness unless the provider
registry allows multiple connections.

An OAuth connection's access token is stored encrypted with the automation run, alongside its
expiry. The run record and token are removed together; the client secret remains only in
`integrationSecrets`.

### Credential encryption

`apps/portal/convex/integrations/integrationSecrets.ts` owns the crypto:

- AES-256-GCM, 12-byte random IV, 128-bit tag.
- AAD is `highlite.integration-credential.v1\n<providerId>\n<orgId>`, so a copied row cannot be
  decrypted for another provider or tenant.
- The key is `HIGHLITE_INTEGRATION_SECRET_KEY`: 32 random bytes encoded as base64 or
  base64url. Generate it with `openssl rand -base64 32`.
- Missing or malformed configuration fails closed with `integration_not_configured`.
- Plaintext is never persisted, logged, returned by a query/mutation/action, or included in an
  error. The UI can rotate or remove a credential but cannot read it back.

Key rotation (`keyVersion`) is reserved for a future re-encryption job; do not change the
version without one.

## Configuration

Set the key on the **Convex deployment**, not in `.env.local`, Worker config, or a `VITE_`
variable:

```sh
pnpm --filter @highlite/portal exec convex env set HIGHLITE_INTEGRATION_SECRET_KEY
```

The command prompts for the value, so it does not enter shell history. Use the deployment that
matches the portal's `VITE_CONVEX_URL` / `VITE_CONVEX_SITE_URL`. Never reuse the capture signing
key, processor token, relay token, Better Auth secret, or an email credential.

`HIGHLITE_MCP_SERVERS` is separate and optional. Set it only to pin reviewed MCP endpoints;
workspaces can add their own public HTTPS server without it.

Set it on the intended deployment:

```sh
# dev deployment selected by convex dev
pnpm --filter @highlite/portal exec convex env set HIGHLITE_INTEGRATION_SECRET_KEY

# explicit production deployment, only when a release is authorized
pnpm --filter @highlite/portal exec convex env set --prod HIGHLITE_INTEGRATION_SECRET_KEY
```

## Using the portal

Open **Integrations** from the profile menu in the portal header as an owner or admin:

1. Choose a provider. For an MCP server, either choose **Custom MCP server** and enter its URL,
   or select an operator catalog entry.
2. Fill in the provider's settings and credential fields.
3. Save. The credential is encrypted before the connection row is written.
4. Select **Test**. This makes a read-only probe; for MCP it checks the configured
   endpoint and counts tools allowed by the connection settings without invoking one.
5. Use **Rotate key** to replace the credential, **Edit** for non-secret settings, or
   **Remove** to delete the connection and its ciphertext.

Members do not see the page, the provider list, or any connection data. Direct-link access
renders an access-denied state, and every backend function rechecks the live Better Auth
membership.

### Test Linear, Jira Cloud, and GitHub

Choose **Custom MCP server** for each of these hosted endpoints:

| Provider                                                                                                                           | MCP server URL                        | Bearer credential                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Linear](https://linear.app/docs/mcp)                                                                                              | `https://mcp.linear.app/mcp/readonly` | Linear API key with **Read** access. Use `https://mcp.linear.app/mcp` with **Full access** only if generated automations need to write.                                                                    |
| [Jira Cloud (Atlassian Rovo MCP)](https://developer.atlassian.com/cloud/rovo-mcp/guides/configuring-authentication-via-api-token/) | `https://mcp.atlassian.com/v2/mcp`    | Atlassian service-account API key. An Atlassian admin must enable API-token authentication and grant the required Jira read scopes. Personal Atlassian tokens use Basic auth and do not work in this form. |
| [GitHub](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md)                                              | `https://api.githubcopilot.com/mcp/`  | GitHub personal access token with read permissions for a test repository. Keep the trailing slash.                                                                                                         |

Interactive OAuth sign-in is not currently supported. The separate **OAuth MCP server** form is
for server-to-server client credentials, not browser consent.

For a first connection test, use **Read-only** and a short-lived, least-privilege credential
for a test project or repository. Enter the credential in the Integrations form, not in the URL.
**Test** verifies the MCP handshake and lists tools; it does not run a tool or send recording
data. To check that an automation can use the connection, select it and generate a draft without
enabling it. A successful handshake alone does not guarantee that the server marks any tools
as read-only.

### Legacy Jira Cloud connections

Existing native Jira Cloud credentials are retained but cannot be used in automations. Add a
reviewed Jira MCP server to the catalog, or a workspace-added MCP server you trust, to use Jira
tools. Legacy credentials are not forwarded to MCP servers or migrated automatically.

## Adding a provider

1. Add one entry to `convex/integrations/integrationProviders.ts`.
2. Declare only the non-secret config fields the provider needs. Keep model provider API paths
   and allowed hosts fixed in code; do not accept arbitrary model base URLs. The custom MCP
   entry is the deliberate exception: its URL is validated as public HTTPS, rejects redirects
   and private/loopback hosts, and is used only for MCP transport. Jira Cloud validates a single
   site label under `atlassian.net` on save and before each test.
3. Declare the write-only secret fields.
4. Implement `testConnection` using the injected `fetch`. Use a timeout, bounded response
   reads, fixed or validated HTTPS endpoints, and opaque error messages. Never put an upstream
   body, credential, or response header into a returned message.
5. Add coverage in `integrationProviders.test.ts`.
6. Run:

```sh
pnpm --filter @highlite/portal typecheck
pnpm --filter @highlite/portal test
```

No new table, route, UI form, or credential flow is needed. The catalog and form are generated
from the registry entry.

## Security invariants

- **Tenancy.** Every entry point uses `apps/portal/convex/lib/tenant.ts`. `expectedOrgId` is an
  equality assertion only. Connections are resolved through the caller's workspace, never by
  `_id` alone, and another tenant's ID returns `integration_not_found`.
- **Admin only.** The catalog/overview and every connection write require owner/admin.
- **No plaintext at rest.** Only `iv` and `ciphertext` are stored.
- **No plaintext in responses.** DTOs contain provider metadata, non-secret config, state, and
  timestamps only.
- **Read-only tests.** A test may call a provider's models/metadata endpoint. It must not create
  resources, publish content, or send capture/session data.
- **Endpoint policy.** Model providers use fixed code-owned API paths and hosts. An
  admin-supplied MCP URL is validated as public HTTPS and is contacted only by Convex, with
  redirects rejected and private/loopback hosts refused. The browser never receives the URL
  handling or the token.
- **POC trust boundary.** An admin-supplied MCP server is trusted at workspace level and is not
  reviewed by the deployment operator. The optional `HIGHLITE_MCP_SERVERS` catalog is the
  reviewed, pinned path and the way to restrict egress to reviewed hosts. Do not describe an
  admin-added server as SSRF-proof, allowlisted, or tool-reviewed.
- **Bounded I/O.** Tests use a 10-second timeout, reject redirects, and read at most 64 KiB.
- **No capture interaction in tests.** Only the enabled workflow operation receives bounded
  processor text. Neither connection tests nor live operations receive images, audio, or bundles.

## Testing

Portal tests cover:

- registry uniqueness and catalog projection;
- label/config/secret validation, including unknown keys and control characters;
- AES-GCM round-trip, random IVs, tamper rejection, wrong-provider/wrong-org AAD, wrong key,
  malformed key, and malformed stored JSON;
- provider request shape and status classification without echoing bodies;
- tenant/role matrix, cross-workspace isolation, stale-org behavior, duplicate connections,
  no-secret-in-response, rotation, disable, and removal.

```sh
pnpm --filter @highlite/portal test
```
