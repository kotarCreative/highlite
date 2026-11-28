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
- Treat `apps/portal` as configuration plus one authenticated, read-only Sessions view in the same app, and follow [its agent rules](apps/portal/AGENTS.md). Better Auth Organizations (the official Convex component) are the only source of tenancy and roles; every private Convex tenant read/write and every session read must validate the Better Auth session and current membership server-side through the shared helper. The portal never accepts uploads and never stores captures, comments, compiled artifacts, or relay secrets; its Sessions view only proxies no-cache reads from the one dedicated v2 relay pinned to that workspace.
- Run `pnpm check` before committing.
