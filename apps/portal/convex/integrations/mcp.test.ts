import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  MCP_CUSTOM_PROVIDER_ID,
  MCP_LIMITS,
  MCP_OAUTH_PROVIDER_ID,
  MCP_SERVERS_ENV,
  getMcpServer,
  listMcpServers,
  mcpTargetFor,
  openMcpForAutomation,
  testMcpServer,
} from './mcp';

const TOKEN = 'reviewed-bearer-token';
const ENDPOINT = 'https://mcp.example.test/mcp';
const SESSION = 'session-reviewed';

const SERVER = {
  id: 'reviewed',
  label: 'Reviewed tools',
  url: ENDPOINT,
  tools: [
    { name: 'lookup', mode: 'read' },
    { name: 'create_note', mode: 'automatic' },
  ],
};

function setAllowlist(servers: unknown = [SERVER]) {
  process.env[MCP_SERVERS_ENV] = JSON.stringify(servers);
}

function jsonResponse(payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function rpcResult(id: unknown, result: unknown, headers: Record<string, string> = {}): Response {
  return jsonResponse({ jsonrpc: '2.0', id, result }, headers);
}

function initializeResponse(id: unknown, protocolVersion = '2025-06-18'): Response {
  return rpcResult(
    id,
    {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'reviewed', version: '1.0.0' },
    },
    { 'mcp-session-id': SESSION },
  );
}

function rpcBody(init: RequestInit | undefined): {
  id?: unknown;
  method?: string;
  params?: { cursor?: unknown };
} {
  return typeof init?.body === 'string'
    ? (JSON.parse(init.body) as { id?: unknown; method?: string; params?: { cursor?: unknown } })
    : {};
}

function methods(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>): string[] {
  return fetchMock.mock.calls.map(([, init]) =>
    typeof init?.body === 'string'
      ? ((JSON.parse(init.body) as { method?: string }).method ?? init?.method)
      : init?.method,
  ) as string[];
}

function header(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function happyTransport(
  tools: unknown[] = [
    {
      name: 'lookup',
      description: 'Look something up',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'create_note',
      description: 'Create a note',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: 'not_reviewed',
      description: 'Not exposed',
      inputSchema: { type: 'object' },
      annotations: { destructiveHint: true },
    },
  ],
) {
  return vi.fn<typeof fetch>(async (_input, init) => {
    const body = rpcBody(init);
    if (body.method === 'initialize') return initializeResponse(body.id);
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.method === 'tools/list') return rpcResult(body.id, { tools });
    if (body.method === 'tools/call') {
      return rpcResult(body.id, {
        content: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' },
        ],
      });
    }
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`Unexpected MCP request ${String(body.method)}`);
  });
}

function pagedToolsTransport(pages: Record<string, { tools: unknown[]; nextCursor?: unknown }>) {
  return vi.fn<typeof fetch>(async (_input, init) => {
    const body = rpcBody(init);
    if (body.method === 'initialize') return initializeResponse(body.id);
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.method === 'tools/list') {
      const cursor = typeof body.params?.cursor === 'string' ? body.params.cursor : '';
      const page = pages[cursor];
      if (page === undefined) throw new Error(`Unexpected cursor ${cursor}`);
      return rpcResult(body.id, page);
    }
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`Unexpected MCP request ${String(body.method)}`);
  });
}

function listParams(
  fetchMock: ReturnType<typeof vi.fn<typeof fetch>>,
): Array<{ cursor?: unknown }> {
  return fetchMock.mock.calls
    .map(([, init]) => rpcBody(init))
    .filter((body) => body.method === 'tools/list')
    .map((body) => body.params ?? {});
}

afterEach(() => {
  delete process.env[MCP_SERVERS_ENV];
});

describe('MCP operator allowlist', () => {
  test('parses only the exact reviewed shape and resolves stable provider ids', () => {
    setAllowlist();
    expect(listMcpServers()).toEqual([
      {
        id: 'reviewed',
        label: 'Reviewed tools',
        url: ENDPOINT,
        tools: [
          { name: 'lookup', mode: 'read' },
          { name: 'create_note', mode: 'automatic' },
        ],
      },
    ]);
    expect(getMcpServer('mcp_reviewed')).not.toBeNull();
    expect(getMcpServer('reviewed')).toBeNull();
    expect(getMcpServer('mcp_missing')).toBeNull();
    expect(getMcpServer('mcp_')).toBeNull();
  });

  test('pins an optional reviewed issue action to one automatic catalog tool', () => {
    const server = {
      ...SERVER,
      issueAction: { destination: 'acme/issues', tool: 'create_note' },
    };
    setAllowlist([server]);
    expect(listMcpServers()).toEqual([server]);
    expect(mcpTargetFor('mcp_reviewed', {})).toMatchObject({
      tools: SERVER.tools,
      issueAction: { destination: 'acme/issues', tool: 'create_note' },
    });
  });

  test.each([
    ['unknown tool', { destination: 'acme/issues', tool: 'missing' }],
    ['read-only tool', { destination: 'acme/issues', tool: 'lookup' }],
    ['extra key', { destination: 'acme/issues', tool: 'create_note', mode: 'automatic' }],
    ['blank destination', { destination: '   ', tool: 'create_note' }],
    ['untrimmed destination', { destination: ' acme/issues', tool: 'create_note' }],
    ['control destination', { destination: 'acme/\u0000issues', tool: 'create_note' }],
    ['long destination', { destination: `d${'x'.repeat(200)}`, tool: 'create_note' }],
    ['invalid tool shape', { destination: 'acme/issues', tool: 'create note' }],
  ])('fails the allowlist closed for an invalid issue action (%s)', (_label, issueAction) => {
    setAllowlist([{ ...SERVER, issueAction }]);
    expect(listMcpServers()).toEqual([]);
  });

  test.each([
    ['not json', 'not json'],
    ['not an array', { id: 'reviewed' }],
    ['duplicate ids', [SERVER, SERVER]],
    ['plain HTTP', [{ ...SERVER, url: 'http://mcp.example.test/mcp' }]],
    ['loopback IPv4', [{ ...SERVER, url: 'https://127.0.0.1/mcp' }]],
    ['private IPv4', [{ ...SERVER, url: 'https://10.0.0.8/mcp' }]],
    ['loopback IPv6', [{ ...SERVER, url: 'https://[::1]/mcp' }]],
    ['localhost', [{ ...SERVER, url: 'https://localhost/mcp' }]],
    ['internal host', [{ ...SERVER, url: 'https://mcp.internal/mcp' }]],
    ['single-label host', [{ ...SERVER, url: 'https://mcp/mcp' }]],
    ['credentials', [{ ...SERVER, url: 'https://user:pass@mcp.example.test/mcp' }]],
    ['query', [{ ...SERVER, url: 'https://mcp.example.test/mcp?debug=1' }]],
    ['fragment', [{ ...SERVER, url: 'https://mcp.example.test/mcp#fragment' }]],
    ['non-default port', [{ ...SERVER, url: 'https://mcp.example.test:8443/mcp' }]],
    ['extra server key', [{ ...SERVER, extra: true }]],
    ['missing tools', [{ id: 'reviewed', label: 'Reviewed', url: ENDPOINT }]],
    ['unknown tool mode', [{ ...SERVER, tools: [{ name: 'lookup', mode: 'write' }] }]],
    [
      'duplicate tool names',
      [
        {
          ...SERVER,
          tools: [
            { name: 'lookup', mode: 'read' },
            { name: 'lookup', mode: 'automatic' },
          ],
        },
      ],
    ],
    ['invalid tool name', [{ ...SERVER, tools: [{ name: 'look up', mode: 'read' }] }]],
  ])('fails the whole allowlist closed for %s', (_label, input) => {
    if (typeof input === 'string') {
      process.env[MCP_SERVERS_ENV] = input;
    } else {
      setAllowlist(input);
    }
    expect(listMcpServers()).toEqual([]);
  });

  test('fails closed when one entry in a multi-server list is invalid', () => {
    setAllowlist([SERVER, { ...SERVER, id: 'other', url: 'https://127.0.0.1/mcp' }]);
    expect(listMcpServers()).toEqual([]);
  });
});

describe('MCP Streamable HTTP automation', () => {
  test('negotiates, filters to pinned allowlisted tools, and calls once without retry', async () => {
    setAllowlist();
    const fetchMock = happyTransport();

    const session = await openMcpForAutomation({
      providerId: 'mcp_reviewed',
      config: {},
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });

    expect(session).not.toBeNull();
    expect(session?.tools).toEqual([
      {
        name: 'lookup',
        description: 'Look something up',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        mode: 'read',
      },
      {
        name: 'create_note',
        description: 'Create a note',
        inputSchema: { type: 'object' },
        mode: 'write',
      },
    ]);
    expect(session?.tools.map((tool) => tool.name)).not.toContain('not_reviewed');

    expect(await session!.call('lookup', { q: 'test' })).toEqual({
      ok: true,
      text: 'first\nsecond',
    });
    expect(methods(fetchMock)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/call',
    ]);

    const listInit = fetchMock.mock.calls[2]![1] as RequestInit;
    expect(listInit.method).toBe('POST');
    expect(listInit.redirect).toBe('error');
    expect(header(listInit, 'authorization')).toBe(`Bearer ${TOKEN}`);
    expect(header(listInit, 'mcp-session-id')).toBe(SESSION);
    expect(header(listInit, 'mcp-protocol-version')).toBe('2025-06-18');

    expect(await session!.call('not_reviewed', {})).toEqual({ ok: false, uncertain: false });
    expect(methods(fetchMock)).toHaveLength(4);
  });

  test('accepts a bounded SSE response for discovery and tool output', async () => {
    setAllowlist();
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method === 'initialize') return initializeResponse(body.id);
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'tools/list') {
        const payload = {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              {
                name: 'lookup',
                description: 'Look something up',
                inputSchema: { type: 'object' },
              },
            ],
          },
        };
        return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      if (body.method === 'tools/call') {
        const payload = {
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: 'streamed result' }] },
        };
        return new Response(`: keepalive\nevent: message\ndata: ${JSON.stringify(payload)}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      throw new Error('Unexpected request');
    });

    const session = await openMcpForAutomation({
      providerId: 'mcp_reviewed',
      config: {},
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });
    expect(session?.tools.map((tool) => tool.name)).toEqual(['lookup']);
    expect(await session!.call('lookup', {})).toEqual({ ok: true, text: 'streamed result' });
  });

  test('rejects redirects and never opens the server-initiated GET stream', async () => {
    setAllowlist();

    const redirectMock = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example.test/mcp' },
        }),
    );
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: redirectMock,
      }),
    ).toBeNull();
    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect((redirectMock.mock.calls[0]![1] as RequestInit).redirect).toBe('error');

    const fetchMock = happyTransport();
    const session = await openMcpForAutomation({
      providerId: 'mcp_reviewed',
      config: {},
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });
    expect(session).not.toBeNull();
    expect(methods(fetchMock)).not.toContain('GET');
  });

  test('bounds a streamed response body even when no length is declared', async () => {
    setAllowlist();
    const chunk = new Uint8Array(64 * 1024).fill(0x78);
    const oversized = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method !== 'initialize') throw new Error('Unexpected request');
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let index = 0; index < 9; index += 1) controller.enqueue(chunk);
            controller.close();
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: oversized,
      }),
    ).toBeNull();
  });

  test('never retries an auth rejection or step-up challenge', async () => {
    setAllowlist();

    const unauthorized = vi.fn<typeof fetch>(async () => new Response('denied', { status: 401 }));
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: unauthorized,
      }),
    ).toBeNull();
    expect(unauthorized).toHaveBeenCalledTimes(1);

    const stepUp = vi.fn<typeof fetch>(
      async () =>
        new Response('forbidden', {
          status: 403,
          headers: {
            'www-authenticate': 'Bearer error="insufficient_scope", scope="tools.write"',
          },
        }),
    );
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: stepUp,
      }),
    ).toBeNull();
    expect(stepUp).toHaveBeenCalledTimes(1);
    expect(
      await testMcpServer({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: vi.fn<typeof fetch>(async () => new Response('denied', { status: 403 })),
      }),
    ).toEqual({ ok: false, code: 'credential_rejected' });
  });

  test('returns null for an error result, unsupported version, or changed session', async () => {
    setAllowlist();

    const rpcError = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method === 'initialize') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: body.id,
          error: { code: -32000, message: 'failed' },
        });
      }
      throw new Error('Unexpected request');
    });
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: rpcError,
      }),
    ).toBeNull();

    const badVersion = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method === 'initialize') return initializeResponse(body.id, '1999-01-01');
      throw new Error('Unexpected request');
    });
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: badVersion,
      }),
    ).toBeNull();

    const changedSession = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method === 'initialize') return initializeResponse(body.id);
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'tools/list') {
        return rpcResult(body.id, { tools: [] }, { 'mcp-session-id': 'different-session' });
      }
      throw new Error('Unexpected request');
    });
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: changedSession,
      }),
    ).toBeNull();
  });

  test('returns null for a rejected credential, network failure, or oversized discovery', async () => {
    setAllowlist();
    const rejected = vi.fn<typeof fetch>(async () => new Response('denied', { status: 401 }));
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: rejected,
      }),
    ).toBeNull();

    const network = vi.fn<typeof fetch>(async () => {
      throw new Error('network');
    });
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: network,
      }),
    ).toBeNull();

    const oversized = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method === 'initialize') return initializeResponse(body.id);
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'tools/list') {
        return new Response('x'.repeat(524_289), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error('Unexpected request');
    });
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: oversized,
      }),
    ).toBeNull();
  });

  test('classifies tool-call failures without retrying', async () => {
    setAllowlist();

    async function runCall(responder: (id: unknown) => Promise<Response>) {
      const fetchMock = happyTransport();
      fetchMock.mockImplementation(async (_input, init) => {
        const body = rpcBody(init);
        if (body.method === 'initialize') return initializeResponse(body.id);
        if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
        if (body.method === 'tools/list') {
          return rpcResult(body.id, {
            tools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
          });
        }
        if (body.method === 'tools/call') return await responder(body.id);
        throw new Error('Unexpected request');
      });
      const session = await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: { token: TOKEN },
        fetch: fetchMock,
      });
      const result = await session!.call('lookup', {});
      expect(methods(fetchMock).filter((method) => method === 'tools/call')).toHaveLength(1);
      return result;
    }

    expect(
      await runCall(async () => {
        throw new Error('lost response');
      }),
    ).toEqual({ ok: false, uncertain: true });
    expect(await runCall(async () => new Response('denied', { status: 401 }))).toEqual({
      ok: false,
      uncertain: false,
    });
    expect(await runCall(async (id) => rpcResult(id, { isError: true, content: [] }))).toEqual({
      ok: false,
      uncertain: false,
    });
    expect(
      await runCall(async (id) =>
        jsonResponse({ jsonrpc: '2.0', id, error: { code: -32000, message: 'failed' } }),
      ),
    ).toEqual({ ok: false, uncertain: true });
    expect(
      await runCall(async (id) =>
        rpcResult(id, {
          content: [{ type: 'text', text: 'x'.repeat(65_537) }],
        }),
      ),
    ).toEqual({ ok: false, uncertain: true });
  });

  test('rejects unknown tools and invalid arguments without a request', async () => {
    setAllowlist();
    const fetchMock = happyTransport();
    const session = await openMcpForAutomation({
      providerId: 'mcp_reviewed',
      config: {},
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });

    expect(await session!.call('not_reviewed', {})).toEqual({ ok: false, uncertain: false });
    expect(await session!.call('lookup', [] as unknown as Record<string, unknown>)).toEqual({
      ok: false,
      uncertain: false,
    });
    expect(
      await session!.call('lookup', { text: 'x'.repeat(MCP_LIMITS.requestBytes + 1) }),
    ).toEqual({ ok: false, uncertain: false });
    expect(methods(fetchMock)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
  });

  test('requires the live allowlist and a valid bearer token', async () => {
    setAllowlist();
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_missing',
        config: {},
        secrets: { token: TOKEN },
        fetch: happyTransport(),
      }),
    ).toBeNull();

    const noToken = vi.fn<typeof fetch>();
    expect(
      await openMcpForAutomation({
        providerId: 'mcp_reviewed',
        config: {},
        secrets: {},
        fetch: noToken,
      }),
    ).toBeNull();
    expect(noToken).not.toHaveBeenCalled();
  });
});

describe('MCP discovery probe', () => {
  test('counts only reviewed tools, then closes the session', async () => {
    setAllowlist();
    const fetchMock = happyTransport();

    const result = await testMcpServer({
      providerId: 'mcp_reviewed',
      config: {},
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });

    expect(result).toEqual({ ok: true, toolCount: 2 });
    expect(methods(fetchMock)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'DELETE',
    ]);
    expect(methods(fetchMock)).not.toContain('tools/call');
  });

  test('maps a rejected credential without exposing upstream text', async () => {
    setAllowlist();
    const result = await testMcpServer({
      providerId: 'mcp_reviewed',
      config: {},
      secrets: { token: TOKEN },
      fetch: vi.fn<typeof fetch>(async () => new Response(`denied ${TOKEN}`, { status: 403 })),
    });
    expect(result).toEqual({ ok: false, code: 'credential_rejected' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

describe('workspace-supplied MCP endpoint', () => {
  const CUSTOM_URL = 'https://mcp.example.test/custom';

  test('opens the exact HTTPS endpoint and exposes only tools the server marks read-only', async () => {
    const fetchMock = happyTransport();
    const session = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL },
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });

    expect(session?.tools.map(({ name, mode }) => ({ name, mode }))).toEqual([
      { name: 'lookup', mode: 'read' },
    ]);
    expect(await session!.call('lookup', { q: 'test' })).toEqual({
      ok: true,
      text: 'first\nsecond',
    });
    expect(String(fetchMock.mock.calls[0]![0])).toBe(CUSTOM_URL);
    const callInit = fetchMock.mock.calls[3]![1] as RequestInit;
    expect(callInit.redirect).toBe('error');
    expect(header(callInit, 'authorization')).toBe(`Bearer ${TOKEN}`);
  });

  test('legacy stored write and allowWrites hide destructive tools while Full access exposes them', async () => {
    const expectedWriteTools = [
      { name: 'lookup', mode: 'read' },
      { name: 'create_note', mode: 'write' },
    ];
    const legacyWrite = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, permission: 'write', maxWrites: '3' },
      secrets: { token: TOKEN },
      fetch: happyTransport(),
    });
    expect(legacyWrite?.tools.map(({ name, mode }) => ({ name, mode }))).toEqual(
      expectedWriteTools,
    );

    const legacyAllowWrites = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, allowWrites: 'true' },
      secrets: { token: TOKEN },
      fetch: happyTransport(),
    });
    expect(legacyAllowWrites?.tools.map(({ name, mode }) => ({ name, mode }))).toEqual(
      expectedWriteTools,
    );

    const admin = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, permission: 'admin' },
      secrets: { token: TOKEN },
      fetch: happyTransport(),
    });
    expect(admin?.tools.map(({ name, mode }) => ({ name, mode }))).toEqual([
      { name: 'lookup', mode: 'read' },
      { name: 'create_note', mode: 'write' },
      { name: 'not_reviewed', mode: 'destructive' },
    ]);
  });

  test('resolves workspace MCP targets without a change limit', () => {
    expect(mcpTargetFor(MCP_CUSTOM_PROVIDER_ID, { url: CUSTOM_URL })).toEqual({
      url: CUSTOM_URL,
      tools: null,
      permission: 'read',
    });
    expect(
      mcpTargetFor(MCP_CUSTOM_PROVIDER_ID, {
        url: CUSTOM_URL,
        permission: 'admin',
        maxWrites: '5',
      }),
    ).toEqual({
      url: CUSTOM_URL,
      tools: null,
      permission: 'admin',
    });
    expect(mcpTargetFor(MCP_CUSTOM_PROVIDER_ID, { url: CUSTOM_URL, permission: 'write' })).toEqual({
      url: CUSTOM_URL,
      tools: null,
      permission: 'write',
    });
    expect(mcpTargetFor(MCP_CUSTOM_PROVIDER_ID, { url: CUSTOM_URL, allowWrites: 'true' })).toEqual({
      url: CUSTOM_URL,
      tools: null,
      permission: 'write',
    });
    expect(
      mcpTargetFor(MCP_OAUTH_PROVIDER_ID, {
        url: CUSTOM_URL,
        permission: 'admin',
        maxWrites: '10',
      }),
    ).toEqual({
      url: CUSTOM_URL,
      tools: null,
      permission: 'admin',
    });
    expect(mcpTargetFor(MCP_CUSTOM_PROVIDER_ID, {})).toBeNull();
    expect(mcpTargetFor('mcp_missing', {})).toBeNull();
  });

  test('revalidates the custom URL and mode before every call', async () => {
    const config: Record<string, string> = { url: CUSTOM_URL };
    const fetchMock = happyTransport();
    const session = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config,
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });

    config.url = 'https://mcp.example.test/other';
    expect(await session!.call('lookup', {})).toEqual({ ok: false, uncertain: false });

    config.url = CUSTOM_URL;
    config.permission = 'write';
    expect(await session!.call('lookup', {})).toEqual({ ok: false, uncertain: false });
    expect(methods(fetchMock)).not.toContain('tools/call');
  });

  test.each([
    ['missing url', {}],
    ['plain HTTP', { url: 'http://mcp.example.test/mcp' }],
    ['private host', { url: 'https://10.0.0.8/mcp' }],
    ['loopback host', { url: 'https://127.0.0.1/mcp' }],
    ['query string', { url: 'https://mcp.example.test/mcp?debug=1' }],
    ['credentials', { url: 'https://user:pass@mcp.example.test/mcp' }],
    ['fragment', { url: 'https://mcp.example.test/mcp#fragment' }],
  ])('fails closed for a %s', async (_label, config) => {
    const fetchMock = vi.fn<typeof fetch>();
    expect(
      await openMcpForAutomation({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config,
        secrets: { token: TOKEN },
        fetch: fetchMock,
      }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('discovers beyond 20 tools without silent truncation, skipping duplicates and invalid entries', async () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      name: `tool_${index}`,
      inputSchema: { type: 'object' },
    }));
    const session = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, permission: 'admin' },
      secrets: { token: TOKEN },
      fetch: happyTransport([
        { name: 'lookup', inputSchema: { type: 'object' } },
        { name: 'lookup', inputSchema: { type: 'object' } },
        { name: 'bad name', inputSchema: { type: 'object' } },
        { name: 'bad_schema', inputSchema: 'not-a-schema' },
        ...many,
      ]),
    });
    expect(session?.tools).toHaveLength(26);
    expect(session?.tools.map(({ name }) => name).slice(0, 2)).toEqual(['lookup', 'tool_0']);
    expect(session?.tools.map(({ name }) => name)).toContain('tool_24');
    expect(session?.tools.map(({ name }) => name)).not.toContain('bad_schema');
  });

  test('accepts tool schemas up to the 32 KiB transport bound and skips larger ones', async () => {
    const base = { type: 'object', description: '' };
    const padding =
      MCP_LIMITS.toolSchemaBytes - new TextEncoder().encode(JSON.stringify(base)).byteLength;
    const allowed = { ...base, description: 'x'.repeat(padding) };
    const tooLarge = { ...base, description: 'x'.repeat(padding + 1) };
    expect(new TextEncoder().encode(JSON.stringify(allowed)).byteLength).toBe(
      MCP_LIMITS.toolSchemaBytes,
    );
    expect(new TextEncoder().encode(JSON.stringify(tooLarge)).byteLength).toBeGreaterThan(
      MCP_LIMITS.toolSchemaBytes,
    );
    const session = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, permission: 'admin' },
      secrets: { token: TOKEN },
      fetch: happyTransport([
        { name: 'large_ok', inputSchema: allowed },
        { name: 'too_large', inputSchema: tooLarge },
      ]),
    });
    expect(session?.tools.map(({ name }) => name)).toEqual(['large_ok']);
    expect(session?.tools[0]?.inputSchema).toEqual(allowed);
  });

  test('follows tools/list pages and exposes a catalog over 20 tools', async () => {
    const first = Array.from({ length: 20 }, (_, index) => ({
      name: `first_${index}`,
      inputSchema: { type: 'object' },
    }));
    const second = Array.from({ length: 12 }, (_, index) => ({
      name: `second_${index}`,
      inputSchema: { type: 'object' },
    }));
    const pages = {
      '': { tools: first, nextCursor: 'page-2' },
      'page-2': { tools: second },
    };
    const fetchMock = pagedToolsTransport(pages);
    const session = await openMcpForAutomation({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, permission: 'admin' },
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });

    expect(session?.tools).toHaveLength(32);
    expect(session?.tools.map(({ name }) => name)).toEqual([
      ...first.map(({ name }) => name),
      ...second.map(({ name }) => name),
    ]);
    expect(listParams(fetchMock)).toEqual([{}, { cursor: 'page-2' }]);

    const probe = await testMcpServer({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL, permission: 'admin' },
      secrets: { token: TOKEN },
      fetch: pagedToolsTransport(pages),
    });
    expect(probe).toEqual({ ok: true, toolCount: 32 });
  });

  test('rejects a paginated catalog that exceeds the aggregate listed-tools bound', async () => {
    const pages = {
      '': {
        tools: Array.from({ length: 100 }, (_, index) => ({
          name: `first_${index}`,
          inputSchema: { type: 'object' },
        })),
        nextCursor: 'page-2',
      },
      'page-2': {
        tools: Array.from({ length: 101 }, (_, index) => ({
          name: `second_${index}`,
          inputSchema: { type: 'object' },
        })),
      },
    };
    const fetchMock = pagedToolsTransport(pages);
    expect(
      await openMcpForAutomation({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: { url: CUSTOM_URL, permission: 'admin' },
        secrets: { token: TOKEN },
        fetch: fetchMock,
      }),
    ).toBeNull();
    expect(listParams(fetchMock)).toEqual([{}, { cursor: 'page-2' }]);

    expect(
      await testMcpServer({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: { url: CUSTOM_URL, permission: 'admin' },
        secrets: { token: TOKEN },
        fetch: pagedToolsTransport(pages),
      }),
    ).toEqual({ ok: false, code: 'invalid_response' });
  });

  test('rejects malformed nextCursor values without following them', async () => {
    const malformed = [
      42,
      null,
      '',
      'bad\ncursor',
      'x'.repeat(MCP_LIMITS.listedToolCursorLength + 1),
    ];
    for (const nextCursor of malformed) {
      const fetchMock = pagedToolsTransport({
        '': { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }], nextCursor },
      });
      expect(
        await openMcpForAutomation({
          providerId: MCP_CUSTOM_PROVIDER_ID,
          config: { url: CUSTOM_URL, permission: 'admin' },
          secrets: { token: TOKEN },
          fetch: fetchMock,
        }),
      ).toBeNull();
      expect(listParams(fetchMock)).toEqual([{}]);
    }
  });

  test('rejects a repeated nextCursor instead of looping', async () => {
    const pages = {
      '': {
        tools: [{ name: 'lookup', inputSchema: { type: 'object' } }],
        nextCursor: 'repeat-me',
      },
      'repeat-me': {
        tools: [{ name: 'second', inputSchema: { type: 'object' } }],
        nextCursor: 'repeat-me',
      },
    };
    const fetchMock = pagedToolsTransport(pages);
    expect(
      await openMcpForAutomation({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: { url: CUSTOM_URL, permission: 'admin' },
        secrets: { token: TOKEN },
        fetch: fetchMock,
      }),
    ).toBeNull();
    expect(listParams(fetchMock)).toEqual([{}, { cursor: 'repeat-me' }]);

    expect(
      await testMcpServer({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: { url: CUSTOM_URL, permission: 'admin' },
        secrets: { token: TOKEN },
        fetch: pagedToolsTransport(pages),
      }),
    ).toEqual({ ok: false, code: 'invalid_response' });
  });

  test('stops following unique cursors at the page bound', async () => {
    let page = 0;
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = rpcBody(init);
      if (body.method === 'initialize') return initializeResponse(body.id);
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'tools/list') {
        page += 1;
        return rpcResult(body.id, { tools: [], nextCursor: `cursor-${page}` });
      }
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      throw new Error(`Unexpected MCP request ${String(body.method)}`);
    });
    expect(
      await openMcpForAutomation({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: { url: CUSTOM_URL, permission: 'admin' },
        secrets: { token: TOKEN },
        fetch: fetchMock,
      }),
    ).toBeNull();
    expect(listParams(fetchMock)).toHaveLength(MCP_LIMITS.listedToolPages);
  });

  test('counts only tools permitted by the read-only preset', async () => {
    const fetchMock = happyTransport();
    const result = await testMcpServer({
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: CUSTOM_URL },
      secrets: { token: TOKEN },
      fetch: fetchMock,
    });
    expect(result).toEqual({ ok: true, toolCount: 1 });
    expect(methods(fetchMock)).not.toContain('tools/call');
  });

  test('reports a typed failure for a missing endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    expect(
      await testMcpServer({
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: {},
        secrets: { token: TOKEN },
        fetch: fetchMock,
      }),
    ).toEqual({ ok: false, code: 'provider_unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
