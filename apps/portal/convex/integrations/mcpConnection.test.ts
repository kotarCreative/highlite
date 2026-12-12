import type { Id } from '../_generated/dataModel';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  integrationSecretAad,
  INTEGRATION_SECRET_KEY_ENV,
  loadIntegrationSecretKey,
} from './integrationSecrets';
import { MCP_CUSTOM_PROVIDER_ID, MCP_OAUTH_PROVIDER_ID } from './mcp';
import { withMcpConnection } from './mcpConnection';
import type { StoredMcpOAuthToken } from './mcpConnection';

const ORG_ID = 'org_mcp_lifecycle';
const CONNECTION_ID = 'integrations_mcp_lifecycle' as Id<'integrations'>;
const MCP_URL = 'https://mcp.example.test/oauth';
const TOKEN_URL = 'https://auth.example.test/oauth/token';
const OAUTH_CONFIG = {
  url: MCP_URL,
  tokenUrl: TOKEN_URL,
  clientId: 'highlite-client',
  clientAuthMethod: 'basic',
} as const;
const CLIENT_SECRET = 'client-secret-that-must-never-leak';
const BEARER = 'bearer-token-that-must-never-leak';

type Transport = ReturnType<typeof transport>;

function testKey(): string {
  const bytes = new Uint8Array(32);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 13 + 7) % 256;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function rpcBody(init: RequestInit | undefined): { id?: unknown; method?: string } {
  return typeof init?.body === 'string'
    ? (JSON.parse(init.body) as { id?: unknown; method?: string })
    : {};
}

function header(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function toolList() {
  return [
    {
      name: 'lookup',
      description: 'Look up a record',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    },
  ];
}

function transport(options: {
  token?: () => Response;
  tools?: () => unknown[];
  resultText?: string;
}) {
  const calls: Array<{ url: string; method?: string }> = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url });
    if (url === TOKEN_URL) {
      return options.token
        ? options.token()
        : Response.json({ access_token: 'ephemeral-token', token_type: 'Bearer', expires_in: 120 });
    }
    if (url !== MCP_URL) throw new Error(`Unexpected fetch ${url}`);
    const rpc = rpcBody(init);
    calls[calls.length - 1]!.method = rpc.method ?? init?.method;
    if (rpc.method === 'initialize') {
      return Response.json(
        {
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'service', version: '1.0.0' },
          },
        },
        { headers: { 'mcp-session-id': 'session' } },
      );
    }
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (rpc.method === 'tools/list') {
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { tools: options.tools ? options.tools() : toolList() },
      });
    }
    if (rpc.method === 'tools/call') {
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { content: [{ type: 'text', text: options.resultText ?? 'ok' }] },
      });
    }
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`Unexpected MCP method ${String(rpc.method)}`);
  });
  return { fetchMock, calls };
}

async function connection(
  providerId: string,
  config: Record<string, string>,
  secrets: Record<string, string>,
) {
  const key = await loadIntegrationSecretKey();
  if (!key) throw new Error('Test key missing');
  const secret = await encryptIntegrationSecret(
    key,
    JSON.stringify(secrets),
    integrationSecretAad(providerId, ORG_ID),
  );
  return { id: CONNECTION_ID, providerId, config, secret };
}

async function storedToken(plaintext: string, expiresAt: number): Promise<StoredMcpOAuthToken> {
  const key = await loadIntegrationSecretKey();
  if (!key) throw new Error('Test key missing');
  const encrypted = await encryptIntegrationSecret(
    key,
    plaintext,
    integrationSecretAad(MCP_OAUTH_PROVIDER_ID, ORG_ID),
  );
  return {
    connectionId: CONNECTION_ID,
    keyVersion: encrypted.keyVersion,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    expiresAt,
  };
}

function authFor(transport: Transport, method: string): string | null {
  const index = transport.calls.findIndex((call) => call.method === method);
  return header(transport.fetchMock.mock.calls[index]![1] as RequestInit, 'authorization');
}

beforeEach(() => {
  vi.stubEnv(INTEGRATION_SECRET_KEY_ENV, testKey());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('MCP connection lifecycle', () => {
  test('authoring mints one ephemeral OAuth token and never stores it', async () => {
    const target = await connection(
      MCP_OAUTH_PROVIDER_ID,
      { ...OAUTH_CONFIG },
      {
        clientSecret: CLIENT_SECRET,
      },
    );
    const mock = transport({});

    const opened = await withMcpConnection(
      {
        connection: target,
        orgId: ORG_ID,
        fetch: mock.fetchMock,
        credentials: { kind: 'ephemeral' },
      },
      async (mcp) => {
        expect(mcp.tools.map(({ name }) => name)).toEqual(['lookup']);
        expect(mcp.leaksValue(mcp.tools)).toBe(false);
        return 'done';
      },
    );

    expect(opened).toEqual({ ok: true, value: 'done' });
    expect(mock.calls.filter(({ url }) => url === TOKEN_URL)).toHaveLength(1);
    expect(authFor(mock, 'tools/list')).toBe('Bearer ephemeral-token');
    expect(mock.calls.some(({ method }) => method === 'DELETE')).toBe(true);
    expect(JSON.stringify(mock.calls)).not.toContain(CLIENT_SECRET);
  });

  test('run-scoped OAuth reuses an unexpired encrypted token without minting', async () => {
    const target = await connection(
      MCP_OAUTH_PROVIDER_ID,
      { ...OAUTH_CONFIG },
      {
        clientSecret: CLIENT_SECRET,
      },
    );
    const stored = await storedToken('reused-token', Date.now() + 60_000);
    const mock = transport({
      token: () => {
        throw new Error('Must not mint an unexpired token');
      },
    });
    const store = vi.fn(async () => undefined);

    const opened = await withMcpConnection(
      {
        connection: target,
        orgId: ORG_ID,
        fetch: mock.fetchMock,
        credentials: { kind: 'run', stored, store },
      },
      async (mcp) => mcp.tools.length,
    );

    expect(opened).toEqual({ ok: true, value: 1 });
    expect(store).not.toHaveBeenCalled();
    expect(authFor(mock, 'tools/list')).toBe('Bearer reused-token');
    expect(mock.calls.some(({ url }) => url === TOKEN_URL)).toBe(false);
    expect(mock.calls.some(({ method }) => method === 'DELETE')).toBe(true);
  });

  test('run-scoped OAuth refreshes near-expiry tokens and stores only ciphertext', async () => {
    const target = await connection(
      MCP_OAUTH_PROVIDER_ID,
      { ...OAUTH_CONFIG },
      {
        clientSecret: CLIENT_SECRET,
      },
    );
    const stored = await storedToken('old-token', Date.now() + 1_000);
    const mock = transport({
      token: () =>
        Response.json({ access_token: 'fresh-token', token_type: 'Bearer', expires_in: 120 }),
    });
    const saved: StoredMcpOAuthToken[] = [];

    const opened = await withMcpConnection(
      {
        connection: target,
        orgId: ORG_ID,
        fetch: mock.fetchMock,
        credentials: {
          kind: 'run',
          stored,
          store: async (token) => {
            saved.push(token);
          },
        },
      },
      async (mcp) => mcp.tools.length,
    );

    expect(opened).toEqual({ ok: true, value: 1 });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ connectionId: CONNECTION_ID });
    expect(saved[0]!.expiresAt).toBeGreaterThan(Date.now() + 100_000);
    expect(JSON.stringify(saved)).not.toContain('fresh-token');
    const key = await loadIntegrationSecretKey();
    await expect(
      decryptIntegrationSecret(
        key!,
        saved[0]!,
        integrationSecretAad(MCP_OAUTH_PROVIDER_ID, ORG_ID),
      ),
    ).resolves.toBe('fresh-token');
    expect(authFor(mock, 'tools/list')).toBe('Bearer fresh-token');
  });

  test('rejects credential echoes and always closes the transport', async () => {
    const target = await connection(
      MCP_CUSTOM_PROVIDER_ID,
      { url: MCP_URL },
      {
        token: BEARER,
      },
    );
    const mock = transport({ resultText: `prefix ${BEARER} suffix` });

    await expect(
      withMcpConnection(
        {
          connection: target,
          orgId: ORG_ID,
          fetch: mock.fetchMock,
          credentials: { kind: 'ephemeral' },
        },
        async (mcp) => {
          expect(mcp.leaksText('clean')).toBe(false);
          expect(mcp.leaksText(`prefix ${BEARER} suffix`)).toBe(true);
          expect(mcp.leaksValue({ nested: BEARER })).toBe(true);
          const result = await mcp.call('lookup', { query: 'x' });
          expect(result).toEqual({ ok: true, text: `prefix ${BEARER} suffix` });
          throw new Error('stop');
        },
      ),
    ).rejects.toThrow('stop');
    expect(mock.calls.some(({ method }) => method === 'DELETE')).toBe(true);
  });

  test('fails closed without a readable credential and never opens a session', async () => {
    const target = await connection(MCP_CUSTOM_PROVIDER_ID, { url: MCP_URL }, { token: BEARER });
    vi.stubEnv(INTEGRATION_SECRET_KEY_ENV, '');
    const fetchMock = vi.fn<typeof fetch>();

    const opened = await withMcpConnection(
      {
        connection: target,
        orgId: ORG_ID,
        fetch: fetchMock,
        credentials: { kind: 'ephemeral' },
      },
      async () => 'unreachable',
    );

    expect(opened).toEqual({ ok: false, code: 'credential_rejected' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
