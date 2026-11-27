import { createFileRoute } from '@tanstack/react-router';

import { resetPasswordSearch } from '@/features/auth/auth-links';
import { ResetPasswordPage } from '@/features/auth/reset-password-page';

export const Route = createFileRoute('/_app/reset-password')({
  validateSearch: (search: Record<string, unknown>) =>
    resetPasswordSearch(search.token, search.error),
  head: () => ({
    meta: [{ title: 'Reset password · Highlite Portal' }],
  }),
  component: ResetPasswordRoute,
});

function ResetPasswordRoute() {
  const { token, error } = Route.useSearch();
  return <ResetPasswordPage token={token} errorCode={error} />;
}
