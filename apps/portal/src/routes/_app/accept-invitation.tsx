import { createFileRoute } from '@tanstack/react-router';

import { AcceptInvitationPage } from '@/features/auth/accept-invitation-page';
import { invitationSearch } from '@/features/auth/auth-links';

export const Route = createFileRoute('/_app/accept-invitation')({
  validateSearch: (search: Record<string, unknown>) => invitationSearch(search.invitationId),
  head: () => ({
    meta: [{ title: 'Accept invitation · Highlite Portal' }],
  }),
  component: AcceptInvitationRoute,
});

function AcceptInvitationRoute() {
  const { invitationId } = Route.useSearch();
  return <AcceptInvitationPage invitationId={invitationId} />;
}
