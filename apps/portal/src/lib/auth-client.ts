import { convexClient } from '@convex-dev/better-auth/client/plugins';
import { organizationClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

import { validateConvexDeploymentUrls } from './convex-urls';

/**
 * Better Auth talks to the portal's own origin. The `/api/auth/$` server route
 * proxies to the Convex deployment, so no cross-origin base URL is configured
 * and the session cookie stays first-party.
 */
export const authClient = createAuthClient({
  plugins: [convexClient(), organizationClient()],
});

/**
 * Both URLs are public Convex deployment metadata, not secrets:
 *
 * - `VITE_CONVEX_URL` is the Convex API endpoint used by `ConvexReactClient`.
 * - `VITE_CONVEX_SITE_URL` is the Convex HTTP site used by the auth proxy and
 *   SSR token lookup.
 *
 * Validation is centralized so a malformed pair (for example, a `.convex.cloud`
 * host copied into `VITE_CONVEX_SITE_URL`) renders setup instead of marking
 * auth as configured and letting the server helper throw.
 */
export const betterAuthConfigured = validateConvexDeploymentUrls(
  import.meta.env.VITE_CONVEX_URL,
  import.meta.env.VITE_CONVEX_SITE_URL,
).ok;
