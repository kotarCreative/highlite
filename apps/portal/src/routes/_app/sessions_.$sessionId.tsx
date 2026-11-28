import { createFileRoute } from '@tanstack/react-router';

import { sessionsRouteHeaders } from '@/features/sessions/route-headers';
import { SessionDetailPage } from '@/features/sessions/session-detail-page';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/sessions_/$sessionId')({
  head: () => ({
    meta: [
      { title: 'Session · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => sessionsRouteHeaders(),
  component: SessionDetailRoute,
});

function SessionDetailRoute() {
  const { sessionId } = Route.useParams();

  return (
    <WorkspaceApp>
      {({ orgId }) => <SessionDetailPage orgId={orgId} sessionId={sessionId} />}
    </WorkspaceApp>
  );
}
