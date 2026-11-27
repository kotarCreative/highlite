import { getAuthConfigProvider } from '@convex-dev/better-auth/auth-config';
import type { AuthConfig } from 'convex/server';

/**
 * Better Auth signs Convex JWTs with the deployment's `CONVEX_SITE_URL` as the
 * issuer. The provider publishes the component's JWKS endpoint, so Convex can
 * verify sessions without any app-managed key material.
 *
 * `JWKS` is optional and only needed when a deployment pins a static key set.
 */
export default {
  providers: [getAuthConfigProvider()],
} satisfies AuthConfig;
