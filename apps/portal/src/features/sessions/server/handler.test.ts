import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import { handleSessionRequest, type SessionViewerDeps } from './handler';
import type { RelayFetch } from './relay';

const PORTAL = 'https://portal.example.com';
const ENDPOINT = 'https://relay.example.com/v2/sessions';
const TOKEN = 'read-secret-token';
const ORG = 'org_alpha';

const ENV = {
  HIGHLITE_RELAY_V2_ENDPOINT: ENDPOINT,
  HIGHLITE_RELAY_READ_TOKEN: TOKEN,
  HIGHLITE_RELAY_VIEWER_ORG_ID: ORG,
};

const ROW = {
  sessionId: 'reviewed-abc',
  receivedAtMs: 1_700_000_000_000,
  durationMs: 12_000,
  bytes: 2_048,
  pageTitle: 'Checkout review',
  pageUrl: 'https://shop.example.com/cart?token=secret#step',
  summary: 'Reviewed the cart.',
  frameCount: 3,
  source: 'browser-reviewed',
  status: 'ready',
  statusUrl: '/v2/sessions/reviewed-abc',
  bundleUrl: '/v2/sessions/reviewed-abc/bundle.zip',
};

interface FetchCall {
  url: string;
  init: RequestInit;
}

interface Harness {
  deps: SessionViewerDeps;
  calls: FetchCall[];
  authOrgs: string[];
}

function harness(
  relay: (url: string, init: RequestInit) => Response | Promise<Response>,
  options: {
    env?: Record<string, string | undefined>;
    access?: (orgId: string) => Promise<unknown>;
    relayTimeoutMs?: number;
  } = {},
): Harness {
  const calls: FetchCall[] = [];
  const authOrgs: string[] = [];
  const deps: SessionViewerDeps = {
    env: options.env ?? { ...ENV },
    relayFetch: (async (url, init = {}) => {
      calls.push({ url, init });
      return await relay(url, init);
    }) as RelayFetch,
    checkAccess: async (orgId) => {
      authOrgs.push(orgId);
      return options.access ? await options.access(orgId) : true;
    },
    ...(options.relayTimeoutMs === undefined ? {} : { relayTimeoutMs: options.relayTimeoutMs }),
  };
  return { deps, calls, authOrgs };
}

function request(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (!headers.has('origin')) headers.set('origin', PORTAL);
  if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
  return new Request(`${PORTAL}${path}`, { ...init, headers });
}

function json(value: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function noRelay(): Harness {
  return harness(() => {
    throw new Error('relay must not be reached');
  });
}

async function errorBody(response: Response): Promise<unknown> {
  return await response.json();
}

describe('denied requests never reach auth or the relay', () => {
  it('rejects non-GET methods with a fixed Allow header', async () => {
    const run = noRelay();
    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha', { method: 'POST' }),
      run.deps,
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect(await errorBody(response)).toEqual({ error: 'method_not_allowed' });
    expect(run.authOrgs).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it.each([
    '/api/sessions?workspace=org_alpha&extra=1',
    '/api/sessions?workspace=org_alpha&workspace=org_beta',
    '/api/sessions',
    '/api/sessions/x/extra?workspace=org_alpha',
    '/api/sessions/x/frames/0?workspace=org_alpha',
    '/api/sessions/bad..id?workspace=org_alpha',
  ])('rejects an invalid path or query: %s', async (path) => {
    const run = noRelay();
    const response = await handleSessionRequest(request(path), run.deps);

    expect([400, 404]).toContain(response.status);
    expect(run.authOrgs).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it('rejects a workspace that does not equal the Worker pin before auth', async () => {
    const run = noRelay();
    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_beta'),
      run.deps,
    );

    expect(response.status).toBe(403);
    expect(await errorBody(response)).toEqual({ error: 'forbidden' });
    expect(run.authOrgs).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it('rejects a cross-origin request before auth', async () => {
    const run = noRelay();
    const response = await handleSessionRequest(
      new Request(`${PORTAL}/api/sessions?workspace=org_alpha`, {
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      }),
      run.deps,
    );

    expect(response.status).toBe(403);
    expect(run.authOrgs).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it('fails closed without auth or relay I/O when configuration is incomplete', async () => {
    const run = noRelay();
    const response = await handleSessionRequest(request('/api/sessions?workspace=org_alpha'), {
      ...run.deps,
      env: { ...ENV, HIGHLITE_RELAY_READ_TOKEN: undefined },
    });

    expect(response.status).toBe(503);
    expect(await errorBody(response)).toEqual({ error: 'unavailable' });
    expect(run.authOrgs).toEqual([]);
    expect(run.calls).toEqual([]);
  });
});

describe('a Worker with no relay configuration at all', () => {
  function unconfigured(access?: (orgId: string) => Promise<unknown>): Harness {
    return harness(
      () => {
        throw new Error('relay must not be reached');
      },
      { env: {}, ...(access ? { access } : {}) },
    );
  }

  it('reports the deployment state only after the live membership check', async () => {
    const run = unconfigured();
    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha'),
      run.deps,
    );

    expect(response.status).toBe(503);
    expect(await errorBody(response)).toEqual({ error: 'not_configured' });
    expect(run.authOrgs).toEqual(['org_alpha']);
    expect(run.calls).toEqual([]);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it.each([
    ['unauthenticated', 401, 'unauthenticated'],
    ['forbidden', 403, 'forbidden'],
    ['no_organization', 403, 'forbidden'],
    ['workspace_changed', 403, 'forbidden'],
  ])('does not reveal it to a caller mapped to %s', async (code, status, error) => {
    const run = unconfigured(async () => {
      throw new ConvexError({ code, message: 'internal detail' });
    });
    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha'),
      run.deps,
    );

    expect(response.status).toBe(status);
    expect(await errorBody(response)).toEqual({ error });
    expect(run.calls).toEqual([]);
  });

  it('does not reveal it when membership fails closed or the bridge is down', async () => {
    const denied = unconfigured(async () => false);
    const first = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha'),
      denied.deps,
    );
    expect(first.status).toBe(403);
    expect(await errorBody(first)).toEqual({ error: 'forbidden' });

    const down = unconfigured(async () => {
      throw new Error('auth bridge unavailable');
    });
    const second = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha'),
      down.deps,
    );
    expect(second.status).toBe(503);
    expect(await errorBody(second)).toEqual({ error: 'unavailable' });
    expect(down.calls).toEqual([]);
  });

  it('does not reveal it before admission', async () => {
    const run = unconfigured();
    const response = await handleSessionRequest(
      new Request(`${PORTAL}/api/sessions?workspace=org_alpha`, {
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      }),
      run.deps,
    );

    expect(response.status).toBe(403);
    expect(await errorBody(response)).toEqual({ error: 'forbidden' });
    expect(run.authOrgs).toEqual([]);
  });

  it.each([
    { HIGHLITE_RELAY_V2_ENDPOINT: ENDPOINT },
    { HIGHLITE_RELAY_READ_TOKEN: TOKEN },
    { HIGHLITE_RELAY_VIEWER_ORG_ID: ORG },
    { HIGHLITE_RELAY_V2_ENDPOINT: 'https://relay.example.com/v1/sessions' },
  ])('keeps a partial or malformed configuration a generic failure: %o', async (env) => {
    const run = harness(
      () => {
        throw new Error('relay must not be reached');
      },
      { env },
    );
    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha'),
      run.deps,
    );

    expect(response.status).toBe(503);
    expect(await errorBody(response)).toEqual({ error: 'unavailable' });
    expect(run.authOrgs).toEqual([]);
    expect(run.calls).toEqual([]);
  });
});

describe('Better Auth session and membership recheck', () => {
  it.each([
    ['unauthenticated', 401, 'unauthenticated'],
    ['forbidden', 403, 'forbidden'],
    ['no_organization', 403, 'forbidden'],
    ['workspace_changed', 403, 'forbidden'],
  ])('maps Convex code %s to %s', async (code, status, error) => {
    const run = harness(
      () => {
        throw new Error('relay must not be reached');
      },
      {
        access: async () => {
          throw new ConvexError({ code, message: 'internal detail that must not leak' });
        },
      },
    );

    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha'),
      run.deps,
    );

    expect(response.status).toBe(status);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error });
    expect(text).not.toContain('internal detail');
    expect(run.authOrgs).toEqual([ORG]);
    expect(run.calls).toEqual([]);
  });

  it('fails closed when the access query does not return exactly true', async () => {
    const run = noRelay();
    const response = await handleSessionRequest(request('/api/sessions?workspace=org_alpha'), {
      ...run.deps,
      checkAccess: async () => null,
    });

    expect(response.status).toBe(403);
    expect(run.calls).toEqual([]);
  });

  it('maps an unknown auth failure or disconnected bridge to 503', async () => {
    const run = noRelay();
    const response = await handleSessionRequest(request('/api/sessions?workspace=org_alpha'), {
      ...run.deps,
      checkAccess: async () => {
        throw new Error('auth bridge unavailable');
      },
    });

    expect(response.status).toBe(503);
    expect(await errorBody(response)).toEqual({ error: 'unavailable' });
    expect(run.calls).toEqual([]);
  });
});

describe('list reads', () => {
  it('returns the bounded public DTO, filtered and de-duplicated from relay-only fields', async () => {
    const run = harness(() =>
      json(
        {
          sessions: [
            { ...ROW, sessionId: 'older', receivedAtMs: 1 },
            {
              ...ROW,
              sessionId: 'newer',
              receivedAtMs: 3,
              pageTitle: '  Checkout\n\t review  ',
              comments: 'must never appear in a list',
              frameNarration: [{ frame: 1, said: 'must stay on detail' }],
            },
            { ...ROW, sessionId: 'bad/id' },
          ],
        },
        {
          'access-control-allow-origin': '*',
          'set-cookie': 'relay=secret',
          'x-relay-secret': 'leak',
        },
      ),
    );

    const response = await handleSessionRequest(
      request('/api/sessions?workspace=org_alpha', {
        headers: {
          cookie: 'better-auth.session_token=portal-secret',
          authorization: 'Bearer client-supplied-token',
          'x-forwarded-for': '203.0.113.9',
        },
      }),
      run.deps,
    );
    const body = (await response.json()) as {
      sessions: Array<Record<string, unknown>>;
      truncated?: boolean;
    };

    expect(response.status).toBe(200);
    expect(body.sessions.map((row) => row.sessionId)).toEqual(['newer', 'older']);
    expect(body.sessions[0]).toEqual({
      sessionId: 'newer',
      receivedAtMs: 3,
      durationMs: ROW.durationMs,
      bytes: ROW.bytes,
      pageTitle: 'Checkout review',
      pageUrl: 'https://shop.example.com/cart',
      summary: ROW.summary,
      frameCount: ROW.frameCount,
    });
    expect(body).not.toHaveProperty('truncated');
    expect(JSON.stringify(body)).not.toContain('statusUrl');
    expect(JSON.stringify(body)).not.toContain('browser-reviewed');
    expect(JSON.stringify(body)).not.toContain('must never appear in a list');
    expect(JSON.stringify(body)).not.toContain('must stay on detail');
    expect(body.sessions[0]).not.toHaveProperty('frameNarration');

    expect(run.authOrgs).toEqual([ORG]);
    expect(run.calls).toHaveLength(1);
    const call = run.calls[0]!;
    const headers = new Headers(call.init.headers);
    expect(call.url).toBe(ENDPOINT);
    expect(call.init.method).toBe('GET');
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.has('cookie')).toBe(false);
    expect(headers.has('origin')).toBe(false);
    expect(headers.has('x-forwarded-for')).toBe(false);
    expect(call.init.cache).toBe('no-store');
    expect(call.init.credentials).toBe('omit');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.referrerPolicy).toBe('no-referrer');

    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(response.headers.has('x-relay-secret')).toBe(false);
  });

  it('caps rows and flags truncation', async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      ...ROW,
      sessionId: `s${index}`,
      receivedAtMs: index,
    }));
    const run = harness(() => json({ sessions: rows }));
    const response = await handleSessionRequest(request('/api/sessions?workspace=org_alpha'), {
      ...run.deps,
    });
    const body = (await response.json()) as {
      sessions: Array<Record<string, unknown>>;
      truncated?: boolean;
    };

    expect(body.sessions).toHaveLength(100);
    expect(body.truncated).toBe(true);
  });

  it('never forwards relay errors or headers when the relay fails', async () => {
    const cases: Array<Response | Error> = [
      new Response(JSON.stringify({ error: 'bad token' }), {
        status: 401,
        headers: {
          'content-type': 'application/json',
          'www-authenticate': 'Bearer',
          'access-control-allow-origin': '*',
        },
      }),
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/', 'set-cookie': 'relay=secret' },
      }),
      new Response('not json', { status: 200, headers: { 'content-type': 'text/html' } }),
      new Response('{bad', { status: 200, headers: { 'content-type': 'application/json' } }),
      new Error('socket disconnected'),
    ];

    for (const outcome of cases) {
      const run = harness(() => {
        if (outcome instanceof Error) throw outcome;
        return outcome;
      });
      const response = await handleSessionRequest(
        request('/api/sessions?workspace=org_alpha'),
        run.deps,
      );

      expect(response.status).toBe(503);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: 'unavailable' });
      expect(text).not.toContain(TOKEN);
      expect(response.headers.has('www-authenticate')).toBe(false);
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
      expect(response.headers.has('location')).toBe(false);
      expect(response.headers.has('set-cookie')).toBe(false);
    }
  });

  it('rejects an oversized JSON read before parsing', async () => {
    const run = harness(
      () =>
        new Response('[]', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(9 * 1_024 * 1_024),
          },
        }),
    );
    const response = await handleSessionRequest(request('/api/sessions?workspace=org_alpha'), {
      ...run.deps,
    });

    expect(response.status).toBe(503);
  });

  it('aborts a relay request that exceeds the timeout', async () => {
    const run = harness(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
      { relayTimeoutMs: 5 },
    );

    const response = await handleSessionRequest(request('/api/sessions?workspace=org_alpha'), {
      ...run.deps,
    });
    expect(response.status).toBe(503);
  });
});

describe('detail reads', () => {
  it('requires auth and returns comments plus the same row DTO', async () => {
    const run = harness(() =>
      json({
        ...ROW,
        comments: '  Keep this.\nAnd this.  ',
        frameNarration: [
          { frame: 1, said: '<b>First</b>' },
          { frame: 3, said: 'Third.' },
        ],
      }),
    );
    const response = await handleSessionRequest(
      request('/api/sessions/reviewed-abc?workspace=org_alpha'),
      run.deps,
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.comments).toBe('  Keep this.\nAnd this.  ');
    expect(body.frameNarration).toEqual([
      { frame: 1, said: '<b>First</b>' },
      { frame: 3, said: 'Third.' },
    ]);
    expect(body.pageUrl).toBe('https://shop.example.com/cart');
    expect(body).not.toHaveProperty('statusUrl');
    expect(run.authOrgs).toEqual([ORG]);
    expect(run.calls[0]?.url).toBe(`${ENDPOINT}/reviewed-abc`);
  });

  it('maps a relay 404 to a stable not_found and maps malformed detail to 503', async () => {
    const notFound = harness(
      () =>
        new Response(JSON.stringify({ error: 'session not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const first = await handleSessionRequest(
      request('/api/sessions/missing?workspace=org_alpha'),
      notFound.deps,
    );
    expect(first.status).toBe(404);
    expect(await errorBody(first)).toEqual({ error: 'not_found' });

    for (const detail of [
      { ...ROW, comments: 42 },
      { ...ROW, frameNarration: [{ frame: 9, said: 'past the frame count' }] },
    ]) {
      const malformed = harness(() => json(detail));
      const second = await handleSessionRequest(
        request('/api/sessions/reviewed-abc?workspace=org_alpha'),
        malformed.deps,
      );
      expect(second.status).toBe(503);
    }
  });
});

describe('frame and bundle reads always recheck auth', () => {
  it.each([
    {
      path: '/api/sessions/reviewed-abc/frames/2?workspace=org_alpha',
      relayPath: '/reviewed-abc/frames/2',
      type: 'image/png',
      disposition: 'inline; filename="frame-2.png"',
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
    {
      path: '/api/sessions/reviewed-abc/bundle.zip?workspace=org_alpha',
      relayPath: '/reviewed-abc/bundle.zip',
      type: 'application/zip',
      disposition: 'attachment; filename="highlite-reviewed-abc.zip"',
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    },
  ])('streams $type only after auth', async ({ path, relayPath, type, disposition, bytes }) => {
    const run = harness(
      () =>
        new Response(bytes, {
          status: 200,
          headers: {
            'content-type': type,
            'set-cookie': 'relay=secret',
            'access-control-allow-origin': '*',
          },
        }),
    );

    const response = await handleSessionRequest(request(path), run.deps);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(type);
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(run.authOrgs).toEqual([ORG]);
    expect(run.calls[0]?.url).toBe(`${ENDPOINT}${relayPath}`);
  });

  it('does not call auth or relay for an out-of-range frame', async () => {
    for (const frame of ['0', '25', '01', 'abc']) {
      const run = noRelay();
      const response = await handleSessionRequest(
        request(`/api/sessions/reviewed-abc/frames/${frame}?workspace=org_alpha`),
        run.deps,
      );
      expect(response.status).toBe(404);
      expect(run.authOrgs).toEqual([]);
      expect(run.calls).toEqual([]);
    }
  });

  it('rejects a relay type mismatch and does not forward a redirect', async () => {
    const wrongType = harness(
      () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    );
    const first = await handleSessionRequest(
      request('/api/sessions/reviewed-abc/bundle.zip?workspace=org_alpha'),
      wrongType.deps,
    );
    expect(first.status).toBe(503);

    const redirect = harness(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: 'https://evil.example/', 'set-cookie': 'relay=secret' },
        }),
    );
    const second = await handleSessionRequest(
      request('/api/sessions/reviewed-abc/frames/1?workspace=org_alpha'),
      redirect.deps,
    );
    expect(second.status).toBe(503);
    expect(second.headers.has('location')).toBe(false);
    expect(second.headers.has('set-cookie')).toBe(false);
  });

  it('maps relay 404 on binary reads to not_found', async () => {
    for (const path of [
      '/api/sessions/missing/frames/1?workspace=org_alpha',
      '/api/sessions/missing/bundle.zip?workspace=org_alpha',
    ]) {
      const run = harness(
        () =>
          new Response(JSON.stringify({ error: 'not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
      );
      const response = await handleSessionRequest(request(path), run.deps);
      expect(response.status).toBe(404);
      expect(await errorBody(response)).toEqual({ error: 'not_found' });
    }
  });
});
