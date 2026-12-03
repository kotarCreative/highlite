import { createFileRoute } from '@tanstack/react-router';

import { WorkflowsPage } from '@/features/workflows/workflows-page';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/workflows')({
  head: () => ({
    meta: [
      { title: 'Automations · Highlite' },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'referrer', content: 'no-referrer' },
    ],
  }),
  headers: () => ({
    'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  }),
  component: WorkflowsRoute,
});

function WorkflowsRoute() {
  return (
    <WorkspaceApp>
      {({ orgId, organizationName, isAdmin }) => (
        <WorkflowsPage expectedOrgId={orgId} workspaceName={organizationName} isAdmin={isAdmin} />
      )}
    </WorkspaceApp>
  );
}
