/**
 * Operator-only, one-time owner bootstrap.
 *
 * This is an internal action, not a public API, HTTP route, or portal control.
 * It exists so a new deployment can get its first credential account without an
 * email sender: it calls Better Auth's own `signUpEmail`, captures the
 * verification token that Better Auth just issued, and immediately consumes it
 * through Better Auth's built-in `verifyEmail` operation for that same newly
 * created account. It never updates a verification flag or password hash by
 * hand, never links an existing identity, and never grants an organization
 * role: the operator signs in afterwards and creates the workspace through the
 * plugin's normal onboarding.
 *
 * Safety properties:
 *
 * - It refuses to run when any auth user already exists, so it cannot attach to
 *   or verify a prior public sign-up.
 * - It refuses a pre-existing target email explicitly, even if the broader
 *   emptiness check is bypassed by a future change.
 * - It confirms that the user row it read back is the one `signUpEmail` created
 *   in this invocation before issuing any verification.
 * - The verification callback is overridden only on this private instance,
 *   only to capture the token instead of sending mail. Ordinary HTTP auth still
 *   requires a verified email and still sends the configured auth mail.
 * - No password, token, link, or user identifier is returned or logged. On a
 *   verification failure it deletes only the account it created in this run.
 *
 * Enable it for one run with `HIGHLITE_BOOTSTRAP_OWNER_EMAIL` and
 * `HIGHLITE_BOOTSTRAP_OWNER_PASSWORD` on the Convex deployment, then remove
 * both variables immediately. Reading the password from deployment secrets
 * keeps it out of command arguments, shell history, and Convex logs.
 */

import type { GenericCtx } from '@convex-dev/better-auth';
import { betterAuth } from 'better-auth/minimal';
import { v } from 'convex/values';

import type { DataModel } from './_generated/dataModel';
import { internalAction } from './_generated/server';
import { createAuthOptions, hasAuthRuntimeConfig } from './auth';

const OWNER_EMAIL_ENV = 'HIGHLITE_BOOTSTRAP_OWNER_EMAIL';
const OWNER_PASSWORD_ENV = 'HIGHLITE_BOOTSTRAP_OWNER_PASSWORD';

/** Operator-facing display name; the email is never used to derive it. */
const OWNER_NAME = 'Owner';

type OwnerBootstrapErrorCode =
  | 'not_configured'
  | 'already_initialized'
  | 'existing_account'
  | 'sign_up_failed'
  | 'verification_not_issued'
  | 'verification_failed';

/** Safe, stable failure raised to the operator's `convex run` invocation. */
class OwnerBootstrapError extends Error {
  readonly code: OwnerBootstrapErrorCode;

  constructor(code: OwnerBootstrapErrorCode, message: string) {
    super(message);
    this.name = 'OwnerBootstrapError';
    this.code = code;
  }
}

function fail(code: OwnerBootstrapErrorCode, message: string): never {
  throw new OwnerBootstrapError(code, message);
}

function readBootstrapCredentials(): { email: string; password: string } | null {
  const rawEmail = process.env[OWNER_EMAIL_ENV];
  const password = process.env[OWNER_PASSWORD_ENV];

  if (typeof rawEmail !== 'string' || rawEmail.trim().length === 0) {
    return null;
  }
  // Never trim a password: surrounding spaces are significant. A blank value
  // still counts as missing so an empty secret cannot become a credential.
  if (typeof password !== 'string' || password.trim().length === 0) {
    return null;
  }

  return { email: rawEmail.trim().toLowerCase(), password };
}

/**
 * Build the private auth instance used only inside this action.
 *
 * The shared options are reused unchanged so hashing, verification
 * requirements, rate-limit configuration, plugins, and the component adapter
 * are exactly the production ones. The only override replaces the verification
 * mail callback with an in-memory capture of the token Better Auth generated.
 */
function createOwnerBootstrapAuth(
  ctx: GenericCtx<DataModel>,
  captureVerificationToken: (token: string) => void,
) {
  const options = createAuthOptions(ctx);
  return betterAuth({
    ...options,
    emailVerification: {
      ...options.emailVerification,
      sendVerificationEmail: async ({ token }) => {
        captureVerificationToken(token);
      },
    },
  });
}

/**
 * Create the first owner credential account, then verify it through Better
 * Auth's built-in verification operation.
 *
 * The return value is deliberately only a status. It does not expose the email,
 * user id, session, password, or verification token, and it makes no inbox
 * claim: verification here is an operator-trusted bootstrap, not proof that the
 * operator controls the address.
 */
export const bootstrapOwner = internalAction({
  args: {},
  returns: v.object({ status: v.literal('created') }),
  handler: async (ctx) => {
    if (!hasAuthRuntimeConfig()) {
      fail(
        'not_configured',
        'Set SITE_URL and BETTER_AUTH_SECRET on the deployment before bootstrapping an owner.',
      );
    }

    const credentials = readBootstrapCredentials();
    if (credentials === null) {
      fail(
        'not_configured',
        `Set ${OWNER_EMAIL_ENV} and ${OWNER_PASSWORD_ENV} on the deployment for one bootstrap run.`,
      );
    }

    const captured: { token?: string } = {};
    const auth = createOwnerBootstrapAuth(ctx, (token) => {
      captured.token = token;
    });
    const authContext = await auth.$context;

    const existing = await authContext.internalAdapter.findUserByEmail(credentials.email);
    if (existing !== null) {
      fail(
        'existing_account',
        'An account already exists for the configured email. Bootstrap does not sign in, verify, link, or overwrite an existing account.',
      );
    }

    const userCount = await authContext.internalAdapter.countTotalUsers();
    if (userCount > 0) {
      fail(
        'already_initialized',
        'Owner bootstrap is only available before any auth user exists. Use the normal invitation flow instead.',
      );
    }

    let createdUserId: string | null = null;
    try {
      const signUp = await auth.api.signUpEmail({
        body: {
          name: OWNER_NAME,
          email: credentials.email,
          password: credentials.password,
        },
      });

      const userId = signUp.user?.id;
      if (typeof userId !== 'string' || userId.length === 0) {
        fail('sign_up_failed', 'Better Auth did not create the owner credential account.');
      }

      // `signUpEmail` returns a synthetic success for an email that appeared
      // between the checks above. Only continue when the stored row is the one
      // this call created; otherwise no verification or cleanup may touch it.
      const persisted = await authContext.internalAdapter.findUserByEmail(credentials.email);
      if (persisted === null || persisted.user.id !== userId) {
        fail(
          'existing_account',
          'An account already exists for the configured email. Bootstrap does not verify or overwrite it.',
        );
      }
      if (persisted.user.emailVerified) {
        fail(
          'existing_account',
          'The configured email is already verified. Bootstrap does not modify an existing account.',
        );
      }

      createdUserId = userId;

      const token = captured.token;
      if (typeof token !== 'string' || token.length === 0) {
        fail('verification_not_issued', 'Better Auth did not issue a verification token.');
      }

      const verification = await auth.api.verifyEmail({ query: { token } });
      if (!verification || verification.status !== true) {
        fail('verification_failed', 'Better Auth did not complete email verification.');
      }

      const verified = await authContext.internalAdapter.findUserByEmail(credentials.email);
      if (
        verified === null ||
        verified.user.id !== userId ||
        verified.user.emailVerified !== true
      ) {
        fail('verification_failed', 'Better Auth did not persist the verification result.');
      }

      return { status: 'created' as const };
    } catch (error) {
      // The action may have run `signUpEmail` even though verification failed.
      // Remove only this invocation's unverified account so the one-time
      // bootstrap can be retried; never touch any other user.
      if (createdUserId !== null) {
        try {
          await authContext.internalAdapter.deleteUser(createdUserId);
        } catch {
          // Best effort. The original safe error below is the useful result.
        }
      }

      if (error instanceof OwnerBootstrapError) {
        throw error;
      }
      throw new OwnerBootstrapError(
        'sign_up_failed',
        'Better Auth did not create the owner credential account.',
      );
    }
  },
});
