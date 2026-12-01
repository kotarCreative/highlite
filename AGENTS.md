# Agent instructions

## Commit messages

- Use Conventional Commits: `type(scope): imperative summary`.
- Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- Keep the summary concise, imperative, and without a trailing period.
- Use a scope when it adds useful context, such as `sdk`, `core`, `demo`, or `repo`.
- Do not skip the repository's Git hooks or validation checks.

## Project rules

- Keep the browser SDK framework-agnostic and avoid collecting sensitive form data.
- Never claim upstream Scrawl compatibility until its actual schema, license, and processing interfaces are validated.
- Keep browser APIs behind small interfaces where practical so capture behavior can be tested.
- Treat `crates/highlite-compiler` as the canonical compiler. Keep `fixtures/` and the golden tests in sync with contract changes.
- Treat `apps/portal` as configuration plus one authenticated, read-only Sessions view in the same app, and follow [its agent rules](apps/portal/AGENTS.md). Better Auth Organizations (the official Convex component) are the only source of tenancy and roles; every private Convex tenant read/write and every session read must validate the Better Auth session and current membership server-side through the shared helper. The portal-served embed has one flow: an explicit, permission-backed recording start, then a single raw-source upload when the user activates the in-embed **Stop & upload**. Before recording, the embed clearly discloses that **Stop & upload** ends capture and submits the source to the site's configured private Convex storage. That upload is mandatory operator configuration; a missing or mismatched endpoint or signing key fails visibly with manual retry only. There is no separate Send or review control, no upload during recording, after a cancelled start, on permission denial, on lifecycle cancellation, or on unload, and no automatic retry. There is also no browser compile, local save, relay, or automatic-upload fallback. Convex otherwise stores no captures, comments, compiled artifacts, or relay secrets; the legacy Sessions view only proxies no-cache reads from the one dedicated v2 relay pinned to that workspace, and standalone SDK/CLI relay/compiler paths stay separate.
- **Portal embed upload rule is narrow.** The only permitted Convex capture storage is the current portal embed's temporary raw source ZIP at `/api/capture-upload`, transiently queued for processing. Exactly one upload attempt starts when the user deliberately activates **Stop & upload**; it is gated by an exact Origin and a site-scoped upload capability derived from that site's publishable key, exact registered origin, and trusted organization under a server-only deployment signing key. The endpoint and signing key are mandatory deployment configuration, but every registered site receives its own ready-to-paste capability automatically; there is no manual per-site, per-origin, or per-organization token to paste. The upload is bounded to 12 MiB, private (no `getUrl`), and temporarily queued. The embed must not offer the superseded local-compile, local-save, or relay modes, must not upload on capture start, permission denial, lifecycle cancellation, or unload, and must not auto-retry. See [the portal guide](apps/portal/README.md#current-portal-embed-raw-upload).
- **Portal processing is server-side and separate.** The optional, workspace-pinned processor can consume queued sources, compile and transcribe locally, and serve only expiring selected frames and associated narration through a distinct authenticated, no-cache reader in Sessions. Convex stores only the outcome and existing metadata after the raw ZIP is removed. Do not connect this to the legacy relay or publish raw, full bundle, or public artifacts. See [processing portal recordings](apps/portal/README.md#processing-portal-recordings).
- Run `pnpm check` before committing.
