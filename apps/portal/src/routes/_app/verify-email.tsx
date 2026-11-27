import { createFileRoute } from '@tanstack/react-router';

import { verifyEmailSearch } from '@/features/auth/auth-links';
import { VerifyEmailPage } from '@/features/auth/verify-email-page';

export const Route = createFileRoute('/_app/verify-email')({
  validateSearch: (search: Record<string, unknown>) =>
    verifyEmailSearch(search.invitationId, search.error),
  head: () => ({
    meta: [{ title: 'Verify email · Highlite Portal' }],
  }),
  component: VerifyEmailRoute,
});

function VerifyEmailRoute() {
  const { invitationId, error } = Route.useSearch();
  return <VerifyEmailPage invitationId={invitationId} errorCode={error} />;
}
