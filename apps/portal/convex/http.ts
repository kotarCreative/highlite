import { httpRouter } from 'convex/server';

import { authComponent, createHttpAuth } from './auth';

const http = httpRouter();

/**
 * Better Auth serves sign-up, sign-in, verification, password reset, session,
 * organization, member, and invitation endpoints under `/api/auth/*`.
 *
 * The TanStack Start route handler proxies the same-origin `/api/auth/*`
 * requests here with `convexBetterAuthReactStart`, so no browser origin needs a
 * direct cross-origin Convex call.
 */
authComponent.registerRoutes(http, createHttpAuth);

export default http;
