import { describe, expect, test, vi } from 'vitest';

import { getIntegrationProvider, listIntegrationProviders } from './integrationProviders';

const SECRET = 'sk-test-value';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('provider registry', () => {
  test('exposes unique, implemented providers', () => {
    const providers = listIntegrationProviders();
    expect(providers.map((provider) => provider.id)).toEqual(['openai', 'anthropic']);
    expect(new Set(providers.map((provider) => provider.id)).size).toBe(providers.length);
    for (const provider of providers) {
      expect(provider.secretFields.length).toBeGreaterThan(0);
      expect(provider.testConnection).toBeTypeOf('function');
      expect(provider.docsUrl.startsWith('https://')).toBe(true);
    }
    expect(getIntegrationProvider('missing')).toBeNull();
  });

  test('tests an OpenAI key with a read-only models request', async () => {
    const provider = getIntegrationProvider('openai')!;
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ id: 'a' }, { id: 'b' }] }));
    const result = await provider.testConnection({
      config: { organization: 'org_test' },
      secrets: { apiKey: SECRET },
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({ ok: true, message: 'Credential accepted. 2 models available.' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/models');
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET}`);
    expect((init.headers as Record<string, string>)['openai-organization']).toBe('org_test');
  });

  test('tests an Anthropic key with its required version header', async () => {
    const provider = getIntegrationProvider('anthropic')!;
    const fetchMock = vi.fn(async () => jsonResponse({ data: [] }));
    const result = await provider.testConnection({
      config: {},
      secrets: { apiKey: SECRET },
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({ ok: true, message: 'Credential accepted. 0 models available.' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(SECRET);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers.authorization).toBeUndefined();
  });

  test('classifies upstream failures without echoing response bodies', async () => {
    const provider = getIntegrationProvider('openai')!;

    for (const [status, code] of [
      [401, 'credential_rejected'],
      [403, 'credential_rejected'],
      [429, 'rate_limited'],
      [500, 'provider_unavailable'],
    ] as const) {
      const result = await provider.testConnection({
        config: {},
        secrets: { apiKey: SECRET },
        fetch: vi.fn(
          async () => new Response(`body containing ${SECRET}`, { status }),
        ) as unknown as typeof fetch,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(code);
        expect(result.message).not.toContain(SECRET);
      }
    }

    const network = await provider.testConnection({
      config: {},
      secrets: { apiKey: SECRET },
      fetch: vi.fn(async () => {
        throw new Error(`network ${SECRET}`);
      }) as unknown as typeof fetch,
    });
    expect(network).toMatchObject({ ok: false, code: 'provider_unavailable' });
    expect(network.message).not.toContain(SECRET);
  });

  test('rejects an unexpected success body', async () => {
    const provider = getIntegrationProvider('openai')!;
    const result = await provider.testConnection({
      config: {},
      secrets: { apiKey: SECRET },
      fetch: vi.fn(
        async () => new Response('not json', { status: 200 }),
      ) as unknown as typeof fetch,
    });
    expect(result).toMatchObject({ ok: false, code: 'invalid_response' });
  });
});
