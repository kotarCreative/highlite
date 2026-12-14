import { afterEach, describe, expect, test, vi } from 'vitest';

import { normalizeProviderConfig, toIntegrationCatalogEntry } from './integrationPolicy';
import { getIntegrationProvider, listIntegrationProviders } from './integrationProviders';
import { MCP_SERVERS_ENV } from './mcp';

const SECRET = 'sk-test-value';
const JIRA_URL = 'https://team-name.atlassian.net';
const JIRA_EMAIL = 'tester@example.test';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mcpDiscoveryFetch() {
  let call = 0;
  return vi.fn<typeof fetch>(async (_input, init) => {
    const method = init?.method ?? 'GET';
    if (method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as { id?: number; method?: string })
        : null;
    call += 1;
    if (body?.method === 'initialize') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'reviewed', version: '1.0.0' },
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'mcp-session-id': 'session-reviewed',
          },
        },
      );
    }
    if (body?.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }
    if (body?.method === 'tools/list') {
      return jsonResponse({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: [
            { name: 'create_note', description: 'Create a note', inputSchema: { type: 'object' } },
            { name: 'lookup', description: 'Look something up', inputSchema: { type: 'object' } },
            { name: 'not_reviewed', description: 'Not exposed', inputSchema: { type: 'object' } },
          ],
        },
      });
    }
    throw new Error(`Unexpected MCP method ${body?.method ?? method} after ${call} calls`);
  });
}

afterEach(() => {
  delete process.env[MCP_SERVERS_ENV];
});

describe('provider registry', () => {
  test('exposes unique, implemented providers', () => {
    const providers = listIntegrationProviders();
    expect(providers.map((provider) => provider.id)).toEqual([
      'openai',
      'anthropic',
      'jira',
      'mcp_custom',
      'mcp_oauth',
    ]);
    expect(new Set(providers.map((provider) => provider.id)).size).toBe(providers.length);
    for (const provider of providers) {
      expect(provider.secretFields.length).toBeGreaterThan(0);
      expect(provider.testConnection).toBeTypeOf('function');
      expect(provider.docsUrl.startsWith('https://')).toBe(true);
    }
    expect(getIntegrationProvider('missing')).toBeNull();
  });

  test.each([
    ['openai', 'gpt-4.1-mini', 'ft:gpt-4.1-mini:example:custom'],
    ['anthropic', 'claude-sonnet-4-5', 'claude-sonnet-4-5-20250929'],
  ])('%s suggests models without requiring one from the list', (id, defaultModel, customModel) => {
    const provider = getIntegrationProvider(id)!;
    const field = toIntegrationCatalogEntry(provider).configFields.find(
      (candidate) => candidate.key === 'defaultModel',
    );
    expect(field).toMatchObject({
      kind: 'text',
      options: expect.arrayContaining([expect.objectContaining({ value: defaultModel })]),
    });
    expect(normalizeProviderConfig(provider, { defaultModel: customModel })).toEqual({
      ok: true,
      value: { defaultModel: customModel },
    });
    expect(normalizeProviderConfig(provider, { defaultModel: '' })).toEqual({
      ok: true,
      value: {},
    });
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

describe('reviewed MCP provider', () => {
  const allowlist = [
    {
      id: 'reviewed',
      label: 'Reviewed tools',
      url: 'https://mcp.example.test/mcp',
      tools: [
        { name: 'create_note', mode: 'automatic' },
        { name: 'lookup', mode: 'read' },
      ],
    },
  ];

  test('projects an allowlisted MCP server as a tools.mcp connection', async () => {
    process.env[MCP_SERVERS_ENV] = JSON.stringify(allowlist);
    const provider = getIntegrationProvider('mcp_reviewed');

    expect(provider).not.toBeNull();
    expect(provider).toMatchObject({
      id: 'mcp_reviewed',
      name: 'Reviewed tools',
      category: 'tools',
      allowCustomLabel: false,
      connectable: true,
      capabilities: ['tools.mcp'],
      configFields: [],
      secretFields: [{ key: 'token', label: 'Bearer token' }],
    });
    expect(listIntegrationProviders().map((entry) => entry.id)).toContain('mcp_reviewed');
  });

  test('uses discovery only and returns a count without tool names', async () => {
    process.env[MCP_SERVERS_ENV] = JSON.stringify(allowlist);
    const provider = getIntegrationProvider('mcp_reviewed')!;
    const fetchMock = mcpDiscoveryFetch();

    const result = await provider.testConnection({
      config: {},
      secrets: { token: SECRET },
      fetch: fetchMock,
    });

    expect(result).toEqual({
      ok: true,
      message: 'Credential accepted. 2 tools available.',
    });
    const methods = fetchMock.mock.calls
      .map(([, init]) =>
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as { method?: string }).method
          : init?.method,
      )
      .filter(Boolean);
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
    expect(methods).not.toContain('tools/call');
    expect(JSON.stringify(result)).not.toContain('create_note');
    expect(JSON.stringify(result)).not.toContain('lookup');
  });

  test('rejects an unapproved MCP provider id and a rejected credential', async () => {
    process.env[MCP_SERVERS_ENV] = JSON.stringify(allowlist);
    expect(getIntegrationProvider('mcp_other')).toBeNull();

    const provider = getIntegrationProvider('mcp_reviewed')!;
    const rejected = await provider.testConnection({
      config: {},
      secrets: { token: SECRET },
      fetch: vi.fn<typeof fetch>(async () => new Response('denied', { status: 401 })),
    });
    expect(rejected).toMatchObject({ ok: false, code: 'credential_rejected' });
  });
});

describe('custom MCP provider', () => {
  const CUSTOM_URL = 'https://mcp.example.test/custom';

  test('is always available with an admin-supplied URL and permission preference', () => {
    const provider = getIntegrationProvider('mcp_custom');
    expect(provider).not.toBeNull();
    expect(provider).toMatchObject({
      id: 'mcp_custom',
      name: 'Custom MCP server',
      category: 'tools',
      authKind: 'api-key',
      allowCustomLabel: true,
      connectable: true,
      allowMultiple: true,
      capabilities: ['tools.mcp'],
      secretFields: [
        {
          key: 'token',
          label: 'Bearer token',
          kind: 'password',
          placeholder: '…',
          help: 'Never shown again.',
        },
      ],
      configFields: [
        {
          key: 'url',
          label: 'MCP server URL',
          kind: 'text',
          required: true,
          placeholder: 'https://mcp.example.com/mcp',
          help: 'HTTPS endpoint.',
        },
        {
          key: 'permission',
          label: 'Tool permissions',
          kind: 'select',
          required: false,
          defaultValue: 'read',
          options: [
            { value: 'read', label: 'Read-only' },
            { value: 'admin', label: 'Full access' },
          ],
        },
      ],
    });
    expect(provider!.configFields.map((field) => field.key)).toEqual(['url', 'permission']);
    expect(listIntegrationProviders().map((entry) => entry.id)).toContain('mcp_custom');
  });

  test('discovers tools from the supplied endpoint and reports a count', async () => {
    const provider = getIntegrationProvider('mcp_custom')!;
    const fetchMock = mcpDiscoveryFetch();

    const result = await provider.testConnection({
      config: { url: CUSTOM_URL, permission: 'admin' },
      secrets: { token: SECRET },
      fetch: fetchMock,
    });

    expect(result).toEqual({ ok: true, message: 'Credential accepted. 3 tools available.' });
    const [url] = fetchMock.mock.calls[0] as unknown as [string | URL, RequestInit];
    expect(String(url)).toBe(CUSTOM_URL);
    const methods = fetchMock.mock.calls
      .map(([, init]) =>
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as { method?: string }).method
          : init?.method,
      )
      .filter(Boolean);
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
    expect(JSON.stringify(result)).not.toContain('create_note');
  });

  test('sends nothing for a missing or invalid endpoint', async () => {
    const provider = getIntegrationProvider('mcp_custom')!;
    for (const config of [
      {},
      { url: 'http://mcp.example.test/mcp' },
      { url: 'https://10.0.0.8/mcp' },
      { url: 'https://mcp.example.test/mcp?debug=1' },
      { url: 'https://user:pass@mcp.example.test/mcp' },
    ] as Record<string, string>[]) {
      const fetchMock = vi.fn<typeof fetch>();
      const result = await provider.testConnection({
        config,
        secrets: { token: SECRET },
        fetch: fetchMock,
      });
      expect(result).toMatchObject({ ok: false, code: 'provider_unavailable' });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  test('keeps catalog ids unique when the operator catalog already defines it', () => {
    process.env[MCP_SERVERS_ENV] = JSON.stringify([
      {
        id: 'custom',
        label: 'Operator custom',
        url: 'https://mcp.example.test/operator',
        tools: [{ name: 'lookup', mode: 'read' }],
      },
    ]);
    const providers = listIntegrationProviders();
    expect(providers.filter((provider) => provider.id === 'mcp_custom')).toHaveLength(1);
    expect(getIntegrationProvider('mcp_custom')?.name).toBe('Operator custom');
  });
});

describe('OAuth MCP provider', () => {
  const MCP_URL = 'https://mcp.example.test/oauth';
  const TOKEN_URL = 'https://auth.example.test/oauth/token';

  test('is available with client-credentials fields', () => {
    const provider = getIntegrationProvider('mcp_oauth');
    expect(provider).toMatchObject({
      id: 'mcp_oauth',
      name: 'OAuth MCP server',
      category: 'tools',
      allowCustomLabel: true,
      connectable: true,
      allowMultiple: true,
      capabilities: ['tools.mcp'],
      secretFields: [{ key: 'clientSecret', kind: 'password' }],
      configFields: [
        { key: 'url', required: true },
        { key: 'tokenUrl', required: true },
        { key: 'clientId', required: true },
        { key: 'clientAuthMethod', defaultValue: 'basic' },
        { key: 'scope' },
        { key: 'resource' },
        {
          key: 'permission',
          defaultValue: 'read',
          options: [
            { value: 'read', label: 'Read-only' },
            { value: 'admin', label: 'Full access' },
          ],
        },
      ],
    });
    expect(provider!.configFields.map((field) => field.key)).toEqual([
      'url',
      'tokenUrl',
      'clientId',
      'clientAuthMethod',
      'scope',
      'resource',
      'permission',
    ]);
  });

  test.each(['mcp_custom', 'mcp_oauth'] as const)(
    '%s defaults to Read-only, accepts Full access, and rejects removed write options',
    (id) => {
      const provider = getIntegrationProvider(id)!;
      const base =
        id === 'mcp_custom'
          ? { url: 'https://mcp.example.test/custom' }
          : {
              url: 'https://mcp.example.test/oauth',
              tokenUrl: 'https://auth.example.test/oauth/token',
              clientId: 'highlite-client',
              clientAuthMethod: 'basic',
            };

      expect(normalizeProviderConfig(provider, base)).toEqual({
        ok: true,
        value: { ...base, permission: 'read' },
      });
      expect(normalizeProviderConfig(provider, { ...base, permission: 'admin' })).toEqual({
        ok: true,
        value: { ...base, permission: 'admin' },
      });
      expect(normalizeProviderConfig(provider, { ...base, permission: 'write' })).toMatchObject({
        ok: false,
        code: 'invalid_config',
      });
      for (const removed of [{ maxWrites: '1' }, { maxWrites: '5' }, { allowWrites: 'true' }]) {
        expect(normalizeProviderConfig(provider, { ...base, ...removed })).toMatchObject({
          ok: false,
          code: 'invalid_config',
        });
      }
    },
  );

  test('mints a token before discovery and sends it to the MCP endpoint', async () => {
    const provider = getIntegrationProvider('mcp_oauth')!;
    const mcp = mcpDiscoveryFetch();
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === TOKEN_URL) {
        return jsonResponse({
          access_token: 'oauth-access-token',
          token_type: 'Bearer',
          expires_in: 300,
        });
      }
      return mcp(input, init);
    });

    const result = await provider.testConnection({
      config: {
        url: MCP_URL,
        tokenUrl: TOKEN_URL,
        clientId: 'highlite-client',
        clientAuthMethod: 'basic',
        scope: 'mcp:tools',
        resource: MCP_URL,
        permission: 'admin',
      },
      secrets: { clientSecret: 'oauth-client-secret' },
      fetch: fetchMock,
    });

    expect(result).toEqual({
      ok: true,
      message: 'Credential accepted. 3 tools available.',
    });
    const initialize = mcp.mock.calls.find(([, init]) => {
      if (typeof init?.body !== 'string') return false;
      return (JSON.parse(init.body) as { method?: string }).method === 'initialize';
    });
    expect(new Headers(initialize?.[1]?.headers).get('authorization')).toBe(
      'Bearer oauth-access-token',
    );
    expect(JSON.stringify(result)).not.toContain('oauth-access-token');
    expect(JSON.stringify(result)).not.toContain('oauth-client-secret');
  });
});

describe('Jira Cloud connection test', () => {
  const provider = getIntegrationProvider('jira')!;
  const config = { siteUrl: JIRA_URL };
  const secrets = { email: JIRA_EMAIL, apiKey: SECRET };

  test('checks the account with a single read-only request and does not return profile data', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ accountId: 'test-account', emailAddress: JIRA_EMAIL }),
    );
    const result = await provider.testConnection({ config, secrets, fetch: fetchMock });

    expect(result).toEqual({ ok: true, message: 'Credential accepted.' });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${JIRA_URL}/rest/api/3/myself`, {
      method: 'GET',
      redirect: 'error',
      headers: {
        accept: 'application/json',
        authorization: `Basic ${btoa(`${JIRA_EMAIL}:${SECRET}`)}`,
      },
      signal: expect.any(AbortSignal),
    });
  });

  test.each([
    '',
    'http://team.atlassian.net',
    'https://127.0.0.1',
    'https://jira.example.test',
    'https://atlassian.net',
    'https://nested.team.atlassian.net',
    'https://team.atlassian.net.example.test',
    'https://team.atlassian.net:443',
    'https://team.atlassian.net/browse/TEST-1',
    'https://team.atlassian.net/?',
    'https://team.atlassian.net/#',
    'https://user:password@team.atlassian.net',
  ])('sends no credential for an unsupported site (%s)', async (siteUrl) => {
    const fetchMock = vi.fn<typeof fetch>();
    const result = await provider.testConnection({
      config: { siteUrl },
      secrets,
      fetch: fetchMock,
    });
    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    { apiKey: SECRET },
    { email: JIRA_EMAIL },
    { email: 'user:part@example.test', apiKey: SECRET },
    { email: JIRA_EMAIL, apiKey: 'invalid\nvalue' },
  ] as Record<string, string>[])(
    'does not send incomplete or malformed credentials',
    async (input) => {
      const fetchMock = vi.fn<typeof fetch>();
      const result = await provider.testConnection({ config, secrets: input, fetch: fetchMock });
      expect(result).toMatchObject({ ok: false, code: 'credential_rejected' });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test.each([
    [302, 'provider_unavailable'],
    [401, 'credential_rejected'],
    [403, 'credential_rejected'],
    [429, 'rate_limited'],
    [500, 'provider_unavailable'],
  ])('maps Jira HTTP %i without including response content', async (status, code) => {
    const result = await provider.testConnection({
      config,
      secrets,
      fetch: vi.fn(async () => new Response(`${JIRA_EMAIL} ${SECRET}`, { status })),
    });
    expect(result).toMatchObject({ ok: false, code });
    expect(result.message).not.toContain(JIRA_EMAIL);
    expect(result.message).not.toContain(SECRET);
  });

  test.each(['<html>Sign in</html>', '{}', '{"accountId":""}', ' '.repeat(65_537)])(
    'rejects an unexpected or oversized success response',
    async (body) => {
      const result = await provider.testConnection({
        config,
        secrets,
        fetch: vi.fn(async () => new Response(body)),
      });
      expect(result).toMatchObject({ ok: false, code: 'invalid_response' });
    },
  );
});

const RECORDING = 'User opened Settings, changed a preference, reloaded, and it reverted.';
const SCHEMA =
  '{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"]}';
const AI_CONFIG = { defaultModel: 'test-model' } as const;

function aiInput(overrides: Record<string, unknown> = {}) {
  return {
    config: { ...AI_CONFIG },
    secrets: { apiKey: SECRET },
    fetch: vi.fn<typeof fetch>(),
    prompt: 'Summarize the recorded problem.',
    outputSchema: SCHEMA,
    recordingText: RECORDING,
    ...overrides,
  };
}

describe('workflow text generation adapters', () => {
  test('advertises one-shot generation only on AI providers', () => {
    expect(getIntegrationProvider('openai')!.generateWorkflowText).toBeTypeOf('function');
    expect(getIntegrationProvider('anthropic')!.generateWorkflowText).toBeTypeOf('function');
    expect(getIntegrationProvider('jira')!.generateWorkflowText).toBeUndefined();
    expect(getIntegrationProvider('openai')!.executeJiraWorkflow).toBeUndefined();
    expect(getIntegrationProvider('jira')!.executeJiraWorkflow).toBeTypeOf('function');
  });

  test('sends one bounded OpenAI request with the recording as separate data', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        choices: [{ finish_reason: 'stop', message: { content: '{"summary":"Saved"}' } }],
      }),
    );
    const result = await getIntegrationProvider('openai')!.generateWorkflowText!({
      ...aiInput(),
      config: { ...AI_CONFIG, organization: 'org_test' },
      fetch: fetchMock,
    });

    expect(result).toBe('{"summary":"Saved"}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(headers['openai-organization']).toBe('org_test');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      store: boolean;
      max_completion_tokens: number;
      tools?: unknown;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('test-model');
    expect(body.store).toBe(false);
    expect(body.tools).toBeUndefined();
    expect(body.max_completion_tokens).toBeGreaterThan(0);
    expect(body.messages[0]!.role).toBe('system');
    expect(body.messages[0]!.content).toContain('Summarize the recorded problem.');
    expect(body.messages[0]!.content).toContain(SCHEMA);
    expect(body.messages[0]!.content).not.toContain(RECORDING);
    expect(body.messages[1]).toEqual({ role: 'user', content: RECORDING });
  });

  test('returns null instead of partial or unverified OpenAI output', async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => new Response('denied', { status: 401 }),
      async () => new Response('{'.repeat(32), { status: 200 }),
      async () =>
        jsonResponse({ choices: [{ finish_reason: 'length', message: { content: '{"s":' } }] }),
      async () => jsonResponse({ choices: [] }),
      async () => jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: '' } }] }),
      async () => jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: 5 } }] }),
      async () => new Response('x'.repeat(65_537), { status: 200 }),
      async () => {
        throw new Error('network');
      },
    ];

    for (const responder of cases) {
      const result = await getIntegrationProvider('openai')!.generateWorkflowText!({
        ...aiInput(),
        fetch: vi.fn(responder) as unknown as typeof fetch,
      });
      expect(result).toBeNull();
    }
  });

  test('sends one bounded Anthropic request and joins only text blocks', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        stop_reason: 'end_turn',
        content: [
          { type: 'thinking', thinking: 'internal' },
          { type: 'text', text: '{"summary":' },
          { type: 'text', text: '"Saved"}' },
        ],
      }),
    );
    const result = await getIntegrationProvider('anthropic')!.generateWorkflowText!({
      ...aiInput(),
      fetch: fetchMock,
    });

    expect(result).toBe('{"summary":"Saved"}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(SECRET);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      max_tokens: number;
      system: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('test-model');
    expect(body.max_tokens).toBeGreaterThan(0);
    expect(body.system).toContain(SCHEMA);
    expect(body.system).not.toContain(RECORDING);
    expect(body.messages).toEqual([{ role: 'user', content: RECORDING }]);
  });

  test('returns null instead of partial or unverified Anthropic output', async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => new Response('denied', { status: 403 }),
      async () =>
        jsonResponse({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"s"' }] }),
      async () => jsonResponse({ stop_reason: 'end_turn', content: [] }),
      async () => jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'thinking' }] }),
      async () => new Response('not json', { status: 200 }),
      async () => {
        throw new Error('network');
      },
    ];

    for (const responder of cases) {
      const result = await getIntegrationProvider('anthropic')!.generateWorkflowText!({
        ...aiInput(),
        fetch: vi.fn(responder) as unknown as typeof fetch,
      });
      expect(result).toBeNull();
    }
  });
});

describe('Jira workflow execution adapter', () => {
  const provider = getIntegrationProvider('jira')!;
  const config = { siteUrl: JIRA_URL };
  const secrets = { email: JIRA_EMAIL, apiKey: SECRET };
  const transition = {
    action: 'Change status' as const,
    issueKey: 'EXAMPLE-42',
    transitionId: '31',
  };

  test('creates one ticket with a plain ADF description and returns its key', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ id: '10001', key: 'EXAMPLE-42' }, 201),
    );
    const result = await provider.executeJiraWorkflow!({
      config,
      secrets,
      fetch: fetchMock,
      operation: {
        action: 'Create a new ticket',
        projectKey: 'EXAMPLE',
        issueType: 'Bug',
        summary: 'Settings are not saved',
        description: 'First line\nSecond line',
      },
    });

    expect(result).toEqual({ status: 'succeeded', issueKey: 'EXAMPLE-42' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${JIRA_URL}/rest/api/3/issue`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Basic ${btoa(`${JIRA_EMAIL}:${SECRET}`)}`);
    expect(headers.accept).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
    const body = JSON.parse(String(init.body)) as { fields: Record<string, unknown> };
    expect(body.fields).toEqual({
      project: { key: 'EXAMPLE' },
      issuetype: { name: 'Bug' },
      summary: 'Settings are not saved',
      description: {
        type: 'doc',
        version: 1,
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'First line' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Second line' }] },
        ],
      },
    });
  });

  test('omits an absent description and performs one configured transition', async () => {
    const createFetch = vi.fn<typeof fetch>(async () => jsonResponse({ key: 'EXAMPLE-43' }, 201));
    await provider.executeJiraWorkflow!({
      config,
      secrets,
      fetch: createFetch,
      operation: {
        action: 'Create a new ticket',
        projectKey: 'EXAMPLE',
        issueType: 'Bug',
        summary: 'No description',
      },
    });
    const [, createInit] = createFetch.mock.calls[0] as unknown as [string, RequestInit];
    const createBody = JSON.parse(String(createInit.body)) as { fields: Record<string, unknown> };
    expect(createBody.fields.description).toBeUndefined();

    const transitionFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const result = await provider.executeJiraWorkflow!({
      config,
      secrets,
      fetch: transitionFetch,
      operation: transition,
    });
    expect(result).toEqual({ status: 'succeeded', issueKey: 'EXAMPLE-42' });
    const [url, init] = transitionFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${JIRA_URL}/rest/api/3/issue/EXAMPLE-42/transitions`);
    expect(JSON.parse(String(init.body))).toEqual({ transition: { id: '31' } });
  });

  test.each([
    [400, 'failed'],
    [401, 'failed'],
    [403, 'failed'],
    [404, 'failed'],
    [409, 'failed'],
    [429, 'failed'],
    [408, 'uncertain'],
    [500, 'uncertain'],
    [503, 'uncertain'],
  ] as const)('classifies Jira HTTP %i as %s', async (status, expected) => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(`upstream says ${SECRET}`, { status }),
    );
    const result = await provider.executeJiraWorkflow!({
      config,
      secrets,
      fetch: fetchMock,
      operation: transition,
    });
    expect(result).toEqual({ status: expected });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('reports an unknown outcome once and never retries', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error(`timeout ${SECRET}`);
    });
    const result = await provider.executeJiraWorkflow!({
      config,
      secrets,
      fetch: fetchMock,
      operation: transition,
    });
    expect(result).toEqual({ status: 'uncertain' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test.each(['{}', 'not json', '{"key":"not a key"}', 'x'.repeat(65_537)])(
    'treats a create response without a usable key as uncertain (%s)',
    async (body) => {
      const fetchMock = vi.fn<typeof fetch>(async () => new Response(body, { status: 201 }));
      const result = await provider.executeJiraWorkflow!({
        config,
        secrets,
        fetch: fetchMock,
        operation: {
          action: 'Create a new ticket',
          projectKey: 'EXAMPLE',
          issueType: 'Bug',
          summary: 'Settings are not saved',
        },
      });
      expect(result).toEqual({ status: 'uncertain' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  test('sends nothing for invalid credentials, site, or operation', async () => {
    const fetchMock = vi.fn<typeof fetch>();

    const invalid: Array<Parameters<NonNullable<typeof provider.executeJiraWorkflow>>[0]> = [
      {
        config: { siteUrl: 'https://jira.example.test' },
        secrets,
        fetch: fetchMock,
        operation: transition,
      },
      { config, secrets: { email: JIRA_EMAIL }, fetch: fetchMock, operation: transition },
      {
        config,
        secrets: { email: 'not-an-email', apiKey: SECRET },
        fetch: fetchMock,
        operation: transition,
      },
      {
        config,
        secrets,
        fetch: fetchMock,
        operation: { action: 'Change status', issueKey: 'not a key', transitionId: '31' },
      },
      {
        config,
        secrets,
        fetch: fetchMock,
        operation: { action: 'Change status', issueKey: 'EXAMPLE-42', transitionId: 'x' },
      },
      {
        config,
        secrets,
        fetch: fetchMock,
        operation: {
          action: 'Create a new ticket',
          projectKey: 'example',
          issueType: 'Bug',
          summary: 'Settings are not saved',
        },
      },
    ];

    for (const input of invalid) {
      expect(await provider.executeJiraWorkflow!(input)).toEqual({ status: 'failed' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
