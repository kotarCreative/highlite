# Portal integrations

The portal's integration layer connects external providers to a workspace. It is currently a
**connection framework**: admins add a provider credential, test it read-only, and manage the
connection. It does not read capture sessions, generate issues, create external resources, or
run automatically yet.

This is separate from the relay's legacy `jira-issue` and `opencode` recipes. Those live in
`crates/highlite-relay`, use local relay configuration, and are not reused by the portal.

## What is supported

- Workspace-scoped provider connections, admin/owner-only.
- A declarative provider registry. Current providers: **OpenAI** and **Anthropic**.
- Write-only credentials, encrypted with AES-256-GCM before storage.
- A read-only connection test per provider.
- Enable/disable, settings updates, credential rotation, and removal.

Deliberately out of scope in this first slice: OAuth, token refresh, arbitrary provider base
URLs, webhooks, automatic triggers, issue creation, chat delivery, and any session/capture
payload.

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

`apps/portal/convex/lib/integrationProviders.ts` is the single registry. Each entry declares:

- `id`, `name`, `category`, `description`, `docsUrl`;
- non-secret `configFields` (text or select, validation bounds, defaults);
- write-only `secretFields`;
- `capabilities`;
- `testConnection`, a fixed-endpoint read-only probe.

The catalog returned to the portal is derived from this registry, so the UI never hardcodes a
provider list.

### Data model

`integrations` stores `workspaceId`, `providerId`, label, non-secret config, connection state,
last test time/error code, and timestamps. It never stores a credential.

`integrationSecrets` stores `workspaceId`, `integrationId`, `providerId`, `keyVersion`, `iv`,
and `ciphertext`. It is only read by internal functions called from a server action.

One workspace can have at most one connection per provider in this slice. The mutation checks
this under Convex's serializable transaction.

### Credential encryption

`apps/portal/convex/lib/integrationSecrets.ts` owns the crypto:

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

Set it on the intended deployment:

```sh
# dev deployment selected by convex dev
pnpm --filter @highlite/portal exec convex env set HIGHLITE_INTEGRATION_SECRET_KEY

# explicit production deployment, only when a release is authorized
pnpm --filter @highlite/portal exec convex env set --prod HIGHLITE_INTEGRATION_SECRET_KEY
```

## Using the portal

Open **Integrations** from the profile menu in the portal header as an owner or admin:

1. Choose a provider from the catalog.
2. Enter a connection name, optional non-secret settings, and the credential.
3. Save. The credential is encrypted before the connection row is written.
4. Select **Test connection**. This calls only the provider's read-only metadata endpoint.
5. Use **Rotate key** to replace the credential, **Edit** for non-secret settings, or
   **Remove** to delete the connection and its ciphertext.

Members do not see the page, the provider catalog, or any connection data. Direct-link access
renders an access-denied state, and every backend function rechecks the live Better Auth
membership.

## Adding a provider

1. Add one entry to `convex/lib/integrationProviders.ts`.
2. Declare only the non-secret config fields the provider needs. Do not add a user-supplied
   base URL; keep the endpoint fixed in code so the connection test cannot be used for SSRF.
3. Declare the write-only secret fields.
4. Implement `testConnection` using the injected `fetch`. Use a timeout, bounded response
   reads, fixed HTTPS endpoints, and opaque error messages. Never put an upstream body,
   credential, or response header into a returned message.
5. Add coverage in `integrationProviders.test.ts`.
6. Run:

```sh
pnpm --filter @highlite/portal typecheck
pnpm --filter @highlite/portal test
```

No new table, route, UI form, or credential flow is needed. The catalog and form are generated
from the registry entry.

## Security invariants

- **Tenancy.** Every entry point uses `convex/lib/tenant.ts`. `expectedOrgId` is an equality
  assertion only. Connections are resolved through the caller's workspace, never by `_id`
  alone, and another tenant's ID returns `integration_not_found`.
- **Admin only.** The catalog/overview and every connection write require owner/admin.
- **No plaintext at rest.** Only `iv` and `ciphertext` are stored.
- **No plaintext in responses.** DTOs contain provider metadata, non-secret config, state, and
  timestamps only.
- **Read-only tests.** A test may call a provider's models/metadata endpoint. It must not create
  resources, publish content, or send capture/session data.
- **Bounded I/O.** Tests use a 10-second timeout, reject redirects, and read at most 64 KiB.
- **No capture interaction.** This layer has no access to recording frames, transcripts, or
  bundles. A future capability that consumes them needs a separate scope decision.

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
