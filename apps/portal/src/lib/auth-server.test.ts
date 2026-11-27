import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { upstreamHandler } = vi.hoisted(() => ({ upstreamHandler: vi.fn() }));

vi.mock('@convex-dev/better-auth/react-start', () => ({
  convexBetterAuthReactStart: () => ({
    handler: upstreamHandler,
    getToken: async () => null,
    fetchAuthQuery: async () => null,
    fetchAuthMutation: async () => null,
    fetchAuthAction: async () => null,
  }),
}));

const PORTAL = 'https://portal.example.com';

async function loadProxy(convexUrl: string, convexSiteUrl: string) {
  vi.resetModules();
  vi.stubEnv('VITE_CONVEX_URL', convexUrl);
  vi.stubEnv('VITE_CONVEX_SITE_URL', convexSiteUrl);
  const { forwardAuthRequest } = await import('./auth-server');
  return forwardAuthRequest;
}

beforeEach(() => {
  upstreamHandler.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('forwardAuthRequest guards', () => {
  it('rejects methods outside GET and POST before reading configuration', async () => {
    const forward = await loadProxy('', '');
    const response = await forward(
      new Request(`${PORTAL}/api/auth/sign-in/email`, { method: 'PUT' }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, POST');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(upstreamHandler).not.toHaveBeenCalled();
  });

  it.each([
    `${PORTAL}/api/auth/..%2f..%2fadmin`,
    `${PORTAL}/api/auth/%2e%2e/admin`,
    `${PORTAL}/api/auth//double-slash`,
    `${PORTAL}/api/not-auth`,
  ])('rejects non-auth or traversal path %s', async (url) => {
    const forward = await loadProxy('', '');
    const response = await forward(new Request(url));

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(upstreamHandler).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin POST before it reaches the upstream proxy', async () => {
    const forward = await loadProxy('https://demo.convex.cloud', 'https://demo.convex.site');
    const response = await forward(
      new Request(`${PORTAL}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin: 'https://attacker.example' },
      }),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: 'Cross-origin authentication requests are not accepted.',
    });
    expect(upstreamHandler).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the URL pair is malformed', async () => {
    const forward = await loadProxy('https://demo.convex.cloud', 'https://demo.convex.cloud');
    const response = await forward(new Request(`${PORTAL}/api/auth/get-session`));

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await response.json()).toEqual({ error: 'Authentication is not configured.' });
    expect(upstreamHandler).not.toHaveBeenCalled();
  });

  it('fails closed when only one deployment URL is configured', async () => {
    const forward = await loadProxy('https://demo.convex.cloud', '');
    const response = await forward(new Request(`${PORTAL}/api/auth/get-session`));

    expect(response.status).toBe(503);
    expect(upstreamHandler).not.toHaveBeenCalled();
  });

  it('returns a no-store 502 without leaking upstream error text', async () => {
    const forward = await loadProxy('https://demo.convex.cloud', 'https://demo.convex.site');
    upstreamHandler.mockRejectedValueOnce(new Error('upstream secret detail'));

    const response = await forward(new Request(`${PORTAL}/api/auth/get-session`));

    expect(response.status).toBe(502);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'Authentication is unavailable.' });
  });

  it('forwards a same-origin POST and hardens the upstream response', async () => {
    const forward = await loadProxy('https://demo.convex.cloud', 'https://demo.convex.site');
    upstreamHandler.mockResolvedValueOnce(
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          'Access-Control-Allow-Origin': 'https://attacker.example',
          'Cache-Control': 'public, max-age=3600',
          'Content-Type': 'application/json',
        },
      }),
    );

    const response = await forward(
      new Request(`${PORTAL}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin: PORTAL, 'content-type': 'application/json' },
        body: '{}',
      }),
    );

    expect(upstreamHandler).toHaveBeenCalledTimes(1);
    const forwarded = upstreamHandler.mock.calls[0]?.[0] as Request;
    expect(new URL(forwarded.url).pathname).toBe('/api/auth/sign-in/email');
    expect(forwarded.method).toBe('POST');
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await response.json()).toEqual({ ok: true });
  });
});
