import { createFileRoute } from '@tanstack/react-router';

import { AdminPage } from '@/features/admin/admin-page';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/admin')({
  head: () => ({
    meta: [{ title: 'Admin · Highlite' }],
  }),
  component: AdminRoute,
});

function AdminRoute() {
  return (
    <WorkspaceApp>
      {({ orgId, organizationName, isAdmin }) => (
        <AdminPage expectedOrgId={orgId} workspaceName={organizationName} isAdmin={isAdmin} />
      )}
    </WorkspaceApp>
  );
}
