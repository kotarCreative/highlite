import { createFileRoute } from '@tanstack/react-router';

import { RecordingDetailPage } from '@/features/recordings/recording-detail-page';
import { sessionsRouteHeaders } from '@/features/sessions/route-headers';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/sessions_/recordings/$sessionId')({
  head: () => ({
    meta: [
      { title: 'Recording · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => sessionsRouteHeaders(),
  component: RecordingDetailRoute,
});

function RecordingDetailRoute() {
  const { sessionId } = Route.useParams();

  return (
    <WorkspaceApp>
      {({ orgId }) => <RecordingDetailPage orgId={orgId} sessionId={sessionId} />}
    </WorkspaceApp>
  );
}
