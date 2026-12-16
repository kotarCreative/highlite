import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import { describe, expect, test } from 'vitest';

import { api, components } from './_generated/api';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);
const ISSUER = 'https://convex.test';

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;
type SeededTenant = { userId: string; orgId: string; memberId: string; sessionId: string };

function identity(claims: Record<string, unknown>): Partial<UserIdentity> {
  return { issuer: ISSUER, ...claims } as Partial<UserIdentity>;
}

async function seedTenant(
  t: Test,
  options: {
    slug: string;
    role?: string;
    activeOrganization?: boolean;
  },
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
    const member = await ctx.runMutation(components.betterAuth.adapter.create, {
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
          ...(options.activeOrganization === false
            ? {}
            : { activeOrganizationId: organization._id }),
        },
      },
    });
    return {
      userId: user._id,
      orgId: organization._id,
      memberId: member._id,
      sessionId: session._id,
    };
  });
}

function callerFor(t: Test, seed: SeededTenant) {
  return t.withIdentity(identity({ subject: seed.userId, sessionId: seed.sessionId }));
}

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code;
  }
  throw new Error('Expected the Convex function to reject');
}

describe('embeds.siteOptions', () => {
  test('requires an admin session, active organization, and current membership', async () => {
    const t = newTest();
    const member = await seedTenant(t, { slug: 'site-options-member', role: 'member' });
    const noOrg = await seedTenant(t, {
      slug: 'site-options-no-org',
      role: 'admin',
      activeOrganization: false,
    });

    expect(await errorCode(t.query(api.embeds.siteOptions, { expectedOrgId: member.orgId }))).toBe(
      'unauthenticated',
    );
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: 'missing-user', sessionId: 'missing-session' }))
          .query(api.embeds.siteOptions, { expectedOrgId: member.orgId }),
      ),
    ).toBe('unauthenticated');
    expect(
      await errorCode(
        callerFor(t, noOrg).query(api.embeds.siteOptions, { expectedOrgId: noOrg.orgId }),
      ),
    ).toBe('no_organization');
    expect(
      await errorCode(
        callerFor(t, member).query(api.embeds.siteOptions, { expectedOrgId: member.orgId }),
      ),
    ).toBe('forbidden');

    const removed = await seedTenant(t, { slug: 'site-options-removed', role: 'admin' });
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'member', where: [{ field: '_id', value: removed.memberId }] },
      });
    });
    expect(
      await errorCode(
        callerFor(t, removed).query(api.embeds.siteOptions, { expectedOrgId: removed.orgId }),
      ),
    ).toBe('forbidden');
  });

  test('returns null for a stale organization and isolates tenants', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'site-options-alpha', role: 'admin' });
    const owner = await seedTenant(t, { slug: 'site-options-owner', role: 'owner' });
    const beta = await seedTenant(t, { slug: 'site-options-beta', role: 'admin' });

    const alphaCaller = callerFor(t, alpha);
    expect(await alphaCaller.query(api.embeds.siteOptions, { expectedOrgId: alpha.orgId })).toEqual(
      [],
    );
    const alphaOnly = await alphaCaller.mutation(api.embeds.create, {
      expectedOrgId: alpha.orgId,
      name: 'Alpha site',
      origin: 'https://alpha.example.test',
      metadata: {},
    });
    const betaCaller = callerFor(t, beta);
    const betaOnly = await betaCaller.mutation(api.embeds.create, {
      expectedOrgId: beta.orgId,
      name: 'Beta site',
      origin: 'https://beta.example.test',
      metadata: {},
    });

    expect(
      await alphaCaller.query(api.embeds.siteOptions, { expectedOrgId: beta.orgId }),
    ).toBeNull();
    expect(
      await callerFor(t, owner).query(api.embeds.siteOptions, { expectedOrgId: beta.orgId }),
    ).toBeNull();
    expect(
      await betaCaller.query(api.embeds.siteOptions, { expectedOrgId: alpha.orgId }),
    ).toBeNull();

    expect(await alphaCaller.query(api.embeds.siteOptions, { expectedOrgId: alpha.orgId })).toEqual(
      [{ _id: alphaOnly, name: 'Alpha site', origin: 'https://alpha.example.test' }],
    );
    expect(await betaCaller.query(api.embeds.siteOptions, { expectedOrgId: beta.orgId })).toEqual([
      { _id: betaOnly, name: 'Beta site', origin: 'https://beta.example.test' },
    ]);

    // An owner in the caller's own tenant sees the same options as an admin.
    const ownerEmbed = await callerFor(t, owner).mutation(api.embeds.create, {
      expectedOrgId: owner.orgId,
      name: 'Owner site',
      origin: 'https://owner.example.test',
      metadata: {},
    });
    expect(
      await callerFor(t, owner).query(api.embeds.siteOptions, { expectedOrgId: owner.orgId }),
    ).toEqual([{ _id: ownerEmbed, name: 'Owner site', origin: 'https://owner.example.test' }]);
  });

  test('returns the minimal DTO in existing list order without keys or tokens', async () => {
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'site-options-dto', role: 'admin' });
    const caller = callerFor(t, admin);
    await caller.mutation(api.embeds.create, {
      expectedOrgId: admin.orgId,
      name: 'First site',
      origin: 'https://first.example.test',
      metadata: { internal: 'sensitive-meta' },
    });
    await caller.mutation(api.embeds.create, {
      expectedOrgId: admin.orgId,
      name: 'Second site',
      origin: 'https://second.example.test',
      metadata: {},
    });

    const listed = await caller.query(api.embeds.list, { expectedOrgId: admin.orgId });
    const options = await caller.query(api.embeds.siteOptions, { expectedOrgId: admin.orgId });
    expect(options).not.toBeNull();
    expect(options!.map((site) => site._id)).toEqual(listed!.map((site) => site._id));
    expect(options).toHaveLength(2);
    for (const option of options!) {
      expect(Object.keys(option).sort()).toEqual(['_id', 'name', 'origin']);
      expect(option).not.toHaveProperty('publicKey');
      expect(option).not.toHaveProperty('installToken');
      expect(option).not.toHaveProperty('metadata');
      expect(option).not.toHaveProperty('createdAt');
      expect(option).not.toHaveProperty('workspaceId');
    }
    const serialized = JSON.stringify(options);
    for (const site of listed!) {
      expect(serialized).not.toContain(site.publicKey);
      if (site.installToken !== null) {
        expect(serialized).not.toContain(site.installToken);
      }
    }
    expect(serialized).not.toContain('sensitive-meta');
    expect(serialized).not.toContain(admin.orgId);
  });
});
