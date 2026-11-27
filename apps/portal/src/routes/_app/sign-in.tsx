import { createFileRoute } from '@tanstack/react-router';

import { SignInPage } from '@/features/auth/sign-in-page';
import { invitationSearch } from '@/features/auth/auth-links';

export const Route = createFileRoute('/_app/sign-in')({
  validateSearch: (search: Record<string, unknown>) => invitationSearch(search.invitationId),
  head: () => ({
    meta: [{ title: 'Sign in · Highlite Portal' }],
  }),
  component: SignInRoute,
});

function SignInRoute() {
  const { invitationId } = Route.useSearch();
  return <SignInPage invitationId={invitationId} />;
}
