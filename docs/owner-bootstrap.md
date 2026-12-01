# Operator owner bootstrap

The portal's first owner account can be created on a fresh deployment without an email
sender by running one internal Convex action. This is an **operator-only, one-time
bootstrap**, not a public sign-up route, portal control, or second auth provider.

`convex/bootstrapOwner.ts#bootstrapOwner`:

- is an `internalAction`, so it has no public API, HTTP route, or browser surface;
- calls Better Auth's own `signUpEmail` with the deployment's password hashing and
  verification settings;
- captures the verification token Better Auth issued for that call through a private,
  in-memory callback and immediately consumes it with Better Auth's built-in `verifyEmail`
  operation for that same newly created account;
- never edits `emailVerified`, a password hash, or an organization/member row directly;
- creates no session, organization, membership, role, or invitation.

After the action succeeds, the operator signs in normally and creates the workspace through
Better Auth's native organization onboarding. Never grant a role or membership as part of
bootstrap.

## What is and is not proven

Email verification here is an **operator-trusted bootstrap**: it records that the operator
inserted this account, not that anyone controls the inbox. Ordinary sign-in still requires a
verified email, and the normal auth mail callbacks are unchanged. Do not describe the account
as inbox-verified or use this path for anyone other than the deployment owner.

## Preconditions

- The deployment has `SITE_URL` and `BETTER_AUTH_SECRET` configured per
  [the portal environment guide](../apps/portal/README.md#3-configure-the-portal-environment).
- No auth user exists yet. The action refuses once any Better Auth user exists, and it
  refuses a target email that already exists. It will not take over, link, re-verify, or
  overwrite a prior public sign-up.
- Deploy this change through the normal reviewed release before running the action. Do not
  use `convex run --push` as a provisioning shortcut.

## One run

1. Generate a fresh password with a local password manager or
   `openssl rand -base64 32`. Do not paste it into chat, a ticket, source, or a command
   argument.
2. Set the two one-shot variables on the intended deployment, preferably in the Convex
   dashboard so the value never enters shell history:

   ```sh
   # Alternative: omit the value so the CLI reads it from stdin.
   npx convex env set HIGHLITE_BOOTSTRAP_OWNER_EMAIL --prod
   npx convex env set HIGHLITE_BOOTSTRAP_OWNER_PASSWORD --prod
   ```

3. Run the internal action against that deployment:

   ```sh
   pnpm --filter @highlite/portal exec convex run bootstrapOwner:bootstrapOwner --prod
   ```

   Success prints only `{ status: "created" }`. The action never returns or logs the
   password, token, link, email, or user id.

4. Remove both variables and confirm they are gone:

   ```sh
   npx convex env remove HIGHLITE_BOOTSTRAP_OWNER_EMAIL --prod
   npx convex env remove HIGHLITE_BOOTSTRAP_OWNER_PASSWORD --prod
   npx convex env list --names-only --prod
   ```

5. Sign in through the portal with the configured email and the generated password, then
   create the workspace through the normal organization UI.

Removing the variables makes the action unusable even if it could be invoked again; the
"no existing users" and "no existing email" checks are additional guards.

## Failure codes

The action throws a safe error with one of these codes:

| Code                      | Meaning                                                                                 |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `not_configured`          | `SITE_URL`, `BETTER_AUTH_SECRET`, or the one-shot email/password variables are missing. |
| `existing_account`        | The configured email already exists. Nothing was verified, linked, or overwritten.      |
| `already_initialized`     | Any auth user already exists. Use the normal invitation flow instead.                   |
| `sign_up_failed`          | Better Auth rejected or did not create the credential account.                          |
| `verification_not_issued` | No verification token was produced for the new account.                                 |
| `verification_failed`     | Better Auth did not complete or persist verification.                                   |

If verification fails after account creation, the action deletes only the account it created
in that invocation so the bootstrap can be retried. If that cleanup also fails, do not retry
blindly: the next run will refuse because a user exists. Inspect the deployment, remove the
one-shot variables, and resolve the account through the normal operator process.

## Boundaries

- Do not make this action public, expose it over HTTP, call it from the portal, or add a
  password field to any UI.
- Do not keep the bootstrap variables as permanent configuration, pass the password as a
  Convex function argument, or write it to a file in the repository.
- Do not add a second identity provider, an admin plugin, a global role, or any app
  user/member/invitation table for this flow.
- Production provisioning is an explicit operator action. Preparing this code does not set
  variables, deploy, or create an account.
