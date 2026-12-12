import { afterEach, describe, expect, test, vi } from 'vitest';

import { mintMcpOAuthToken } from './mcpOAuth';

const CONFIG = {
  tokenUrl: 'https://auth.example.test/oauth/token',
  clientId: 'highlite-client',
  clientAuthMethod: 'basic',
  scope: 'mcp:tools',
  resource: 'https://mcp.example.test/mcp',
} as const;
const SECRET = 'client-secret-that-must-never-leak';

function tokenResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('MCP OAuth client credentials', () => {
  test('exchanges basic client credentials for a bounded access token', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      tokenResponse({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 120,
      }),
    );

    const result = await mintMcpOAuthToken({
      config: { ...CONFIG },
      secrets: { clientSecret: SECRET },
      fetch: fetchMock,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.token).toBe('access-token');
    expect(result.expiresAt).toBeGreaterThan(Date.now() + 110_000);
    expect(result.expiresAt).toBeLessThan(Date.now() + 130_000);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(CONFIG.tokenUrl);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      `Basic ${btoa(`${CONFIG.clientId}:${SECRET}`)}`,
    );
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('scope')).toBe(CONFIG.scope);
    expect(body.get('resource')).toBe(CONFIG.resource);
    expect(body.get('client_secret')).toBeNull();
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  test('supports client_secret_post', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      tokenResponse({ access_token: 'posted', token_type: 'bearer' }),
    );

    const result = await mintMcpOAuthToken({
      config: { ...CONFIG, clientAuthMethod: 'post', scope: '', resource: '' },
      secrets: { clientSecret: SECRET },
      fetch: fetchMock,
    });

    expect(result).toMatchObject({ ok: true, token: 'posted' });
    const init = fetchMock.mock.calls[0]![1];
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBeUndefined();
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('client_id')).toBe(CONFIG.clientId);
    expect(body.get('client_secret')).toBe(SECRET);
    expect(body.get('scope')).toBeNull();
    expect(body.get('resource')).toBeNull();
  });

  test.each([
    [401, 'credential_rejected'],
    [403, 'credential_rejected'],
    [429, 'rate_limited'],
    [400, 'invalid_response'],
    [500, 'provider_unavailable'],
  ] as const)('maps status %i to %s without reading the body', async (status, code) => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(`upstream ${SECRET}`, { status }),
    );
    expect(
      await mintMcpOAuthToken({
        config: { ...CONFIG },
        secrets: { clientSecret: SECRET },
        fetch: fetchMock,
      }),
    ).toEqual({ ok: false, code });
  });

  test.each([
    ['invalid json', new Response('not json', { status: 200 })],
    ['non-bearer token', tokenResponse({ access_token: 'token', token_type: 'mac' })],
    ['missing token', tokenResponse({ token_type: 'Bearer' })],
    [
      'oversized body',
      new Response('x'.repeat(65_537), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ],
  ])('rejects %s', async (_label, response) => {
    expect(
      await mintMcpOAuthToken({
        config: { ...CONFIG },
        secrets: { clientSecret: SECRET },
        fetch: vi.fn<typeof fetch>(async () => response),
      }),
    ).toEqual({ ok: false, code: 'invalid_response' });
  });

  test('rejects malformed configuration before making a request', async () => {
    for (const config of [
      { ...CONFIG, tokenUrl: 'http://auth.example.test/token' },
      { ...CONFIG, tokenUrl: 'https://127.0.0.1/token' },
      { ...CONFIG, clientId: 'bad id' },
    ]) {
      const fetchMock = vi.fn<typeof fetch>();
      expect(
        await mintMcpOAuthToken({
          config,
          secrets: { clientSecret: SECRET },
          fetch: fetchMock,
        }),
      ).toEqual({ ok: false, code: 'credential_rejected' });
      expect(fetchMock).not.toHaveBeenCalled();
    }
    const fetchMock = vi.fn<typeof fetch>();
    expect(
      await mintMcpOAuthToken({
        config: { ...CONFIG },
        secrets: { clientSecret: '' },
        fetch: fetchMock,
      }),
    ).toEqual({ ok: false, code: 'credential_rejected' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
