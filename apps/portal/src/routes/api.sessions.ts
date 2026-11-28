import { createFileRoute } from '@tanstack/react-router';

import { handleSessionRequest } from '@/features/sessions/server/handler';
import { createSessionViewerDeps } from '@/features/sessions/server/runtime';

/** Same-origin, session-authenticated list of the pinned workspace's sessions. */
export const Route = createFileRoute('/api/sessions')({
  server: {
    handlers: {
      GET: ({ request }) => handleSessionRequest(request, createSessionViewerDeps()),
      // TanStack Start only dispatches an explicit method; without this fallback
      // non-GET methods fall through to the SPA shell instead of the gateway's 405.
      ANY: ({ request }) => handleSessionRequest(request, createSessionViewerDeps()),
    },
  },
});
