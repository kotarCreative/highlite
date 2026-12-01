import { createFileRoute } from '@tanstack/react-router';

import { handleRecordingRequest } from '@/features/recordings/server/handler';
import { createRecordingViewerDeps } from '@/features/recordings/server/runtime';

/** Authenticated, no-store selected-frame read for one processed recording. */
export const Route = createFileRoute('/api/recordings/$id/frames/$index')({
  server: {
    handlers: {
      GET: ({ request }) => handleRecordingRequest(request, createRecordingViewerDeps()),
      // TanStack Start only dispatches an explicit method; without this fallback
      // non-GET methods fall through to the SPA shell instead of the reader's 405.
      ANY: ({ request }) => handleRecordingRequest(request, createRecordingViewerDeps()),
    },
  },
});
