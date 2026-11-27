import { HeadContent, Outlet, Scripts, createRootRouteWithContext } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { RouterContext } from '../router';
import { RouteErrorScreen, RouteNotFoundScreen } from '@/features/portal/route-boundaries';
import appCss from '../styles.css?url';

/**
 * Scaffold document shell. The `_app` route owns the Better Auth + Convex
 * provider boundary and the authenticated route UI.
 */
export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Highlite Portal' },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  errorComponent: RouteErrorScreen,
  notFoundComponent: RouteNotFoundScreen,
  component: RootComponent,
});

function RootComponent() {
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
