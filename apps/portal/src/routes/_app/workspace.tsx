import { createFileRoute } from '@tanstack/react-router';

import { TeamPage } from '@/features/workspaces/team-page';
import { WorkspaceApp } from '@/features/workspaces/workspace-app';

export const Route = createFileRoute('/_app/workspace')({
  head: () => ({
    meta: [{ title: 'Team · Highlite Portal' }],
  }),
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  return <WorkspaceApp>{({ orgId }) => <TeamPage orgId={orgId} />}</WorkspaceApp>;
}
