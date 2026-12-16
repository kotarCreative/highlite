import { describe, expect, it } from 'vitest';

import { handleRecordingRequest, type RecordingViewerDeps } from './handler';

const PORTAL = 'https://portal.example.com';
const ORIGIN = 'https://processor.example.com';
const TOKEN = 'processor-read-secret';
const ORG = 'org_alpha';
const CAP_ID = `cap_${'a'.repeat(24)}`;

const ENV = {
  HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: ORIGIN,
  HIGHLITE_CAPTURE_ARTIFACT_TOKEN: TOKEN,
  HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: ORG,
};

const ARTIFACT = {
  frames: [
    { index: 1, timestampMs: 0, caption: 'Checkout', transcript: 'Click the cart.' },
    { index: 2, timestampMs: 2_500, caption: '', transcript: '' },
  ],
  transcriptAvailable: true,
};

interface FetchCall {
  url: string;
  init: RequestInit;
}

interface AccessCall {
  expectedOrgId: string;
  sessionId: string;
}

interface Harness {
  deps: RecordingViewerDeps;
  calls: FetchCall[];
  accessCalls: AccessCall[];
}

function harness(
  artifact: (url: string, init: RequestInit) => Response | Promise<Response>,
  options: {
    env?: Record<string, string | undefined>;
    access?: (expectedOrgId: string, sessionId: string) => Promise<unknown>;
  } = {},
): Harness {
  const calls: FetchCall[] = [];
  const accessCalls: AccessCall[] = [];
  const deps: RecordingViewerDeps = {
    env: options.env ?? { ...ENV },
    artifactFetch: async (url, init = {}) => {
      calls.push({ url, init });
      return await artifact(url, init);
    },
    checkAccess: async (expectedOrgId, sessionId) => {
      accessCalls.push({ expectedOrgId, sessionId });
      return options.access ? await options.access(expectedOrgId, sessionId) : true;
    },
  };
  return { deps, calls, accessCalls };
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

function png(): Response {
  return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

function noArtifact(): Harness {
  return harness(() => {
    throw new Error('processor must not be reached');
  });
}

async function errorBody(response: Response): Promise<unknown> {
  return await response.json();
}

describe('denied requests never reach auth or the processor', () => {
  it('rejects non-GET methods with a fixed Allow header', async () => {
    const run = noArtifact();
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`, { method: 'POST' }),
      run.deps,
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect(await errorBody(response)).toEqual({ error: 'method_not_allowed' });
    expect(run.accessCalls).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it.each([
    ['/api/recordings?workspace=org_alpha'],
    [`/api/recordings/${CAP_ID}?workspace=org_alpha&extra=1`],
    [`/api/recordings/${CAP_ID}?workspace=org_alpha&workspace=org_beta`],
    [`/api/recordings/${CAP_ID}`],
    ['/api/recordings/reviewed-abc?workspace=org_alpha'],
    [`/api/recordings/${CAP_ID}/extra?workspace=org_alpha`],
    [`/api/recordings/${CAP_ID}/frames/0?workspace=org_alpha`],
    [`/api/recordings/${CAP_ID}/frames/01?workspace=org_alpha`],
    [`/api/recordings/${CAP_ID}/frames/25?workspace=org_alpha`],
    [`/api/recordings/${CAP_ID}/bundle.zip?workspace=org_alpha`],
  ])('rejects an invalid path or query: %s', async (path) => {
    const run = noArtifact();
    const response = await handleRecordingRequest(request(path), run.deps);

    expect([400, 404]).toContain(response.status);
    expect(run.accessCalls).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it('rejects a workspace that does not equal the Worker pin before auth', async () => {
    const run = noArtifact();
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_beta`),
      run.deps,
    );

    expect(response.status).toBe(403);
    expect(await errorBody(response)).toEqual({ error: 'forbidden' });
    expect(run.accessCalls).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it('rejects a cross-origin request before auth', async () => {
    const run = noArtifact();
    const response = await handleRecordingRequest(
      new Request(`${PORTAL}/api/recordings/${CAP_ID}?workspace=org_alpha`, {
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      }),
      run.deps,
    );

    expect(response.status).toBe(403);
    expect(run.accessCalls).toEqual([]);
    expect(run.calls).toEqual([]);
  });

  it.each([
    ['missing origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: undefined }],
    ['missing token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: undefined }],
    ['missing org', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: undefined }],
    ['plain HTTP', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'http://processor.example.com' }],
    ['path in origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: `${ORIGIN}/recordings` }],
  ])('fails closed without auth or processor I/O on %s', async (_label, env) => {
    const run = harness(
      () => {
        throw new Error('processor must not be reached');
      },
      { env },
    );
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(503);
    expect(await errorBody(response)).toEqual({ error: 'unavailable' });
    expect(run.accessCalls).toEqual([]);
    expect(run.calls).toEqual([]);
  });
});

describe('live membership and processed-row recheck', () => {
  it('maps a false processed-row check to the same opaque 404', async () => {
    const run = harness(
      () => {
        throw new Error('processor must not be reached');
      },
      { access: async () => false },
    );

    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(404);
    expect(await errorBody(response)).toEqual({ error: 'not_found' });
    expect(run.calls).toEqual([]);
  });

  it('fails closed when the check returns something other than a boolean', async () => {
    const run = harness(
      () => {
        throw new Error('processor must not be reached');
      },
      { access: async () => null },
    );

    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(503);
    expect(run.calls).toEqual([]);
  });

  it('maps an unknown auth failure or disconnected bridge to 503', async () => {
    const run = harness(
      () => {
        throw new Error('processor must not be reached');
      },
      {
        access: async () => {
          throw new Error('auth bridge unavailable');
        },
      },
    );

    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(503);
    expect(await errorBody(response)).toEqual({ error: 'unavailable' });
    expect(run.calls).toEqual([]);
  });
});

describe('interaction evidence', () => {
  const path = `/api/recordings/${CAP_ID}/interactions?workspace=${ORG}`;
  const action = { seq: 1, atMs: 300, action: 'Clicked Checkout', frameIndexes: [1] };

  it('returns only the bounded action timeline through the authenticated, no-store reader', async () => {
    const run = harness(() =>
      json({
        schemaVersion: 1,
        durationMs: 1_000,
        page: { initialUrl: 'https://example.com', title: 'Checkout' },
        environment: [],
        context: [{ scope: 'private', value: 'do-not-return' }],
        notes: [],
        limitations: [],
        actions: [{ ...action, kind: 'click', target: { selector: '#checkout' } }],
        narration: [],
        annotations: [],
        frames: ARTIFACT.frames,
      }),
    );
    const response = await handleRecordingRequest(request(path), run.deps);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ actions: [action] });
    expect(run.accessCalls).toEqual([{ expectedOrgId: ORG, sessionId: CAP_ID }]);
    expect(run.calls.map(({ url }) => url)).toEqual([`${ORIGIN}/recordings/${CAP_ID}/context`]);
  });

  it('does not fetch interaction evidence if the live processed row is unavailable', async () => {
    const run = harness(() => json({}), { access: async () => false });
    const response = await handleRecordingRequest(request(path), run.deps);
    expect(response.status).toBe(404);
    expect(run.calls).toEqual([]);
  });
});

describe('detail reads', () => {
  it('returns only the normalized artifact and uses the exclusive processor credential', async () => {
    const run = harness(() =>
      json(
        {
          ...ARTIFACT,
          status: 'processed',
          storageUrl: 'https://processor.example.com/private/source.zip',
        },
        {
          'access-control-allow-origin': '*',
          'set-cookie': 'processor=secret',
          'x-processor-secret': 'leak',
        },
      ),
    );

    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`, {
        headers: {
          cookie: 'better-auth.session_token=portal-secret',
          authorization: 'Bearer client-supplied-token',
          'x-forwarded-for': '203.0.113.9',
        },
      }),
      run.deps,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual(ARTIFACT);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(JSON.stringify(body)).not.toContain('storageUrl');
    expect(JSON.stringify(body)).not.toContain('secret');

    expect(run.accessCalls).toEqual([{ expectedOrgId: ORG, sessionId: CAP_ID }]);
    expect(run.calls).toHaveLength(1);
    const call = run.calls[0]!;
    const headers = new Headers(call.init.headers);
    expect(call.url).toBe(`${ORIGIN}/recordings/${CAP_ID}`);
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
  });

  it.each([
    ['missing', new Response('not found', { status: 404 })],
    ['gone', new Response('gone', { status: 410 })],
    ['upstream failure', new Response('processor exploded', { status: 500 })],
    ['redirect', new Response(null, { status: 302, headers: { location: '/elsewhere' } })],
  ])('maps %s without echoing upstream text', async (_label, upstream) => {
    const run = harness(() => upstream);
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(upstream.status === 404 || upstream.status === 410 ? 404 : 503);
    const text = await response.text();
    expect(text).not.toContain('processor exploded');
    expect(text).not.toContain('elsewhere');
  });

  it('rejects a non-JSON content type', async () => {
    const run = harness(
      () =>
        new Response(JSON.stringify(ARTIFACT), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    );
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(503);
  });

  it('rejects malformed JSON and an oversized body', async () => {
    const malformed = harness(
      () =>
        new Response('{not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    expect(
      (
        await handleRecordingRequest(
          request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
          malformed.deps,
        )
      ).status,
    ).toBe(503);

    const oversized = harness(
      () =>
        new Response(JSON.stringify(ARTIFACT), {
          status: 200,
          headers: { 'content-type': 'application/json', 'content-length': '999999999' },
        }),
    );
    expect(
      (
        await handleRecordingRequest(
          request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
          oversized.deps,
        )
      ).status,
    ).toBe(503);
  });

  it('rejects an artifact with an unexpected shape', async () => {
    const run = harness(() =>
      json({
        frames: [{ index: 0, timestampMs: 0, caption: 'x', transcript: null }],
        transcriptAvailable: true,
      }),
    );
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(503);
  });
});

describe('frame reads', () => {
  it('normalizes a parameterized processor PNG type before returning it', async () => {
    const run = harness(
      () => new Response('data', { headers: { 'content-type': 'Image/PNG; x=y' } }),
    );
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}/frames/1?workspace=org_alpha`),
      run.deps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    await response.body?.cancel();
  });

  it('rechecks membership and the processed row on every frame read', async () => {
    const run = harness((url) => (url.endsWith('/frames/1') ? png() : json(ARTIFACT)));

    const detail = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}?workspace=org_alpha`),
      run.deps,
    );
    expect(detail.status).toBe(200);

    const frame = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}/frames/1?workspace=org_alpha`),
      run.deps,
    );

    expect(frame.status).toBe(200);
    expect(frame.headers.get('content-type')).toBe('image/png');
    expect(frame.headers.get('content-disposition')).toBe('inline; filename="frame-1.png"');
    expect(frame.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await frame.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );

    expect(run.accessCalls).toEqual([
      { expectedOrgId: ORG, sessionId: CAP_ID },
      { expectedOrgId: ORG, sessionId: CAP_ID },
    ]);
    expect(run.calls.map((call) => call.url)).toEqual([
      `${ORIGIN}/recordings/${CAP_ID}`,
      `${ORIGIN}/recordings/${CAP_ID}/frames/1`,
    ]);
    expect(run.calls[1]?.init.method).toBe('GET');
    expect(new Headers(run.calls[1]?.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(new Headers(run.calls[1]?.init.headers).get('accept')).toBe('image/png');
  });

  it.each([
    ['missing', new Response('no frame', { status: 404 }), 404],
    [
      'wrong content type',
      new Response('jpeg', { status: 200, headers: { 'content-type': 'image/jpeg' } }),
      503,
    ],
    ['failure', new Response('processor error', { status: 502 }), 503],
  ])('maps %s', async (_label, upstream, status) => {
    const run = harness(() => upstream);
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}/frames/1?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(status);
  });

  it('does not reach the processor when the processed-row check fails', async () => {
    const run = harness(
      () => {
        throw new Error('processor must not be reached');
      },
      { access: async () => false },
    );
    const response = await handleRecordingRequest(
      request(`/api/recordings/${CAP_ID}/frames/1?workspace=org_alpha`),
      run.deps,
    );

    expect(response.status).toBe(404);
    expect(run.calls).toEqual([]);
  });
});
