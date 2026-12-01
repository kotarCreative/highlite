import { ConvexBetterAuthProvider } from '@convex-dev/better-auth/react';
import { createFileRoute, Outlet } from '@tanstack/react-router';

import { RouteErrorScreen } from '@/features/portal/route-boundaries';
import { SetupNotice } from '@/features/portal/setup-notice';
import { WorkspaceSetupProvider } from '@/features/workspaces/workspace-setup';
import { authClient, betterAuthConfigured } from '@/lib/auth-client';

export const Route = createFileRoute('/_app')({
  component: AppLayout,
  errorComponent: RouteErrorScreen,
});

/**
 * Portal-wide provider boundary.
 *
 * `ConvexBetterAuthProvider` supplies Convex with a short-lived Better Auth
 * token. The provider is intentionally not remounted per organization: the
 * tenant data subtree is keyed by the live active organization, and every
 * tenant call sends that organization as an equality assertion. A stale signed
 * token therefore yields a switching state instead of rendering another
 * workspace's cached data.
 */
function AppLayout() {
  const { convex } = Route.useRouteContext();
  const convexUrl = import.meta.env.VITE_CONVEX_URL;
  const convexSiteUrl = import.meta.env.VITE_CONVEX_SITE_URL;
  const missing: string[] = [];

  if (!convexUrl || !convex) {
    missing.push('VITE_CONVEX_URL');
  }
  if (!convexSiteUrl) {
    missing.push('VITE_CONVEX_SITE_URL');
  }

  if (missing.length > 0 || !convex || !betterAuthConfigured) {
    return <SetupNotice missing={missing} />;
  }

  return (
    <ConvexBetterAuthProvider client={convex} authClient={authClient}>
      <WorkspaceSetupProvider>
        <Outlet />
      </WorkspaceSetupProvider>
    </ConvexBetterAuthProvider>
  );
}
