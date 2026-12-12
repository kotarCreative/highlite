import { httpRouter } from 'convex/server';

import { authComponent, createHttpAuth } from './auth';
import {
  captureUploadClaim,
  captureUploadOptions,
  captureUploadOutcome,
  captureUploadPost,
  captureUploadSource,
  captureUploadWork,
} from './captureUploadHttp';
import { AUTOMATION_BROKER_PATH } from './automations/automationExecutor';
import { automationBroker } from './sessionAutomationHttp';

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

/**
 * Opt-in first-pilot raw-source intake. The browser-visible POST accepts one
 * temporary raw SDK ZIP after resolving the registered site from its exact
 * Origin and site capability. The processor claim/source/outcome routes are
 * server-only, require the independent processor token, and never participate
 * in browser CORS.
 */
http.route({
  path: '/api/capture-upload',
  method: 'OPTIONS',
  handler: captureUploadOptions,
});
http.route({
  path: '/api/capture-upload',
  method: 'POST',
  handler: captureUploadPost,
});
http.route({
  path: '/api/capture-upload/source',
  method: 'GET',
  handler: captureUploadSource,
});
http.route({ path: '/api/capture-upload/work', method: 'GET', handler: captureUploadWork });
http.route({ path: '/api/capture-upload/claim', method: 'POST', handler: captureUploadClaim });
http.route({ path: '/api/capture-upload/outcome', method: 'POST', handler: captureUploadOutcome });
http.route({ path: AUTOMATION_BROKER_PATH, method: 'POST', handler: automationBroker });

export default http;
