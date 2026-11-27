import { convexBetterAuthReactStart } from '@convex-dev/better-auth/react-start';
import type { FunctionReference, OptionalRestArgs } from 'convex/server';

import { admitAuthRequest } from './auth-request';
import { authJsonError, hardenAuthResponse } from './auth-response';
import { validateConvexDeploymentUrls } from './convex-urls';

type AuthServer = ReturnType<typeof convexBetterAuthReactStart>;

const deployment = validateConvexDeploymentUrls(
  import.meta.env.VITE_CONVEX_URL,
  import.meta.env.VITE_CONVEX_SITE_URL,
);
const config = deployment.ok ? deployment.config : null;

let authServer: AuthServer | null = null;
let authServerChecked = false;

/**
 * The official helper throws while constructing when a URL is malformed. Keep
 * construction lazy and inside a catch so public routes (the embed config
 * endpoint and the versioned embed script) still boot before auth is
 * configured, and a bad URL pair fails closed as a 503.
 */
function getAuthServer(): AuthServer | null {
  if (!config) return null;
  if (authServerChecked) return authServer;

  authServerChecked = true;
  try {
    authServer = convexBetterAuthReactStart({
      convexUrl: config.convexUrl,
      convexSiteUrl: config.convexSiteUrl,
    });
  } catch {
    authServer = null;
  }

  return authServer;
}

/**
 * Proxy a same-origin Better Auth request to the Convex deployment.
 *
 * This deliberately never logs request URLs, headers, bodies, or tokens:
 * Better Auth one-time tokens travel in query strings. Wrangler observability
 * also redacts query strings and disables invocation logs.
 *
 * Client-IP / rate-limit headers are deliberately not rewritten here. The
 * Convex `.site` deployment is publicly reachable, so a forwarded address
 * cannot be distinguished from a spoofed one there; Better Auth's limiter is a
 * coarse availability control, not an authorization boundary. Add edge
 * enforcement before treating a forwarded client IP as trustworthy.
 *
 * Missing or malformed configuration is a safe 503 rather than a boot failure.
 * Unsupported methods, paths, and cross-origin writes fail closed.
 */
export async function forwardAuthRequest(request: Request): Promise<Response> {
  const admission = admitAuthRequest(request);
  if (!admission.ok) {
    return authJsonError(admission.status, admission.error, admission.headers);
  }

  const server = getAuthServer();
  if (!server) {
    return authJsonError(503, 'Authentication is not configured.');
  }

  try {
    return hardenAuthResponse(await server.handler(request));
  } catch {
    // Never leak upstream error text or auth headers to the browser.
    return authJsonError(502, 'Authentication is unavailable.');
  }
}

export async function getToken(): Promise<string | null> {
  const server = getAuthServer();
  if (!server) return null;

  return (await server.getToken()) ?? null;
}

export async function fetchAuthQuery<Query extends FunctionReference<'query'>>(
  query: Query,
  ...args: OptionalRestArgs<Query>
) {
  const server = getAuthServer();
  if (!server) throw new Error('Authentication is not configured.');
  return await server.fetchAuthQuery(query, ...args);
}

export async function fetchAuthMutation<Mutation extends FunctionReference<'mutation'>>(
  mutation: Mutation,
  ...args: OptionalRestArgs<Mutation>
) {
  const server = getAuthServer();
  if (!server) throw new Error('Authentication is not configured.');
  return await server.fetchAuthMutation(mutation, ...args);
}

export async function fetchAuthAction<Action extends FunctionReference<'action'>>(
  action: Action,
  ...args: OptionalRestArgs<Action>
) {
  const server = getAuthServer();
  if (!server) throw new Error('Authentication is not configured.');
  return await server.fetchAuthAction(action, ...args);
}

export const handler = forwardAuthRequest;
