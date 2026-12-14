import { describe, expect, it } from 'vitest';

import type { ReadFetch } from '@/features/read-gateway/client';
import { fetchRecordingArtifact } from '@/features/recordings/api';

/**
 * Feature-level coverage for the recording artifact helper: URL building, DTO
 * validation, and its refusal to interpret a relay-only deployment code. The
 * generic request policy, HTTP mapping, and abort matrix live in
 * `read-gateway/client.test.ts`.
 */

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

describe('recording artifact reads', () => {
  it('requests the same-origin detail and validates the payload', async () => {
    const { fetch, calls } = transport(ARTIFACT);

    const result = await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal, fetch);

    expect(result).toEqual({ status: 'ok', data: ARTIFACT });
    expect(calls[0]?.path).toBe(`/api/recordings/${CAP_ID}?workspace=org_1`);
  });

  it('rejects an invalid shape instead of rendering it', async () => {
    const { fetch } = transport({ frames: [{ index: -1 }], transcriptAvailable: true });

    const result = await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal, fetch);

    expect(result).toEqual({ status: 'error', code: 'invalid_response' });
  });

  it('never interprets a relay-only deployment code as a recording state', async () => {
    const { fetch } = transport({ error: 'not_configured' }, 503);

    const result = await fetchRecordingArtifact(ORG, CAP_ID, new AbortController().signal, fetch);

    expect(result).toEqual({ status: 'error', code: 'unavailable' });
  });
});
