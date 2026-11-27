import { createFileRoute } from '@tanstack/react-router';
import { forwardAuthRequest } from '@/lib/auth-server';

/**
 * Same-origin Better Auth facade. The portal serves `/api/auth/*` and proxies
 * the request to the Convex deployment's HTTP site; the browser never talks to
 * Convex auth cross-origin and the session cookie stays first-party.
 */
export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      GET: ({ request }) => forwardAuthRequest(request),
      POST: ({ request }) => forwardAuthRequest(request),
    },
  },
});
