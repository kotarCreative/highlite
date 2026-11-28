import { createFileRoute } from '@tanstack/react-router';

import { handleSessionRequest } from '@/features/sessions/server/handler';
import { createSessionViewerDeps } from '@/features/sessions/server/runtime';

/** Authenticated, no-store frame read. Frames are 1-based and capped at 24. */
export const Route = createFileRoute('/api/sessions/$id/frames/$frame')({
  server: {
    handlers: {
      GET: ({ request }) => handleSessionRequest(request, createSessionViewerDeps()),
      // TanStack Start only dispatches an explicit method; without this fallback
      // non-GET methods fall through to the SPA shell instead of the gateway's 405.
      ANY: ({ request }) => handleSessionRequest(request, createSessionViewerDeps()),
    },
  },
});
