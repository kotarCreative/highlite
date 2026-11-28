import { api } from '@/features/backend/api';
import { fetchAuthQuery } from '@/lib/auth-server';

import type { SessionViewerDeps } from './handler';

/**
 * Worker-side wiring for the Sessions gateway.
 *
 * These are non-VITE runtime settings. They belong on the Worker (secrets for
 * the token) and never reach the browser bundle. `fetchAuthQuery` is the
 * official same-origin Better Auth bridge; it revalidates the live session and
 * current membership for the pinned organization on every request.
 */
export function createSessionViewerDeps(): SessionViewerDeps {
  return {
    env: {
      HIGHLITE_RELAY_V2_ENDPOINT: process.env.HIGHLITE_RELAY_V2_ENDPOINT,
      HIGHLITE_RELAY_READ_TOKEN: process.env.HIGHLITE_RELAY_READ_TOKEN,
      HIGHLITE_RELAY_VIEWER_ORG_ID: process.env.HIGHLITE_RELAY_VIEWER_ORG_ID,
    },
    // Exactly one server-side read credential, with no access to the request's
    // cookie, Origin, or other client headers.
    relayFetch: (input, init) => globalThis.fetch(input, init),
    checkAccess: (expectedOrgId) =>
      fetchAuthQuery(api.workspaces.sessionViewerAccess, { expectedOrgId }),
  };
}
