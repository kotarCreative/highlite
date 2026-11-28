import { createFileRoute, redirect } from '@tanstack/react-router';

/**
 * Signed-in default. Sessions is the shared workspace home; the redirect stays
 * inside `_app`, so the auth layout and sign-in flow still handle a signed-out
 * visitor without a loop or an arbitrary return URL.
 */
export const Route = createFileRoute('/_app/')({
  beforeLoad: () => {
    throw redirect({ to: '/sessions', replace: true });
  },
});
