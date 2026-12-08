import { createFileRoute } from '@tanstack/react-router';

import { EditAutomationPage } from '@/features/workflows/workflow-editor-page';
import { workflowsRouteHeaders } from '@/features/workflows/route-headers';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/workflows_/$automationId_/edit')({
  head: () => ({
    meta: [
      { title: 'Edit automation · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => workflowsRouteHeaders(),
  component: EditAutomationRoute,
});

function EditAutomationRoute() {
  const { automationId } = Route.useParams();

  return (
    <WorkspaceApp>
      {({ orgId, isAdmin }) => (
        <EditAutomationPage expectedOrgId={orgId} automationId={automationId} isAdmin={isAdmin} />
      )}
    </WorkspaceApp>
  );
}
