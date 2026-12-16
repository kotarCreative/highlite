import { createFileRoute } from '@tanstack/react-router';

import { handleRecordingRequest } from '@/features/recordings/server/handler';
import { createRecordingViewerDeps } from '@/features/recordings/server/runtime';

export const Route = createFileRoute('/api/recordings/$id/interactions')({
  server: {
    handlers: {
      GET: ({ request }) => handleRecordingRequest(request, createRecordingViewerDeps()),
      ANY: ({ request }) => handleRecordingRequest(request, createRecordingViewerDeps()),
    },
  },
});
