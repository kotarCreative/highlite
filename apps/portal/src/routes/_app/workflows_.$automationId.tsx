import { createFileRoute } from '@tanstack/react-router';

import { AutomationDetailPage } from '@/features/workflows/workflow-detail-page';
import { workflowsRouteHeaders } from '@/features/workflows/route-headers';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/workflows_/$automationId')({
  head: () => ({
    meta: [
      { title: 'Automation · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => workflowsRouteHeaders(),
  component: AutomationDetailRoute,
});

function AutomationDetailRoute() {
  const { automationId } = Route.useParams();

  return (
    <WorkspaceApp>
      {({ orgId, organizationName, isAdmin }) => (
        <AutomationDetailPage
          expectedOrgId={orgId}
          automationId={automationId}
          workspaceName={organizationName}
          isAdmin={isAdmin}
        />
      )}
    </WorkspaceApp>
  );
}
