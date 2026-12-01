import { createClient } from '@convex-dev/better-auth';
import { convex } from '@convex-dev/better-auth/plugins';
import type { CreateAuth, GenericCtx } from '@convex-dev/better-auth';
import { betterAuth } from 'better-auth/minimal';
import { organization } from 'better-auth/plugins/organization';

import { components } from './_generated/api';
import type { DataModel } from './_generated/dataModel';
import authConfig from './auth.config';
import {
  buildInvitationEmail,
  buildPasswordResetEmail,
  buildVerificationEmail,
  getConfiguredSiteUrl,
} from './lib/authUrls';
import { sendAuthEmail } from './lib/mail';

/**
 * Local Better Auth client. Better Auth reads and writes the app-local
 * `convex/betterAuth` component tables in the same Convex transaction.
 */
export const authComponent = createClient<DataModel>(components.betterAuth);

const MIN_BETTER_AUTH_SECRET_LENGTH = 32;

/**
 * Better Auth's built-in fallback when no secret is supplied. Treating this
 * value as configured would silently give every misconfigured deployment the
 * same signing key, so reject it explicitly rather than relying on Better Auth
 * to notice only in production.
 */
const BETTER_AUTH_FALLBACK_SECRET = 'better-auth-secret-12345678901234567890';

function configuredSiteOrigin(): string | undefined {
  try {
    return getConfiguredSiteUrl();
  } catch {
    // Missing or malformed SITE_URL leaves auth bootable so the schema
    // generator can still import this module; the HTTP entry point and every
    // emailed link fail closed instead.
    return undefined;
  }
}

/**
 * Shape check only: nonblank, long enough for Better Auth's minimum, and not
 * the library's known fallback. This is not an entropy test and never logs or
 * inspects the value.
 */
function hasConfiguredAuthSecret(): boolean {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (typeof secret !== 'string') return false;
  const trimmed = secret.trim();
  return trimmed.length >= MIN_BETTER_AUTH_SECRET_LENGTH && trimmed !== BETTER_AUTH_FALLBACK_SECRET;
}

/**
 * Shared readiness check for the runtime auth entry point and the operator-only
 * owner bootstrap. Both need a canonical `SITE_URL` and an explicit, non-fallback
 * secret; schema generation still imports this module without either. This
 * reports a boolean only and never inspects or logs the values.
 */
export function hasAuthRuntimeConfig(): boolean {
  return configuredSiteOrigin() !== undefined && hasConfiguredAuthSecret();
}

/**
 * Options shared by the runtime auth instance and the component adapter.
 *
 * `SITE_URL` is the canonical portal origin. It is also the allowlist for
 * verification and password-reset callback URLs, and the base for invitation
 * links. `BETTER_AUTH_SECRET` signs tokens and hashes passwords. Both belong on
 * the Convex deployment, alongside the built-in `CONVEX_SITE_URL` used by
 * `auth.config.ts`.
 *
 * Generate the secret with a real operator tool, for example
 * `pnpm --filter @highlite/portal exec auth secret` or
 * `openssl rand -base64 32`; never commit it or reuse the library fallback.
 *
 * This function deliberately stays bootable with no configuration so schema
 * generation can import it; `createHttpAuth` enforces the runtime requirements.
 */
export const createAuthOptions = (ctx: GenericCtx<DataModel>) => {
  const siteOrigin = configuredSiteOrigin();
  return {
    database: authComponent.adapter(ctx),
    secret: process.env.BETTER_AUTH_SECRET,
    ...(siteOrigin ? { baseURL: siteOrigin, trustedOrigins: [siteOrigin] } : {}),
    // Better Auth only enables rate limiting by default in production and
    // otherwise keeps counters in per-instance memory. Enable it explicitly
    // and back it with Convex's shared database instead.
    //
    // The library defaults are 100 requests per 10s per client and a 3-per-10s
    // burst on credential endpoints. We keep a 100-per-60s general ceiling but
    // allow 20 credential attempts per minute, so a normal local onboarding
    // smoke (sign-up, verify, sign-in, retry) is not globally blocked.
    //
    // The limiter key uses Better Auth's client-IP resolution as a coarse,
    // persistent fallback. Verify the deployed proxy/client-IP scoping and the
    // resulting per-client limits before public launch; this limiter is not an
    // authorization boundary. Tenant identity never trusts request headers.
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        // Better Auth normalizes these to `/sign-in/email` and
        // `/sign-up/email`; use exact paths rather than relying on wildcard
        // matching for the credential endpoints.
        '/sign-in/email': { window: 60, max: 20 },
        '/sign-up/email': { window: 60, max: 20 },
      },
    },
    emailAndPassword: {
      enabled: true,
      // Invitations must never be redeemable by whoever controls an inbox that
      // has not proven ownership of the invited address.
      requireEmailVerification: true,
      sendResetPassword: async ({ user, url }) => {
        await sendAuthEmail(
          buildPasswordResetEmail({
            siteUrl: getConfiguredSiteUrl(),
            email: user.email,
            callbackUrl: url,
          }),
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: async ({ user, url }) => {
        await sendAuthEmail(
          buildVerificationEmail({
            siteUrl: getConfiguredSiteUrl(),
            email: user.email,
            callbackUrl: url,
          }),
        );
      },
    },
    plugins: [
      // Better Auth owns organization roles and invitations. Its installed
      // defaults let owners and admins invite admins and update member/admin
      // roles, while `creatorRole` keeps owner grants and owner modifications
      // owner-only. Do not add a narrower local grant hook here.
      organization({
        // Only a verified session email may accept or reject an invitation by
        // its ID, which prevents an invite email from being taken over by a
        // different account that registers the same address first.
        requireEmailVerificationOnInvitation: true,
        sendInvitationEmail: async ({ id, email, organization: invitedOrganization }) => {
          await sendAuthEmail(
            buildInvitationEmail({
              siteUrl: getConfiguredSiteUrl(),
              invitationId: id,
              email,
              organizationName: invitedOrganization.name,
            }),
          );
        },
      }),
      // Required for Convex to verify the signed JWT produced by Better Auth.
      convex({ authConfig }),
    ],
  } satisfies Parameters<typeof betterAuth>[0];
};

export const createAuth = (ctx: GenericCtx<DataModel>) => betterAuth(createAuthOptions(ctx));

function failClosedAuthResponse(): Response {
  return new Response(JSON.stringify({ error: 'Authentication is not configured.' }), {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * HTTP entry point for the auth component.
 *
 * The direct Convex `.site` endpoint is reachable without the portal's Worker
 * proxy, so routes must not fall back to a request-derived origin when
 * `SITE_URL` is missing or invalid. They also require an explicitly configured
 * Better Auth secret instead of relying on the library's environment detection
 * and fallback. Fail closed before Better Auth handles the request rather than
 * trusting the incoming Host/X-Forwarded-* headers.
 *
 * Configuration is checked here, not in `createAuthOptions`, so schema
 * generation still imports this module with no deployment environment set.
 */
export const createHttpAuth: CreateAuth<DataModel> = (ctx) => {
  if (!hasAuthRuntimeConfig()) {
    return {
      options: { basePath: '/api/auth' },
      $context: Promise.resolve({ options: {}, trustedOrigins: [] }),
      handler: async () => failClosedAuthResponse(),
    };
  }
  return createAuth(ctx);
};
