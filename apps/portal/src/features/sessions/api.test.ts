import { describe, expect, it } from 'vitest';

import type { ReadFetch } from '@/features/read-gateway/client';
import { fetchSessionDetail, fetchSessionList } from '@/features/sessions/api';

/**
 * Feature-level coverage for the Sessions read helpers: URL building, DTO
 * validation, and the one exact deployment outcome. The generic request
 * policy, HTTP mapping, and abort matrix live in `read-gateway/client.test.ts`.
 */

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

interface FakeTransport {
  fetch: ReadFetch;
  calls: Array<{ path: string; init: RequestInit }>;
}

function transport(body: unknown, status = 200): FakeTransport {
  const calls: FakeTransport['calls'] = [];
  const fetchImpl: ReadFetch = async (path, init) => {
    calls.push({ path, init });
    return jsonResponse(body, status);
  };
  return { fetch: fetchImpl, calls };
}

describe('session list reads', () => {
  it('requests the workspace list and validates the payload', async () => {
    const { fetch, calls } = transport({ sessions: [ROW], truncated: true });

    const result = await fetchSessionList('org-1', new AbortController().signal, fetch);

    expect(result).toEqual({
      status: 'ok',
      data: { sessions: [ROW], truncated: true },
    });
    expect(calls[0]?.path).toBe('/api/sessions?workspace=org-1');
  });

  it('encodes the workspace assertion', async () => {
    const { fetch, calls } = transport({ sessions: [] });

    await fetchSessionList('org&1', new AbortController().signal, fetch);

    expect(calls[0]?.path).toBe('/api/sessions?workspace=org%261');
  });

  it('rejects a malformed row instead of rendering it', async () => {
    const { fetch } = transport({ sessions: [{}] });

    expect(await fetchSessionList('org-1', new AbortController().signal, fetch)).toEqual({
      status: 'error',
      code: 'invalid_response',
    });
  });

  it('distinguishes an empty deployment from a failure for both reads', async () => {
    const list = transport({ error: 'not_configured' }, 503);
    expect(await fetchSessionList('org-1', new AbortController().signal, list.fetch)).toEqual({
      status: 'error',
      code: 'not_configured',
    });

    const detail = transport({ error: 'not_configured' }, 503);
    const result = await fetchSessionDetail(
      'org-1',
      'sess_01',
      new AbortController().signal,
      detail.fetch,
    );
    expect(result).toEqual({ status: 'error', code: 'not_configured' });
  });

  it.each([
    [{ error: 'unavailable' }],
    [{ error: 'not-configured' }],
    [{ error: 'not_configured', message: 'unexpected' }],
    [{ message: 'not_configured' }],
    ['not_configured'],
  ])('keeps every other 503 body a generic failure: %s', async (body) => {
    const { fetch } = transport(body, 503);

    expect(await fetchSessionList('org-1', new AbortController().signal, fetch)).toEqual({
      status: 'error',
      code: 'unavailable',
    });
  });

  it('accepts the deployment outcome only on a 503', async () => {
    const internal = transport({ error: 'not_configured' }, 500);
    expect(await fetchSessionList('org-1', new AbortController().signal, internal.fetch)).toEqual({
      status: 'error',
      code: 'unavailable',
    });

    const unauthenticated = transport({ error: 'not_configured' }, 401);
    expect(
      await fetchSessionList('org-1', new AbortController().signal, unauthenticated.fetch),
    ).toEqual({ status: 'error', code: 'unauthenticated' });
  });
});

describe('session detail reads', () => {
  it('requests one workspace-scoped session and keeps optional comments', async () => {
    const { fetch, calls } = transport({ ...ROW, comments: 'Ship it.' });

    const result = await fetchSessionDetail(
      'org-1',
      'sess_01',
      new AbortController().signal,
      fetch,
    );

    expect(result).toEqual({ status: 'ok', data: { ...ROW, comments: 'Ship it.' } });
    expect(calls[0]?.path).toBe('/api/sessions/sess_01?workspace=org-1');
  });

  it('rejects malformed detail rows', async () => {
    const { fetch } = transport({ ...ROW, frameCount: 'three' });

    const result = await fetchSessionDetail(
      'org-1',
      'sess_01',
      new AbortController().signal,
      fetch,
    );

    expect(result).toEqual({ status: 'error', code: 'invalid_response' });
  });
});
