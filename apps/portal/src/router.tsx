import { createRouter } from '@tanstack/react-router';
import { ConvexReactClient } from 'convex/react';
import { routeTree } from './routeTree.gen';

export interface RouterContext {
  /** Null when the deployment URL is not configured yet. */
  convex: ConvexReactClient | null;
  /** @deprecated Use `convex`. Kept for the existing route layout during migration. */
  convexClient: ConvexReactClient | null;
}

function createConvexClient(): ConvexReactClient | null {
  const convexUrl = import.meta.env.VITE_CONVEX_URL?.trim();
  if (!convexUrl) return null;

  try {
    return new ConvexReactClient(convexUrl, {
      unsavedChangesWarning: false,
    });
  } catch {
    // Missing or malformed deployment configuration should render the setup
    // notice instead of taking down every route, including public ones.
    return null;
  }
}

export function getRouter() {
  const convex = createConvexClient();

  return createRouter({
    routeTree,
    // `convexClient` is a temporary compatibility alias for the route layout.
    context: { convex, convexClient: convex },
    defaultPreload: 'intent',
    scrollRestoration: true,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
