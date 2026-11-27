import { createFileRoute } from '@tanstack/react-router';

import { EmbedsPage } from '@/features/embeds/embeds-page';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/')({
  head: () => ({
    meta: [{ title: 'Embeds · Highlite Portal' }],
  }),
  component: HomePage,
});

function HomePage() {
  return (
    <WorkspaceApp>
      {({ orgId, organizationName, roleLabel, isAdmin }) => (
        <EmbedsPage
          expectedOrgId={orgId}
          workspaceName={organizationName}
          roleLabel={roleLabel}
          isAdmin={isAdmin}
        />
      )}
    </WorkspaceApp>
  );
}
