import { describe, expect, it } from 'vitest';

import { readSameOriginJson } from '@/features/read-gateway/client';
import type { ReadFetch } from '@/features/read-gateway/client';

/**
 * The shared transport owns the request policy and the generic failure
 * matrix. Feature tests pass a fake `fetch` through their own fetchers, so
 * this file never replaces a global.
 */

interface Payload {
  value: string;
}

function parsePayload(body: unknown): Payload | null {
  return typeof body === 'object' &&
    body !== null &&
    'value' in body &&
    typeof body.value === 'string'
    ? { value: body.value }
    : null;
}

function parseNotConfigured(body: unknown): 'not_configured' | null {
  return typeof body === 'object' &&
    body !== null &&
    'error' in body &&
    Object.keys(body).length === 1 &&
    body.error === 'not_configured'
    ? 'not_configured'
    : null;
}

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

function transportOf(response: Response): FakeTransport {
  const calls: FakeTransport['calls'] = [];
  const fetchImpl: ReadFetch = async (path, init) => {
    calls.push({ path, init });
    return response;
  };
  return { fetch: fetchImpl, calls };
}

function transport(body: unknown, status = 200): FakeTransport {
  return transportOf(jsonResponse(body, status));
}

function failingTransport(error: unknown): ReadFetch {
  return async () => {
    throw error;
  };
}

function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

/** A response whose body read fails, to simulate an abort or decode error mid-body. */
function unrulyBodyResponse(status: number, error: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw error;
    },
  } as unknown as Response;
}

describe('same-origin read transport', () => {
  it('sends one same-origin no-store GET and returns the parsed payload', async () => {
    const { fetch, calls } = transport({ value: 'kept', extra: true });
    const signal = new AbortController().signal;

    const result = await readSameOriginJson({
      path: '/api/example?query=1',
      signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'ok', data: { value: 'kept' } });
    expect(calls).toEqual([
      {
        path: '/api/example?query=1',
        init: {
          method: 'GET',
          mode: 'same-origin',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
          referrerPolicy: 'no-referrer',
          signal,
        },
      },
    ]);
  });

  it.each([
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [410, 'not_found'],
    [429, 'unavailable'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ] as const)('maps HTTP %i to %s', async (status, code) => {
    const { fetch } = transport({ error: 'upstream text' }, status);

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code });
  });

  it('returns the extra failure code for an exact 503 body', async () => {
    const { fetch } = transport({ error: 'not_configured' }, 503);

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'not_configured' });
  });

  it('keeps the status mapping when the extra parser declines the body', async () => {
    const { fetch } = transport({ error: 'unavailable' }, 503);

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'unavailable' });
  });

  it('never consults the extra parser outside a 503', async () => {
    const { fetch } = transport({ error: 'not_configured' }, 500);

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'unavailable' });
  });

  it('keeps a non-JSON 503 body a generic failure', async () => {
    const { fetch } = transportOf(new Response('unavailable', { status: 503 }));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'unavailable' });
  });

  it('rejects a payload the parser does not accept', async () => {
    const { fetch } = transport({ other: 'not a payload' });

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'invalid_response' });
  });

  it('rejects a non-JSON success body', async () => {
    const { fetch } = transportOf(new Response('not json', { status: 200 }));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'invalid_response' });
  });

  it('rejects a success body that fails while being read', async () => {
    const { fetch } = transportOf(unrulyBodyResponse(200, new SyntaxError('bad json')));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'invalid_response' });
  });

  it('keeps a failure-body read error a generic failure', async () => {
    const { fetch } = transportOf(unrulyBodyResponse(503, new SyntaxError('bad json')));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'unavailable' });
  });

  it('reports a network failure as unavailable', async () => {
    const fetch = failingTransport(new TypeError('network down'));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'error', code: 'unavailable' });
  });

  it('reports an AbortError as a distinct aborted outcome', async () => {
    const fetch = failingTransport(abortError());

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'aborted' });
  });

  it('treats a rejection after the signal aborted as an abort', async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: controller.signal,
      parse: parsePayload,
      fetch: failingTransport(new TypeError('network down')),
    });

    expect(result).toEqual({ status: 'aborted' });
  });

  it('treats an abort while reading a success body as a distinct aborted outcome', async () => {
    const { fetch } = transportOf(unrulyBodyResponse(200, abortError()));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      fetch,
    });

    expect(result).toEqual({ status: 'aborted' });
  });

  it('treats an abort while reading a 503 body as a distinct aborted outcome', async () => {
    const { fetch } = transportOf(unrulyBodyResponse(503, abortError()));

    const result = await readSameOriginJson({
      path: '/api/example',
      signal: new AbortController().signal,
      parse: parsePayload,
      parseUnavailable: parseNotConfigured,
      fetch,
    });

    expect(result).toEqual({ status: 'aborted' });
  });
});
