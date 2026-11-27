import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start';

/**
 * Answer the embed endpoint's CORS preflight before it reaches the route. The
 * origin is reflected exactly; the GET handler still performs the exact-origin
 * configuration lookup.
 */
function publicPreflightResponse(request: Request, pathname: string): Response | null {
  if (request.method !== 'OPTIONS' || pathname !== '/api/embed-config') return null;

  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '600',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  });

  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const url = new URL(origin);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        headers.set('Access-Control-Allow-Origin', url.origin);
      }
    } catch {
      // Let the browser reject an invalid Origin; never widen to `*`.
    }
  }

  return new Response(null, { status: 204, headers });
}

/**
 * Public embed traffic must never read auth cookies. Auth sessions are handled
 * by the same-origin `/api/auth/*` route, and tenant authorization is enforced
 * by Convex, so there is no portal-wide auth middleware here.
 */
const embedPreflightMiddleware = createMiddleware().server((ctx) => {
  const preflight = publicPreflightResponse(ctx.request, ctx.pathname);
  if (preflight) return preflight;
  return ctx.next();
});

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === 'serverFn',
});

export const startInstance = createStart(() => {
  return {
    requestMiddleware: [csrfMiddleware, embedPreflightMiddleware],
  };
});
