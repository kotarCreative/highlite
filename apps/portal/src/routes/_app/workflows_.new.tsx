import { createFileRoute } from '@tanstack/react-router';

import { NewAutomationPage } from '@/features/workflows/workflow-editor-page';
import { workflowsRouteHeaders } from '@/features/workflows/route-headers';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/workflows_/new')({
  head: () => ({
    meta: [
      { title: 'New automation · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => workflowsRouteHeaders(),
  component: NewAutomationRoute,
});

function NewAutomationRoute() {
  return (
    <WorkspaceApp>
      {({ orgId, isAdmin }) => <NewAutomationPage expectedOrgId={orgId} isAdmin={isAdmin} />}
    </WorkspaceApp>
  );
}
