import { afterEach, describe, expect, it, vi } from 'vitest';

import { readPrivate, type ReadFetch } from './transport';

const request = { url: 'https://reader.example/item', readToken: 'test-token' };
const json = {
  ...request,
  accept: 'application/json',
  maxBytes: 6,
  parse: (value: unknown) => (typeof value === 'string' ? value : null),
} as const;
const frame = { ...request, accept: 'image/png', match: 'exact' } as const;
const unavailable = { ok: false, kind: 'unavailable' };

afterEach(() => vi.useRealTimers());

describe('private GET', () => {
  it('sends only the pinned credential and explicit read headers', async () => {
    const fetchImpl = vi.fn<ReadFetch>(async () => Response.json('ok'));
    expect(await readPrivate({ ...json, fetchImpl })).toEqual({ ok: true, value: 'ok' });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(request.url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'manual',
      referrerPolicy: 'no-referrer',
      headers: {
        Authorization: 'Bearer test-token',
        Accept: 'application/json',
        'Cache-Control': 'no-store',
      },
      signal: expect.any(AbortSignal),
    });
  });

  it.each([301, 401, 404, 410, 500])('discards the upstream body for status %i', async (status) => {
    const cancel = vi.fn();
    const fetchImpl = async () => new Response(new ReadableStream({ cancel }), { status });
    const result = await readPrivate({ ...json, fetchImpl });
    expect(result).toEqual({
      ok: false,
      kind: [404, 410].includes(status) ? 'not_found' : 'unavailable',
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects an already-followed redirect even on a valid success response', async () => {
    const fetchImpl = async () =>
      Object.defineProperty(Response.json('ok'), 'redirected', { value: true });
    expect(await readPrivate({ ...json, fetchImpl })).toEqual(unavailable);
  });

  it('aborts a stalled request before headers', async () => {
    vi.useFakeTimers();
    const fetchImpl: ReadFetch = (_, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('private failure')));
      });
    const read = readPrivate({ ...json, fetchImpl, timeoutMs: 10 });
    vi.advanceTimersByTime(10);
    expect(await read).toEqual(unavailable);
  });
});

describe('bounded JSON', () => {
  it('counts UTF-8 bytes across chunks, including an exact-limit split character', async () => {
    const bytes = new TextEncoder().encode('"🌊"');
    const fetchImpl = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 3));
            controller.enqueue(bytes.slice(3));
            controller.close();
          },
        }),
        { headers: { 'Content-Type': 'Application/JSON; charset=utf-8' } },
      );
    expect(await readPrivate({ ...json, fetchImpl })).toEqual({ ok: true, value: '🌊' });
    expect(await readPrivate({ ...json, fetchImpl, maxBytes: 5 })).toEqual(unavailable);
  });

  it.each(['2', '7'])(
    'cancels oversized data before parsing with declared length %s',
    async (length) => {
      const parse = vi.fn(json.parse);
      const cancel = vi.fn();
      const fetchImpl = async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('"ok"'));
              controller.enqueue(new TextEncoder().encode('   '));
            },
            cancel,
          }),
          { headers: { 'content-type': json.accept, 'content-length': length } },
        );
      expect(await readPrivate({ ...json, fetchImpl, parse })).toEqual(unavailable);
      expect(cancel).toHaveBeenCalledOnce();
      expect(parse).not.toHaveBeenCalled();
    },
  );

  it.each([null, '{', 'false', Uint8Array.of(34, 255, 34)])(
    'rejects missing, malformed or invalid JSON: %s',
    async (body) => {
      const fetchImpl = async () =>
        new Response(body, { headers: { 'content-type': json.accept } });
      expect(await readPrivate({ ...json, fetchImpl })).toEqual(unavailable);
    },
  );
});

describe('binary streaming', () => {
  it('holds the deadline through the body and clears it on consumer cancellation', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const fetchImpl = vi.fn<ReadFetch>(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          headers: { 'content-type': frame.accept },
        }),
    );
    const read = () => readPrivate({ ...frame, fetchImpl, timeoutMs: 100 });
    const stalled = await read();
    const cancelled = await read();
    if (!stalled.ok || !cancelled.ok) throw new Error('Expected two streams');
    await cancelled.value.cancel('closed');
    expect(cancel).toHaveBeenCalledWith('closed');
    vi.advanceTimersByTime(100);
    expect(fetchImpl.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, false]);
    await stalled.value.cancel();
  });

  it('clears the deadline at EOF and normalizes the media type only when requested', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<ReadFetch>(
      async () => new Response('frame', { headers: { 'content-type': 'Image/PNG; x=y' } }),
    );
    expect(await readPrivate({ ...frame, fetchImpl })).toEqual(unavailable);
    const result = await readPrivate({ ...frame, match: 'media-type', fetchImpl });
    if (!result.ok) throw new Error('Expected a PNG stream');
    expect(await new Response(result.value).text()).toBe('frame');
    vi.runAllTimers();
    expect(fetchImpl.mock.calls.every(([, init]) => !init?.signal?.aborted)).toBe(true);
  });
});
