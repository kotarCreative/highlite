import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchRecordingArtifact } from '@/features/recordings/api';

const ORG = 'org_1';
const CAP_ID = `cap_${'a'.repeat(24)}`;
const ARTIFACT = {
  frames: [{ index: 1, timestampMs: 0, caption: 'Checkout', transcript: 'Click the cart.' }],
  transcriptAvailable: true,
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

describe('recording artifact reads', () => {
  it('requests the same-origin detail without caching and validates the payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(ARTIFACT));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal);

    expect(result).toEqual({ status: 'ok', data: ARTIFACT });
    const { url, init } = lastFetchCall();
    expect(url).toBe(`/api/recordings/${CAP_ID}?workspace=org_1`);
    expect(init).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('maps HTTP failures to stable codes', async () => {
    const cases: Array<[number, string]> = [
      [401, 'unauthenticated'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [410, 'not_found'],
      [429, 'unavailable'],
      [503, 'unavailable'],
    ];

    for (const [status, code] of cases) {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(jsonResponse({ error: 'upstream text' }, status)),
      );
      const result = await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal);
      expect(result).toEqual({ status: 'error', code });
    }
  });

  it('rejects an invalid shape instead of rendering it', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ frames: [{ index: -1 }], transcriptAvailable: true })),
    );

    expect(await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal)).toEqual({
      status: 'error',
      code: 'invalid_response',
    });
  });

  it('distinguishes an abort from a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );

    expect(await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal)).toEqual({
      status: 'aborted',
    });
  });
});
