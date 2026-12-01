import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchSessionDetail, fetchSessionList } from '@/features/sessions/api';

const ROW = {
  sessionId: 'sess_01',
  receivedAtMs: 1_767_000_000_000,
  durationMs: 42_000,
  bytes: 2_048,
  pageTitle: 'Checkout review',
  pageUrl: 'https://example.com/checkout',
  summary: 'A short summary.',
  frameCount: 3,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function lastFetchCall(): { url: string; init: RequestInit } {
  const mock = vi.mocked(fetch);
  const call = mock.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  return { url: String(call[0]), init: (call[1] ?? {}) as RequestInit };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('session list reads', () => {
  it('requests the workspace list without caching and validates the payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ sessions: [ROW], truncated: true }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchSessionList('org-1', new AbortController().signal);

    expect(result).toEqual({
      status: 'ok',
      data: { sessions: [ROW], truncated: true },
    });
    const { url, init } = lastFetchCall();
    expect(url).toBe('/api/sessions?workspace=org-1');
    expect(init).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('encodes workspace ids', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ sessions: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchSessionList('org&1', new AbortController().signal);

    expect(lastFetchCall().url).toBe('/api/sessions?workspace=org%261');
  });

  it('maps HTTP failures to stable codes', async () => {
    const cases: Array<[number, string]> = [
      [401, 'unauthenticated'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [410, 'not_found'],
      [429, 'unavailable'],
      [500, 'unavailable'],
    ];

    for (const [status, code] of cases) {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: 'upstream text' }, status));
      vi.stubGlobal('fetch', fetchMock);
      const result = await fetchSessionList('org-1', new AbortController().signal);
      expect(result).toEqual({ status: 'error', code });
    }
  });

  it('distinguishes a deployment with no compiled-session reads from a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => jsonResponse({ error: 'not_configured' }, 503)),
    );

    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'not_configured',
    });
    expect(await fetchSessionDetail('org-1', 'sess_01', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'not_configured',
    });
  });

  it.each([
    [{ error: 'unavailable' }],
    [{ error: 'not-configured' }],
    [{ message: 'not_configured' }],
    ['not_configured'],
  ])('keeps every other 503 body a generic failure: %s', async (body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(body, 503)));
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'unavailable',
    });
  });

  it('accepts the deployment outcome only on a 503', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'not_configured' }, 500)),
    );
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'unavailable',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'not_configured' }, 401)),
    );
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'unauthenticated',
    });
  });

  it('does not fail on a non-JSON 503 body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 })));
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'unavailable',
    });
  });

  it('rejects a malformed success payload without exposing it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ sessions: [{}] })));
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'invalid_response',
    });
  });

  it('rejects a non-JSON success body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not json', { status: 200 })));
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'invalid_response',
    });
  });

  it('reports network failures as unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'unavailable',
    });
  });

  it('reports abort separately from a failure', async () => {
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(aborted));
    expect(await fetchSessionList('org-1', new AbortController().signal)).toEqual({
      status: 'aborted',
    });
  });
});

describe('session detail reads', () => {
  it('requests one workspace-scoped session and keeps optional comments', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ...ROW, comments: 'Ship it.' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchSessionDetail('org-1', 'sess_01', new AbortController().signal);

    expect(result).toEqual({ status: 'ok', data: { ...ROW, comments: 'Ship it.' } });
    expect(lastFetchCall().url).toBe('/api/sessions/sess_01?workspace=org-1');
    expect(lastFetchCall().init).toMatchObject({
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  });

  it('maps a missing session to not_found', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'nope' }, 404)));
    expect(await fetchSessionDetail('org-1', 'gone', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'not_found',
    });
  });

  it('rejects malformed detail rows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ ...ROW, frameCount: 'three' })),
    );
    expect(await fetchSessionDetail('org-1', 'sess_01', new AbortController().signal)).toEqual({
      status: 'error',
      code: 'invalid_response',
    });
  });
});
