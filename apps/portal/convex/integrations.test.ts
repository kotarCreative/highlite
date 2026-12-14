import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, components } from './_generated/api';
import {
  INTEGRATION_SECRET_KEY_ENV,
  encryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
} from './integrations/integrationSecrets';
import { MCP_SERVERS_ENV } from './integrations/mcp';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const ISSUER = 'https://convex.test';
const SECRET_VALUE = 'sk-test-value-that-must-never-be-returned';
const MCP_TOKEN = 'reviewed-mcp-token-that-must-never-be-returned';
const MCP_ALLOWLIST = [
  {
    id: 'reviewed',
    label: 'Reviewed actions',
    url: 'https://mcp.example.test/mcp',
    tools: [
      { name: 'create_note', mode: 'automatic' },
      { name: 'lookup', mode: 'read' },
    ],
  },
] as const;

function setMcpAllowlist() {
  process.env[MCP_SERVERS_ENV] = JSON.stringify(MCP_ALLOWLIST);
}

function mcpFetch() {
  return vi.fn<typeof fetch>(async (_input, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as { id?: number; method?: string })
        : {};
    if (body.method === 'initialize') {
      return Response.json(
        {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'reviewed', version: '1.0.0' },
          },
        },
        { headers: { 'mcp-session-id': 'mcp-session-test' } },
      );
    }
    if (body.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }
    if (body.method === 'tools/list') {
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: [
            {
              name: 'create_note',
              description: 'Create a note',
              inputSchema: { type: 'object' },
              annotations: { readOnlyHint: false, destructiveHint: false },
            },
            {
              name: 'lookup',
              description: 'Look something up',
              inputSchema: { type: 'object' },
              annotations: { readOnlyHint: true },
            },
            {
              name: 'not_reviewed',
              description: 'Not exposed',
              inputSchema: { type: 'object' },
              annotations: { destructiveHint: true },
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected MCP request ${String(body.method)}`);
  });
}

function mcpMethods(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>): string[] {
  return fetchMock.mock.calls.map(([, init]) =>
    typeof init?.body === 'string'
      ? ((JSON.parse(init.body) as { method?: string }).method ?? init?.method)
      : init?.method,
  ) as string[];
}

function testKey(): string {
  const bytes = new Uint8Array(32);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (index * 7 + 3) % 256;
  }
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function identity(claims: Record<string, unknown>): Partial<UserIdentity> {
  return { issuer: ISSUER, ...claims } as Partial<UserIdentity>;
}

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;

type SeededTenant = {
  userId: string;
  orgId: string;
  sessionId: string;
};

async function seedTenant(
  t: Test,
  options: { slug: string; role?: string },
): Promise<SeededTenant> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const user = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: options.slug,
          email: `${options.slug}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    const organization = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'organization',
        data: { name: options.slug, slug: options.slug, createdAt: now },
      },
    });
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'member',
        data: {
          organizationId: organization._id,
          userId: user._id,
          role: options.role ?? 'member',
          createdAt: now,
        },
      },
    });
    const session = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: {
          expiresAt: now + 60 * 60 * 1000,
          token: `token-${options.slug}-${now}`,
          createdAt: now,
          updatedAt: now,
          userId: user._id,
          activeOrganizationId: organization._id,
        },
      },
    });

    return { userId: user._id, orgId: organization._id, sessionId: session._id };
  });
}

function identityFor(t: Test, tenant: SeededTenant) {
  return t.withIdentity(identity({ subject: tenant.userId, sessionId: tenant.sessionId }));
}

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return (error as { data?: { code?: string } }).data?.code;
  }
  throw new Error('Expected the Convex function to reject');
}

async function connectOpenAi(
  t: Test,
  tenant: SeededTenant,
  overrides: {
    label?: string;
    config?: Record<string, string>;
    secret?: Record<string, string>;
  } = {},
) {
  return await identityFor(t, tenant).action(api.integrations.connect, {
    expectedOrgId: tenant.orgId,
    providerId: 'openai',
    label: overrides.label ?? 'OpenAI',
    config: overrides.config ?? { defaultModel: 'gpt-test' },
    secret: overrides.secret ?? { apiKey: SECRET_VALUE },
  });
}

async function openAiRow(t: Test) {
  return await t.run(async (ctx) => {
    return await ctx.db.query('integrations').first();
  });
}

async function seedLegacyJira(t: Test, tenant: SeededTenant) {
  const key = await loadIntegrationSecretKey();
  if (key === null) throw new Error('Integration key is not configured');
  const email = 'jira-admin@example.test';
  const encrypted = await encryptIntegrationSecret(
    key,
    JSON.stringify({ email, apiKey: SECRET_VALUE }),
    integrationSecretAad('jira', tenant.orgId),
  );
  await identityFor(t, tenant).mutation(api.workspaces.ensure, {
    expectedOrgId: tenant.orgId,
  });
  return await t.run(async (ctx) => {
    const workspace = await ctx.db
      .query('workspaces')
      .withIndex('by_org', (q) => q.eq('orgId', tenant.orgId))
      .first();
    if (workspace === null) throw new Error('Workspace was not created');
    const now = Date.now();
    const id = await ctx.db.insert('integrations', {
      workspaceId: workspace._id,
      providerId: 'jira',
      label: 'Jira Cloud',
      config: { siteUrl: 'https://team-name.atlassian.net' },
      state: 'unverified',
      createdAt: now,
      updatedAt: now,
      createdBy: 'legacy-seed',
    });
    await ctx.db.insert('integrationSecrets', {
      workspaceId: workspace._id,
      integrationId: id,
      providerId: 'jira',
      keyVersion: encrypted.keyVersion,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
      createdAt: now,
      updatedAt: now,
    });
    return { id, email };
  });
}

afterEach(() => {
  delete process.env[INTEGRATION_SECRET_KEY_ENV];
  delete process.env[MCP_SERVERS_ENV];
  vi.unstubAllGlobals();
});

describe('integration framework', () => {
  test('requires an admin and a live organization for every entry point', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const member = await seedTenant(t, { slug: 'member', role: 'member' });

    expect(
      await errorCode(t.query(api.integrations.overview, { expectedOrgId: member.orgId })),
    ).toBe('unauthenticated');
    expect(
      await errorCode(
        t.action(api.integrations.connect, {
          expectedOrgId: member.orgId,
          providerId: 'openai',
          label: 'OpenAI',
          config: {},
          secret: { apiKey: SECRET_VALUE },
        }),
      ),
    ).toBe('unauthenticated');

    expect(
      await errorCode(
        identityFor(t, member).query(api.integrations.overview, { expectedOrgId: member.orgId }),
      ),
    ).toBe('forbidden');
    expect(
      await errorCode(
        identityFor(t, member).action(api.integrations.connect, {
          expectedOrgId: member.orgId,
          providerId: 'openai',
          label: 'OpenAI',
          config: {},
          secret: { apiKey: SECRET_VALUE },
        }),
      ),
    ).toBe('forbidden');
  });

  test('returns the catalog and waits on a stale organization assertion', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });

    const overview = await identityFor(t, admin).query(api.integrations.overview, {
      expectedOrgId: admin.orgId,
    });
    expect(overview).not.toBeNull();
    expect(overview?.connections).toEqual([]);
    expect(overview?.secretStorageConfigured).toBe(true);
    expect(overview?.providers.map((provider) => provider.id)).toEqual([
      'openai',
      'anthropic',
      'jira',
      'mcp_custom',
      'mcp_oauth',
    ]);
    expect(overview?.providers[0]?.secretFields[0]?.key).toBe('apiKey');
    expect(overview?.providers.find((provider) => provider.id === 'jira')?.connectable).toBe(false);

    await expect(
      identityFor(t, admin).query(api.integrations.overview, { expectedOrgId: 'org_other' }),
    ).resolves.toBeNull();
    expect(
      await errorCode(
        identityFor(t, admin).action(api.integrations.connect, {
          expectedOrgId: 'org_other',
          providerId: 'openai',
          label: 'OpenAI',
          config: {},
          secret: { apiKey: SECRET_VALUE },
        }),
      ),
    ).toBe('workspace_changed');

    expect(overview ? JSON.stringify(overview) : '').not.toContain(SECRET_VALUE);
  });

  test('connects a provider without returning or storing the plaintext credential', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });

    const connection = await connectOpenAi(t, admin);
    expect(connection.providerId).toBe('openai');
    expect(connection.label).toBe('OpenAI');
    expect(connection.config).toEqual({ defaultModel: 'gpt-test' });
    expect(connection.state).toBe('unverified');
    expect(connection.hasSecret).toBe(true);
    expect(JSON.stringify(connection)).not.toContain(SECRET_VALUE);

    const rows = await t.run(async (ctx) => {
      return {
        integrations: await ctx.db.query('integrations').collect(),
        secrets: await ctx.db.query('integrationSecrets').collect(),
      };
    });
    expect(rows.integrations).toHaveLength(1);
    expect(rows.secrets).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(SECRET_VALUE);
    expect(rows.secrets[0]?.ciphertext.length).toBeGreaterThan(0);
    expect(rows.secrets[0]?.providerId).toBe('openai');

    const overview = await identityFor(t, admin).query(api.integrations.overview, {
      expectedOrgId: admin.orgId,
    });
    expect(overview?.connections).toHaveLength(1);
    expect(JSON.stringify(overview)).not.toContain(SECRET_VALUE);
  });

  test('blocks new Jira connections while preserving a legacy row for test and removal', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };
    const legacyArgs = {
      ...org,
      providerId: 'jira',
      label: '',
      config: { siteUrl: 'https://team-name.atlassian.net' },
      secret: { email: 'jira-admin@example.test', apiKey: SECRET_VALUE },
    };
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ accountId: 'test-account' }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await errorCode(caller.action(api.integrations.connect, legacyArgs))).toBe(
      'provider_unsupported',
    );
    expect((await caller.query(api.integrations.overview, org))?.connections).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    const legacy = await seedLegacyJira(t, admin);
    const overview = await caller.query(api.integrations.overview, org);
    expect(overview?.connections).toHaveLength(1);
    expect(overview?.connections[0]).toMatchObject({
      providerId: 'jira',
      label: 'Jira Cloud',
      config: { siteUrl: 'https://team-name.atlassian.net' },
      state: 'unverified',
    });
    expect(overview?.providers.find((provider) => provider.id === 'jira')).toMatchObject({
      allowCustomLabel: false,
      connectable: false,
      configFields: [{ key: 'siteUrl', required: true }],
      secretFields: [
        { key: 'email', kind: 'email' },
        { key: 'apiKey', kind: 'password' },
      ],
    });

    const result = await caller.action(api.integrations.test, {
      ...org,
      id: legacy.id,
    });
    expect(result).toEqual({ ok: true, message: 'Credential accepted.', code: null });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://team-name.atlassian.net/rest/api/3/myself',
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: `Basic ${btoa(`jira-admin@example.test:${SECRET_VALUE}`)}`,
        }),
      }),
    );

    await caller.mutation(api.integrations.disconnect, { ...org, id: legacy.id });
    const remaining = await t.run(async (ctx) => ({
      integrations: await ctx.db.query('integrations').collect(),
      secrets: await ctx.db.query('integrationSecrets').collect(),
    }));
    expect(remaining.integrations).toEqual([]);
    expect(remaining.secrets).toEqual([]);
    const serialized = JSON.stringify([overview, result, remaining]);
    expect(serialized).not.toContain('jira-admin@example.test');
    expect(serialized).not.toContain(SECRET_VALUE);
  });

  test('rejects duplicate providers, unknown providers, and invalid input', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    await connectOpenAi(t, admin);

    expect(await errorCode(connectOpenAi(t, admin))).toBe('already_connected');
    expect(
      await errorCode(
        identityFor(t, admin).action(api.integrations.connect, {
          expectedOrgId: admin.orgId,
          providerId: 'not-a-provider',
          label: 'Nope',
          config: {},
          secret: { apiKey: SECRET_VALUE },
        }),
      ),
    ).toBe('provider_unsupported');
    expect(await errorCode(connectOpenAi(t, admin, { config: { unknown: 'value' } }))).toBe(
      'invalid_config',
    );
    expect(await errorCode(connectOpenAi(t, admin, { secret: { apiKey: '' } }))).toBe(
      'invalid_credential',
    );
    expect(await errorCode(connectOpenAi(t, admin, { label: ' '.repeat(3) }))).toBe('invalid_name');
  });

  test('isolates connections by workspace and verifies ownership', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'alpha', role: 'admin' });
    const beta = await seedTenant(t, { slug: 'beta', role: 'admin' });
    const alphaConnection = await connectOpenAi(t, alpha);

    const betaOverview = await identityFor(t, beta).query(api.integrations.overview, {
      expectedOrgId: beta.orgId,
    });
    expect(betaOverview?.connections).toEqual([]);

    expect(
      await errorCode(
        identityFor(t, beta).action(api.integrations.test, {
          id: alphaConnection._id,
          expectedOrgId: beta.orgId,
        }),
      ),
    ).toBe('integration_not_found');
    expect(
      await errorCode(
        identityFor(t, beta).mutation(api.integrations.disconnect, {
          id: alphaConnection._id,
          expectedOrgId: beta.orgId,
        }),
      ),
    ).toBe('integration_not_found');

    const betaConnection = await connectOpenAi(t, beta, { label: 'Beta OpenAI' });
    expect(betaConnection._id).not.toBe(alphaConnection._id);
    expect((await openAiRow(t))?._id).toBeDefined();
  });

  test('tests a saved credential read-only and records the result', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const connection = await connectOpenAi(t, admin);
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ data: [{ id: 'one' }, { id: 'two' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await identityFor(t, admin).action(api.integrations.test, {
      id: connection._id,
      expectedOrgId: admin.orgId,
    });
    expect(result).toEqual({
      ok: true,
      message: 'Credential accepted. 2 models available.',
      code: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(request[0]).toBe('https://api.openai.com/v1/models');
    expect((request[1].headers as Record<string, string>).authorization).toBe(
      `Bearer ${SECRET_VALUE}`,
    );

    const overview = await identityFor(t, admin).query(api.integrations.overview, {
      expectedOrgId: admin.orgId,
    });
    expect(overview?.connections[0]?.state).toBe('connected');
    expect(overview?.connections[0]?.lastCheckedAt).not.toBeNull();
  });

  test('records a rejected credential without exposing the upstream body', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const connection = await connectOpenAi(t, admin);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('upstream detail with sk-secret', { status: 401 })),
    );

    const result = await identityFor(t, admin).action(api.integrations.test, {
      id: connection._id,
      expectedOrgId: admin.orgId,
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('credential_rejected');
    expect(result.message).not.toContain('sk-secret');

    const overview = await identityFor(t, admin).query(api.integrations.overview, {
      expectedOrgId: admin.orgId,
    });
    expect(overview?.connections[0]?.state).toBe('error');
    expect(overview?.connections[0]?.lastErrorCode).toBe('credential_rejected');
  });

  test('rotates the credential, updates settings, disables, and removes', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const connection = await connectOpenAi(t, admin);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
    );
    const tested = await identityFor(t, admin).action(api.integrations.test, {
      id: connection._id,
      expectedOrgId: admin.orgId,
    });
    expect(tested.ok).toBe(true);

    const before = await t.run(async (ctx) => {
      return await ctx.db.query('integrationSecrets').first();
    });
    const rotated = await identityFor(t, admin).action(api.integrations.rotateSecret, {
      id: connection._id,
      expectedOrgId: admin.orgId,
      secret: { apiKey: 'sk-rotated-value' },
    });
    expect(rotated.state).toBe('unverified');
    expect(JSON.stringify(rotated)).not.toContain('sk-rotated-value');
    const after = await t.run(async (ctx) => {
      return await ctx.db.query('integrationSecrets').first();
    });
    expect(after?.ciphertext).not.toBe(before?.ciphertext);
    expect(JSON.stringify(after)).not.toContain('sk-rotated-value');

    const updated = await identityFor(t, admin).mutation(api.integrations.update, {
      id: connection._id,
      expectedOrgId: admin.orgId,
      label: 'Primary OpenAI',
      config: { defaultModel: 'gpt-other' },
    });
    expect(updated.label).toBe('Primary OpenAI');
    expect(updated.config).toEqual({ defaultModel: 'gpt-other' });
    expect(updated.state).toBe('unverified');
    expect(updated.lastCheckedAt).toBeNull();

    const disabled = await identityFor(t, admin).mutation(api.integrations.setEnabled, {
      id: connection._id,
      expectedOrgId: admin.orgId,
      enabled: false,
    });
    expect(disabled.state).toBe('disabled');

    await identityFor(t, admin).mutation(api.integrations.disconnect, {
      id: connection._id,
      expectedOrgId: admin.orgId,
    });
    const remaining = await t.run(async (ctx) => {
      return {
        integrations: await ctx.db.query('integrations').collect(),
        secrets: await ctx.db.query('integrationSecrets').collect(),
      };
    });
    expect(remaining.integrations).toEqual([]);
    expect(remaining.secrets).toEqual([]);
  });

  test('reports a missing stored credential and rejects an invalid rotation', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const connection = await connectOpenAi(t, admin);

    expect(
      await errorCode(
        identityFor(t, admin).action(api.integrations.rotateSecret, {
          id: connection._id,
          expectedOrgId: admin.orgId,
          secret: { apiKey: '' },
        }),
      ),
    ).toBe('invalid_credential');

    await t.run(async (ctx) => {
      const stored = await ctx.db.query('integrationSecrets').first();
      if (stored !== null) {
        await ctx.db.delete('integrationSecrets', stored._id);
      }
    });
    expect(
      await errorCode(
        identityFor(t, admin).action(api.integrations.test, {
          id: connection._id,
          expectedOrgId: admin.orgId,
        }),
      ),
    ).toBe('integration_secret_missing');
  });

  test('connects and discovers a reviewed MCP server without listing or invoking tools', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    setMcpAllowlist();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };

    const before = await caller.query(api.integrations.overview, org);
    const provider = before?.providers.find((entry) => entry.id === 'mcp_reviewed');
    expect(provider).toMatchObject({
      name: 'Reviewed actions',
      category: 'tools',
      allowCustomLabel: false,
      connectable: true,
      capabilities: ['tools.mcp'],
      configFields: [],
      secretFields: [{ key: 'token' }],
    });

    expect(
      await errorCode(
        caller.action(api.integrations.connect, {
          ...org,
          providerId: 'mcp_reviewed',
          label: 'ignored',
          config: {},
          secret: {},
        }),
      ),
    ).toBe('invalid_credential');
    expect(
      await errorCode(
        caller.action(api.integrations.connect, {
          ...org,
          providerId: 'mcp_other',
          label: 'Other',
          config: {},
          secret: { token: MCP_TOKEN },
        }),
      ),
    ).toBe('provider_unsupported');
    expect(
      await errorCode(
        caller.action(api.integrations.connect, {
          ...org,
          providerId: 'mcp_reviewed',
          label: 'Reviewed actions',
          config: { url: 'https://attacker.example.test/mcp' },
          secret: { token: MCP_TOKEN },
        }),
      ),
    ).toBe('invalid_config');

    const connection = await caller.action(api.integrations.connect, {
      ...org,
      providerId: 'mcp_reviewed',
      label: 'ignored',
      config: {},
      secret: { token: MCP_TOKEN },
    });
    expect(connection).toMatchObject({
      providerId: 'mcp_reviewed',
      label: 'Reviewed actions',
      config: {},
      state: 'unverified',
      hasSecret: true,
    });
    expect(JSON.stringify(connection)).not.toContain(MCP_TOKEN);
    expect(
      await errorCode(
        caller.action(api.integrations.connect, {
          ...org,
          providerId: 'mcp_reviewed',
          label: 'Duplicate',
          config: {},
          secret: { token: MCP_TOKEN },
        }),
      ),
    ).toBe('already_connected');

    const fetchMock = mcpFetch();
    vi.stubGlobal('fetch', fetchMock);
    const result = await caller.action(api.integrations.test, { ...org, id: connection._id });
    expect(result).toEqual({
      ok: true,
      message: 'Credential accepted. 2 tools available.',
      code: null,
    });
    expect(mcpMethods(fetchMock)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'DELETE',
    ]);
    expect(mcpMethods(fetchMock)).not.toContain('tools/call');
    expect(JSON.stringify(result)).not.toContain('create_note');
    expect(JSON.stringify(result)).not.toContain('lookup');

    const after = await caller.query(api.integrations.overview, org);
    expect(after?.connections[0]?.state).toBe('connected');
    const stored = await t.run(async (ctx) => ctx.db.query('integrationSecrets').first());
    expect(stored).toMatchObject({ providerId: 'mcp_reviewed', ciphertext: expect.any(String) });
    expect(JSON.stringify([connection, result, after, stored])).not.toContain(MCP_TOKEN);
  });

  test('connects a workspace custom MCP server with a validated URL and discovers tools', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };

    const before = await caller.query(api.integrations.overview, org);
    const customProvider = before?.providers.find((entry) => entry.id === 'mcp_custom');
    expect(customProvider).toMatchObject({
      name: 'Custom MCP server',
      category: 'tools',
      allowCustomLabel: true,
      connectable: true,
      allowMultiple: true,
      capabilities: ['tools.mcp'],
      secretFields: [{ key: 'token', kind: 'password' }],
      configFields: [
        { key: 'url', required: true, defaultValue: null, options: [] },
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
    expect(customProvider?.configFields.map((field) => field.key)).toEqual(['url', 'permission']);

    for (const config of [
      {},
      { url: 'http://mcp.example.test/mcp' },
      { url: 'https://127.0.0.1/mcp' },
      { url: 'https://mcp.example.test/mcp?debug=1' },
      { url: 'https://user:pass@mcp.example.test/mcp' },
      { url: 'https://custom.example.test/mcp', permission: 'write' },
      { url: 'https://custom.example.test/mcp', maxWrites: '1' },
      { url: 'https://custom.example.test/mcp', maxWrites: '5' },
      { url: 'https://custom.example.test/mcp', allowWrites: 'true' },
    ] as Record<string, string>[]) {
      expect(
        await errorCode(
          caller.action(api.integrations.connect, {
            ...org,
            providerId: 'mcp_custom',
            label: 'Custom',
            config,
            secret: { token: MCP_TOKEN },
          }),
        ),
      ).toBe('invalid_config');
    }

    const connection = await caller.action(api.integrations.connect, {
      ...org,
      providerId: 'mcp_custom',
      label: 'My MCP',
      config: { url: 'https://custom.example.test/mcp' },
      secret: { token: MCP_TOKEN },
    });
    expect(connection).toMatchObject({
      providerId: 'mcp_custom',
      label: 'My MCP',
      config: {
        url: 'https://custom.example.test/mcp',
        permission: 'read',
      },
      state: 'unverified',
      hasSecret: true,
    });
    expect(connection.config).toEqual({
      url: 'https://custom.example.test/mcp',
      permission: 'read',
    });
    expect(JSON.stringify(connection)).not.toContain(MCP_TOKEN);

    const fetchMock = mcpFetch();
    vi.stubGlobal('fetch', fetchMock);
    const result = await caller.action(api.integrations.test, { ...org, id: connection._id });
    expect(result).toEqual({
      ok: true,
      message: 'Credential accepted. 1 tool available.',
      code: null,
    });
    expect(mcpMethods(fetchMock)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'DELETE',
    ]);
    expect(mcpMethods(fetchMock)).not.toContain('tools/call');

    for (const config of [
      { url: 'https://10.0.0.8/mcp' },
      { url: 'https://custom.example.test/mcp', permission: 'write' },
      { url: 'https://custom.example.test/mcp', maxWrites: '5' },
    ] as Record<string, string>[]) {
      expect(
        await errorCode(
          caller.mutation(api.integrations.update, {
            id: connection._id,
            ...org,
            label: 'My MCP',
            config,
          }),
        ),
      ).toBe('invalid_config');
    }

    const updated = await caller.mutation(api.integrations.update, {
      id: connection._id,
      ...org,
      label: 'Full access',
      config: {
        url: 'https://custom.example.test/mcp',
        permission: 'admin',
      },
    });
    expect(updated.config).toEqual({
      url: 'https://custom.example.test/mcp',
      permission: 'admin',
    });
    expect(updated.state).toBe('unverified');
    expect(JSON.stringify([connection, result, updated])).not.toContain(MCP_TOKEN);
  });

  test('saves OAuth MCP permissions with the same read default and Full access option', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };
    const baseConfig = {
      url: 'https://oauth.example.test/mcp',
      tokenUrl: 'https://auth.example.test/oauth/token',
      clientId: 'highlite-client',
      clientAuthMethod: 'basic',
    };

    for (const config of [
      { ...baseConfig, permission: 'write' },
      { ...baseConfig, maxWrites: '1' },
      { ...baseConfig, maxWrites: '10' },
    ]) {
      expect(
        await errorCode(
          caller.action(api.integrations.connect, {
            ...org,
            providerId: 'mcp_oauth',
            label: 'OAuth MCP',
            config,
            secret: { clientSecret: 'oauth-client-secret' },
          }),
        ),
      ).toBe('invalid_config');
    }

    const defaulted = await caller.action(api.integrations.connect, {
      ...org,
      providerId: 'mcp_oauth',
      label: 'OAuth MCP default',
      config: baseConfig,
      secret: { clientSecret: 'oauth-client-secret' },
    });
    expect(defaulted.config).toEqual({ ...baseConfig, permission: 'read' });

    const fullAccess = await caller.action(api.integrations.connect, {
      ...org,
      providerId: 'mcp_oauth',
      label: 'OAuth MCP full',
      config: { ...baseConfig, permission: 'admin' },
      secret: { clientSecret: 'oauth-client-secret' },
    });
    expect(fullAccess.config).toEqual({ ...baseConfig, permission: 'admin' });
  });

  test('allows multiple custom MCP servers and lists every one', async () => {
    process.env[INTEGRATION_SECRET_KEY_ENV] = testKey();
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };

    const first = await caller.action(api.integrations.connect, {
      ...org,
      providerId: 'mcp_custom',
      label: 'Docs MCP',
      config: { url: 'https://docs.example.test/mcp' },
      secret: { token: MCP_TOKEN },
    });
    const second = await caller.action(api.integrations.connect, {
      ...org,
      providerId: 'mcp_custom',
      label: 'Search MCP',
      config: { url: 'https://search.example.test/mcp', permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    expect(first._id).not.toBe(second._id);

    const overview = await caller.query(api.integrations.overview, org);
    expect(overview?.connections).toHaveLength(2);
    expect(overview?.connections.map((connection) => connection.label)).toEqual(
      expect.arrayContaining(['Docs MCP', 'Search MCP']),
    );
    expect(
      overview?.connections.find((connection) => connection.label === 'Search MCP')?.config,
    ).toEqual({ url: 'https://search.example.test/mcp', permission: 'admin' });
    const stored = await t.run(async (ctx) => ctx.db.query('integrationSecrets').collect());
    expect(stored).toHaveLength(2);
    expect(JSON.stringify([overview, stored])).not.toContain(MCP_TOKEN);
  });

  test('fails closed when credential storage is not configured', async () => {
    delete process.env[INTEGRATION_SECRET_KEY_ENV];
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });

    const overview = await identityFor(t, admin).query(api.integrations.overview, {
      expectedOrgId: admin.orgId,
    });
    expect(overview?.secretStorageConfigured).toBe(false);
    expect(await errorCode(connectOpenAi(t, admin))).toBe('integration_not_configured');
  });
});
