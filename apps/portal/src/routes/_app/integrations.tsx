import { createFileRoute } from '@tanstack/react-router';

import { IntegrationsPage } from '@/features/integrations/integrations-page';
import { integrationsRouteHeaders } from '@/features/integrations/route-headers';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/integrations')({
  head: () => ({
    meta: [
      { title: 'Integrations · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => integrationsRouteHeaders(),
  component: IntegrationsRoute,
});

function IntegrationsRoute() {
  return (
    <WorkspaceApp>
      {({ orgId, organizationName, isAdmin }) => (
        <IntegrationsPage
          expectedOrgId={orgId}
          workspaceName={organizationName}
          isAdmin={isAdmin}
        />
      )}
    </WorkspaceApp>
  );
}
