import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, components } from './_generated/api';
import { INTEGRATION_SECRET_KEY_ENV } from './lib/integrationSecrets';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const ISSUER = 'https://convex.test';
const SECRET_VALUE = 'sk-test-value-that-must-never-be-returned';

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

afterEach(() => {
  delete process.env[INTEGRATION_SECRET_KEY_ENV];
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
    expect(overview?.providers.map((provider) => provider.id)).toEqual(['openai', 'anthropic']);
    expect(overview?.providers[0]?.secretFields[0]?.key).toBe('apiKey');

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
