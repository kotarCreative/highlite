import { describe, expect, it } from 'vitest';

import { Route as bundleRoute } from '@/routes/api.sessions.$id.bundle[.]zip';
import { Route as frameRoute } from '@/routes/api.sessions.$id.frames.$frame';
import { Route as detailRoute } from '@/routes/api.sessions.$id';
import { Route as listRoute } from '@/routes/api.sessions';

type RouteHandler = (ctx: { request: Request }) => Response | Promise<Response>;

const gatewayRoutes = [
  ['/api/sessions', listRoute],
  ['/api/sessions/session-1', detailRoute],
  ['/api/sessions/session-1/frames/1', frameRoute],
  ['/api/sessions/session-1/bundle.zip', bundleRoute],
] as const;

function handlersFor(route: (typeof gatewayRoutes)[number][1]): Record<string, RouteHandler> {
  const handlers = route.options.server?.handlers;
  if (typeof handlers === 'function' || handlers === undefined) {
    throw new Error('expected static gateway handlers');
  }
  return handlers as Record<string, RouteHandler>;
}

describe('Sessions gateway route methods', () => {
  it.each(gatewayRoutes)('keeps GET on %s', (_path, route) => {
    expect(handlersFor(route).GET).toBeTypeOf('function');
  });

  it.each(gatewayRoutes)('routes non-GET %s to the gateway 405', async (path, route) => {
    const handler = handlersFor(route).ANY;
    expect(handler).toBeTypeOf('function');

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const response = await handler({
        request: new Request(`http://localhost${path}?workspace=org_test`, { method }),
      });

      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET');
      expect(response.headers.get('cache-control')).toContain('no-store');
    }
  });
});
