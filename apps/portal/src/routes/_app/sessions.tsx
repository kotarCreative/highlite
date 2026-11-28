import { createFileRoute } from '@tanstack/react-router';

import { sessionsRouteHeaders } from '@/features/sessions/route-headers';
import { SessionsPage } from '@/features/sessions/sessions-page';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/sessions')({
  head: () => ({
    meta: [
      { title: 'Sessions · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => sessionsRouteHeaders(),
  component: SessionsRoute,
});

function SessionsRoute() {
  return <WorkspaceApp>{({ orgId }) => <SessionsPage orgId={orgId} />}</WorkspaceApp>;
}
