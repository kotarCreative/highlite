import { authClient } from '@/lib/auth-client';

/**
 * Sign out and perform a full document navigation.
 *
 * A reload is deliberate: Convex's Better Auth provider reconnects its token
 * fetcher and the organization-keyed data subtree is rebuilt from scratch.
 */
export async function signOutAndRedirect(target = '/'): Promise<void> {
  const result = await authClient.signOut();
  if (result.error) {
    throw result.error;
  }
  window.location.assign(target);
}
