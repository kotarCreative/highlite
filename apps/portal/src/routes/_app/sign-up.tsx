import { createFileRoute } from '@tanstack/react-router';

import { SignUpPage } from '@/features/auth/sign-up-page';
import { invitationSearch } from '@/features/auth/auth-links';

export const Route = createFileRoute('/_app/sign-up')({
  validateSearch: (search: Record<string, unknown>) => invitationSearch(search.invitationId),
  head: () => ({
    meta: [{ title: 'Create account · Highlite Portal' }],
  }),
  component: SignUpRoute,
});

function SignUpRoute() {
  const { invitationId } = Route.useSearch();
  return <SignUpPage invitationId={invitationId} />;
}
