import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, components } from './_generated/api';
import schema from './schema';
import betterAuthSchema from './betterAuth/schema';
import { verifyCaptureCapability } from './captures/captureCapability';
import { parseCaptureCapability } from './captures/capturePolicy';
import {
  buildAcceptInvitationUrl,
  buildInvitationEmail,
  buildPasswordResetEmail,
  buildVerificationEmail,
} from './lib/authUrls';
import {
  MAX_EMBEDS_PER_WORKSPACE,
  MAX_METADATA_BYTES,
  MAX_METADATA_ENTRIES,
  MAX_METADATA_VALUE_LENGTH,
  normalizeMetadata,
} from './lib/validation';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const ISSUER = 'https://convex.test';
const PORTAL_ORIGIN = 'https://portal.test';
const CAPTURE_SIGNING_SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyz';

function identity(claims: Record<string, unknown>): Partial<UserIdentity> {
  return {
    issuer: ISSUER,
    ...claims,
  } as Partial<UserIdentity>;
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
  memberId: string;
  sessionId: string;
};

async function seedTenant(
  t: Test,
  options: {
    slug: string;
    role?: string;
    email?: string;
    emailVerified?: boolean;
    expiresAt?: number;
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
          email: options.email ?? `${options.slug}@example.test`,
          emailVerified: options.emailVerified ?? true,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    const organization = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'organization',
        data: {
          name: options.slug,
          slug: options.slug,
          createdAt: now,
        },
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
          expiresAt: options.expiresAt ?? now + 60 * 60 * 1000,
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

async function addOrganization(
  t: Test,
  options: { userId: string; slug: string; role?: string },
): Promise<string> {
  return await t.run(async (ctx) => {
    const now = Date.now();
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
          userId: options.userId,
          role: options.role ?? 'member',
          createdAt: now,
        },
      },
    });
    return organization._id;
  });
}

async function addMember(
  t: Test,
  options: { organizationId: string; userId: string; role?: string },
): Promise<string> {
  return await t.run(async (ctx) => {
    const member = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'member',
        data: {
          organizationId: options.organizationId,
          userId: options.userId,
          role: options.role ?? 'member',
          createdAt: Date.now(),
        },
      },
    });
    return member._id;
  });
}

async function setActiveOrganization(
  t: Test,
  sessionId: string,
  organizationId: string | undefined,
): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'session',
        update: { activeOrganizationId: organizationId },
        where: [{ field: '_id', value: sessionId }],
      },
    });
  });
}

async function setMemberRole(t: Test, memberId: string, role: string): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'member',
        update: { role },
        where: [{ field: '_id', value: memberId }],
      },
    });
  });
}

async function removeMember(t: Test, memberId: string): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
      input: { model: 'member', where: [{ field: '_id', value: memberId }] },
    });
  });
}

async function errorCode(promise: Promise<unknown>, label = 'call'): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    const data = (error as { data?: { code?: string } }).data;
    return data?.code;
  }
  throw new Error(`Expected the Convex function to reject (${label})`);
}

function asList<T>(value: T[] | null): T[] {
  if (value === null) {
    throw new Error('Expected the authenticated organization to match the assertion');
  }
  return value;
}

async function seededIdentities() {
  const t = newTest();
  const alphaAdmin = await seedTenant(t, { slug: 'alpha-admin', role: 'admin' });
  const alphaMember = await seedTenant(t, { slug: 'alpha-member', role: 'member' });
  const betaAdmin = await seedTenant(t, { slug: 'beta-admin', role: 'admin' });

  return {
    t,
    alphaAdmin,
    alphaMember,
    betaAdmin,
    alphaAdminIdentity: t.withIdentity(
      identity({ subject: alphaAdmin.userId, sessionId: alphaAdmin.sessionId }),
    ),
    alphaMemberIdentity: t.withIdentity(
      identity({ subject: alphaMember.userId, sessionId: alphaMember.sessionId }),
    ),
    betaAdminIdentity: t.withIdentity(
      identity({ subject: betaAdmin.userId, sessionId: betaAdmin.sessionId }),
    ),
  };
}

describe('tenant auth', () => {
  test('rejects unauthenticated callers on every private entry point', async () => {
    const t = newTest();

    expect(await errorCode(t.mutation(api.workspaces.ensure, { expectedOrgId: 'org_alpha' }))).toBe(
      'unauthenticated',
    );
    expect(await errorCode(t.query(api.embeds.list, { expectedOrgId: 'org_alpha' }))).toBe(
      'unauthenticated',
    );
    expect(
      await errorCode(
        t.mutation(api.embeds.create, {
          expectedOrgId: 'org_alpha',
          name: 'Docs',
          origin: 'https://example.com',
          metadata: {},
        }),
      ),
    ).toBe('unauthenticated');
  });

  test('requires a signature-verified session id and rejects forged or expired sessions', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'alpha-expiry', role: 'admin' });
    const beta = await seedTenant(t, { slug: 'beta-expiry', role: 'admin' });

    const noSession = t.withIdentity(identity({ subject: alpha.userId }));
    expect(
      await errorCode(noSession.mutation(api.workspaces.ensure, { expectedOrgId: alpha.orgId })),
    ).toBe('unauthenticated');

    // A valid session id for a different subject must not be accepted.
    const mismatched = t.withIdentity(
      identity({ subject: beta.userId, sessionId: alpha.sessionId }),
    );
    expect(
      await errorCode(mismatched.mutation(api.workspaces.ensure, { expectedOrgId: beta.orgId })),
    ).toBe('unauthenticated');

    const expired = await seedTenant(t, {
      slug: 'expired',
      role: 'admin',
      expiresAt: Date.now() - 1_000,
    });
    const expiredIdentity = t.withIdentity(
      identity({ subject: expired.userId, sessionId: expired.sessionId }),
    );
    expect(
      await errorCode(
        expiredIdentity.mutation(api.workspaces.ensure, { expectedOrgId: expired.orgId }),
      ),
    ).toBe('unauthenticated');

    // A deleted user invalidates even a still-present session row.
    const deleted = await seedTenant(t, { slug: 'deleted-user', role: 'admin' });
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'user', where: [{ field: '_id', value: deleted.userId }] },
      });
    });
    const deletedIdentity = t.withIdentity(
      identity({ subject: deleted.userId, sessionId: deleted.sessionId }),
    );
    expect(
      await errorCode(
        deletedIdentity.mutation(api.workspaces.ensure, { expectedOrgId: deleted.orgId }),
      ),
    ).toBe('unauthenticated');
  });

  test('revoking the session fails the same signed identity closed until re-authentication', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'revoked-session', role: 'admin' });
    const alphaIdentity = t.withIdentity(
      identity({ subject: alpha.userId, sessionId: alpha.sessionId }),
    );

    const workspaceId = await alphaIdentity.mutation(api.workspaces.ensure, {
      expectedOrgId: alpha.orgId,
    });
    const embedId = await alphaIdentity.mutation(api.embeds.create, {
      expectedOrgId: alpha.orgId,
      name: 'Before sign-out',
      origin: 'https://before-sign-out.example.com',
      metadata: {},
    });

    // Signing out deletes the Better Auth session, but a client that already
    // holds the signed JWT can still replay it with the same session id.
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'session', where: [{ field: '_id', value: alpha.sessionId }] },
      });
    });

    expect(
      await errorCode(
        alphaIdentity.mutation(api.workspaces.ensure, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('unauthenticated');
    expect(
      await errorCode(alphaIdentity.query(api.embeds.list, { expectedOrgId: alpha.orgId })),
    ).toBe('unauthenticated');
    expect(
      await errorCode(
        alphaIdentity.mutation(api.embeds.remove, { id: embedId, expectedOrgId: alpha.orgId }),
      ),
    ).toBe('unauthenticated');

    // Revocation is scoped to the session, not the account or its data: a new
    // session for the same user resolves to the same workspace and embed.
    const newSessionId = await t.run(async (ctx) => {
      const now = Date.now();
      const session = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: 'session',
          data: {
            expiresAt: now + 60 * 60 * 1000,
            token: `token-revoked-session-${now}`,
            createdAt: now,
            updatedAt: now,
            userId: alpha.userId,
            activeOrganizationId: alpha.orgId,
          },
        },
      });
      return session._id;
    });
    const reauthenticated = t.withIdentity(
      identity({ subject: alpha.userId, sessionId: newSessionId }),
    );
    expect(
      await reauthenticated.mutation(api.workspaces.ensure, { expectedOrgId: alpha.orgId }),
    ).toBe(workspaceId);
    expect(
      asList(await reauthenticated.query(api.embeds.list, { expectedOrgId: alpha.orgId })).map(
        (embed) => embed._id,
      ),
    ).toEqual([embedId]);
  });

  test('requires an active Better Auth organization and a current member record', async () => {
    const t = newTest();
    const noOrg = await seedTenant(t, {
      slug: 'no-active-org',
      role: 'admin',
      activeOrganization: false,
    });
    const noOrgIdentity = t.withIdentity(
      identity({ subject: noOrg.userId, sessionId: noOrg.sessionId }),
    );
    expect(
      await errorCode(
        noOrgIdentity.mutation(api.workspaces.ensure, { expectedOrgId: noOrg.orgId }),
      ),
    ).toBe('no_organization');
    expect(
      await errorCode(noOrgIdentity.query(api.embeds.list, { expectedOrgId: noOrg.orgId })),
    ).toBe('no_organization');

    const removed = await seedTenant(t, { slug: 'removed-member', role: 'admin' });
    await removeMember(t, removed.memberId);
    const removedIdentity = t.withIdentity(
      identity({ subject: removed.userId, sessionId: removed.sessionId }),
    );
    expect(
      await errorCode(
        removedIdentity.mutation(api.workspaces.ensure, { expectedOrgId: removed.orgId }),
      ),
    ).toBe('forbidden');
    expect(
      await errorCode(removedIdentity.query(api.embeds.list, { expectedOrgId: removed.orgId })),
    ).toBe('forbidden');
  });

  test('deleting the active organization fails closed despite its surviving member row', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'deleted-org', role: 'admin' });
    const alphaIdentity = t.withIdentity(
      identity({ subject: alpha.userId, sessionId: alpha.sessionId }),
    );

    await alphaIdentity.mutation(api.workspaces.ensure, { expectedOrgId: alpha.orgId });

    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'organization', where: [{ field: '_id', value: alpha.orgId }] },
      });
    });

    // The session still names the organization and its member row still exists,
    // but there is no organization record to resolve. No fallback is selected.
    expect(
      await errorCode(
        alphaIdentity.mutation(api.workspaces.ensure, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('forbidden');
    expect(
      await errorCode(alphaIdentity.query(api.embeds.list, { expectedOrgId: alpha.orgId })),
    ).toBe('forbidden');
  });

  test('rejects an unverified user even with a live session and membership', async () => {
    const t = newTest();
    const unverified = await seedTenant(t, {
      slug: 'unverified',
      role: 'admin',
      emailVerified: false,
    });
    const identityForUnverified = t.withIdentity(
      identity({ subject: unverified.userId, sessionId: unverified.sessionId }),
    );

    expect(
      await errorCode(
        identityForUnverified.mutation(api.workspaces.ensure, {
          expectedOrgId: unverified.orgId,
        }),
      ),
    ).toBe('unauthenticated');
  });

  test('an active organization without a current membership fails closed', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'outsider-alpha', role: 'admin' });
    const beta = await seedTenant(t, { slug: 'outsider-beta', role: 'admin' });

    await setActiveOrganization(t, alpha.sessionId, beta.orgId);
    const identityForAlpha = t.withIdentity(
      identity({ subject: alpha.userId, sessionId: alpha.sessionId }),
    );

    expect(
      await errorCode(
        identityForAlpha.mutation(api.workspaces.ensure, { expectedOrgId: beta.orgId }),
      ),
    ).toBe('forbidden');
  });

  test('only admins and owners read embed configuration; direct member reads are denied', async () => {
    const t = newTest();
    const adminSeed = await seedTenant(t, { slug: 'matrix-admin', role: 'admin' });
    const ownerSeed = await seedTenant(t, { slug: 'matrix-owner', role: 'owner' });
    const memberSeed = await seedTenant(t, { slug: 'matrix-member', role: 'member' });

    await addMember(t, {
      organizationId: adminSeed.orgId,
      userId: ownerSeed.userId,
      role: 'owner',
    });
    await addMember(t, {
      organizationId: adminSeed.orgId,
      userId: memberSeed.userId,
      role: 'member',
    });
    await setActiveOrganization(t, ownerSeed.sessionId, adminSeed.orgId);
    await setActiveOrganization(t, memberSeed.sessionId, adminSeed.orgId);

    const admin = t.withIdentity(
      identity({ subject: adminSeed.userId, sessionId: adminSeed.sessionId }),
    );
    const owner = t.withIdentity(
      identity({ subject: ownerSeed.userId, sessionId: ownerSeed.sessionId }),
    );
    const member = t.withIdentity(
      identity({ subject: memberSeed.userId, sessionId: memberSeed.sessionId }),
    );

    const adminEmbed = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Admin',
      origin: 'https://admin.example.com',
      metadata: { role: 'admin' },
    });

    // Admin and owner both see the same configuration.
    expect(
      asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId })).map(
        (embed) => embed._id,
      ),
    ).toEqual([adminEmbed]);
    expect(
      asList(await owner.query(api.embeds.list, { expectedOrgId: adminSeed.orgId })).map(
        (embed) => embed._id,
      ),
    ).toEqual([adminEmbed]);

    // A current member is authenticated and tenant-valid, but site
    // configuration and copy are admin-only in this MVP.
    expect(await errorCode(member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );

    // Member writes remain denied, and the owner retains write access.
    expect(
      await errorCode(
        member.mutation(api.embeds.create, {
          expectedOrgId: adminSeed.orgId,
          name: 'Member write',
          origin: 'https://member.example.com',
          metadata: {},
        }),
      ),
    ).toBe('forbidden');
    expect(
      await errorCode(
        member.mutation(api.embeds.remove, { id: adminEmbed, expectedOrgId: adminSeed.orgId }),
      ),
    ).toBe('forbidden');

    const ownerEmbed = await owner.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Owner',
      origin: 'https://owner.example.com',
      metadata: {},
    });
    expect(ownerEmbed).toBeDefined();
  });

  test('promotion, demotion, and removal of a member revalidate on the next request', async () => {
    const t = newTest();
    const adminSeed = await seedTenant(t, { slug: 'matrix-change-admin', role: 'admin' });
    const ownerSeed = await seedTenant(t, { slug: 'matrix-change-owner', role: 'owner' });
    const memberSeed = await seedTenant(t, { slug: 'matrix-change-member', role: 'member' });

    const ownerMemberId = await addMember(t, {
      organizationId: adminSeed.orgId,
      userId: ownerSeed.userId,
      role: 'owner',
    });
    const changingMemberId = await addMember(t, {
      organizationId: adminSeed.orgId,
      userId: memberSeed.userId,
      role: 'member',
    });
    await setActiveOrganization(t, memberSeed.sessionId, adminSeed.orgId);
    await setActiveOrganization(t, ownerSeed.sessionId, adminSeed.orgId);

    const member = t.withIdentity(
      identity({ subject: memberSeed.userId, sessionId: memberSeed.sessionId }),
    );

    // A plain member cannot read site configuration.
    expect(await errorCode(member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );

    // Promotion is effective on the next request, with no cached role.
    await setMemberRole(t, changingMemberId, 'admin');
    expect(await member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId })).toEqual([]);
    expect(
      await member.mutation(api.embeds.create, {
        expectedOrgId: adminSeed.orgId,
        name: 'Promoted',
        origin: 'https://promoted.example.com',
        metadata: {},
      }),
    ).toBeDefined();

    // Demotion is effective on the next request for both read and write.
    await setMemberRole(t, changingMemberId, 'member');
    expect(await errorCode(member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );
    expect(
      await errorCode(
        member.mutation(api.embeds.create, {
          expectedOrgId: adminSeed.orgId,
          name: 'Demoted',
          origin: 'https://demoted.example.com',
          metadata: {},
        }),
      ),
    ).toBe('forbidden');

    // Removing membership fails closed even though the session still names the
    // organization.
    await setMemberRole(t, changingMemberId, 'admin');
    await removeMember(t, changingMemberId);
    expect(await errorCode(member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );
    expect(
      await errorCode(
        member.mutation(api.embeds.create, {
          expectedOrgId: adminSeed.orgId,
          name: 'Removed',
          origin: 'https://removed.example.com',
          metadata: {},
        }),
      ),
    ).toBe('forbidden');

    // Owner demotion semantics follow the same current-membership rule:
    // owner -> admin keeps admin access, admin -> member loses it.
    const owner = t.withIdentity(
      identity({ subject: ownerSeed.userId, sessionId: ownerSeed.sessionId }),
    );
    await setMemberRole(t, ownerMemberId, 'admin');
    expect(
      asList(await owner.query(api.embeds.list, { expectedOrgId: adminSeed.orgId })),
    ).toHaveLength(1);

    await setMemberRole(t, ownerMemberId, 'member');
    expect(await errorCode(owner.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );
  });

  test('rejects stale organization assertions before any tenant read or write', async () => {
    const { t, alphaAdmin, betaAdmin, alphaAdminIdentity, alphaMemberIdentity, betaAdminIdentity } =
      await seededIdentities();

    const alphaWorkspace = await alphaAdminIdentity.mutation(api.workspaces.ensure, {
      expectedOrgId: alphaAdmin.orgId,
    });
    const betaWorkspace = await betaAdminIdentity.mutation(api.workspaces.ensure, {
      expectedOrgId: betaAdmin.orgId,
    });
    const alphaEmbed = await alphaAdminIdentity.mutation(api.embeds.create, {
      expectedOrgId: alphaAdmin.orgId,
      name: 'Alpha only',
      origin: 'https://alpha.example.com',
      metadata: { tenant: 'alpha' },
    });

    // The authenticated session still says alpha while the UI has already
    // switched its assertion to beta. The stale read returns null before any
    // configuration; writes fail before touching data.
    expect(
      await alphaAdminIdentity.query(api.embeds.list, { expectedOrgId: betaAdmin.orgId }),
    ).toBeNull();
    expect(
      await alphaMemberIdentity.query(api.embeds.list, { expectedOrgId: betaAdmin.orgId }),
    ).toBeNull();
    expect(
      await errorCode(
        alphaAdminIdentity.mutation(api.workspaces.ensure, { expectedOrgId: betaAdmin.orgId }),
      ),
    ).toBe('workspace_changed');
    expect(
      await errorCode(
        alphaAdminIdentity.mutation(api.embeds.create, {
          expectedOrgId: betaAdmin.orgId,
          name: 'Stale write',
          origin: 'https://stale.example.com',
          metadata: {},
        }),
      ),
    ).toBe('workspace_changed');
    expect(
      await errorCode(
        alphaAdminIdentity.mutation(api.embeds.remove, {
          id: alphaEmbed,
          expectedOrgId: betaAdmin.orgId,
        }),
      ),
    ).toBe('workspace_changed');

    expect(
      asList(await betaAdminIdentity.query(api.embeds.list, { expectedOrgId: betaAdmin.orgId })),
    ).toEqual([]);
    expect(
      asList(
        await alphaAdminIdentity.query(api.embeds.list, { expectedOrgId: alphaAdmin.orgId }),
      ).map((embed) => embed._id),
    ).toEqual([alphaEmbed]);

    const [workspaces, embeds] = await t.run(async (ctx) => {
      return [await ctx.db.query('workspaces').collect(), await ctx.db.query('embeds').collect()];
    });
    expect(workspaces.map((workspace) => workspace.orgId).sort()).toEqual(
      [alphaAdmin.orgId, betaAdmin.orgId].sort(),
    );
    expect(embeds.map((embed) => embed._id)).toEqual([alphaEmbed]);
    expect(alphaWorkspace).not.toBe(betaWorkspace);
  });

  test('role removal and organization switching revalidate on the next call', async () => {
    const { t, alphaAdmin, betaAdmin, alphaAdminIdentity } = await seededIdentities();
    const betaOrgId = await addOrganization(t, {
      userId: alphaAdmin.userId,
      slug: 'alpha-in-beta',
      role: 'admin',
    });

    const workspaceId = await alphaAdminIdentity.mutation(api.workspaces.ensure, {
      expectedOrgId: alphaAdmin.orgId,
    });
    const embedId = await alphaAdminIdentity.mutation(api.embeds.create, {
      expectedOrgId: alphaAdmin.orgId,
      name: 'Before switch',
      origin: 'https://before.example.com',
      metadata: {},
    });

    // Demote in place: the very next write must fail, with no cached role.
    await setMemberRole(t, alphaAdmin.memberId, 'member');
    expect(
      await errorCode(
        alphaAdminIdentity.mutation(api.embeds.create, {
          expectedOrgId: alphaAdmin.orgId,
          name: 'Demoted write',
          origin: 'https://demoted.example.com',
          metadata: {},
        }),
      ),
    ).toBe('forbidden');

    // Switch the session's active organization. The old assertion is stale
    // and returns null, while the new organization is independently validated.
    await setActiveOrganization(t, alphaAdmin.sessionId, betaOrgId);
    expect(
      await alphaAdminIdentity.query(api.embeds.list, { expectedOrgId: alphaAdmin.orgId }),
    ).toBeNull();
    expect(
      await errorCode(
        alphaAdminIdentity.mutation(api.workspaces.ensure, { expectedOrgId: alphaAdmin.orgId }),
      ),
    ).toBe('workspace_changed');

    const switchedWorkspace = await alphaAdminIdentity.mutation(api.workspaces.ensure, {
      expectedOrgId: betaOrgId,
    });
    expect(switchedWorkspace).not.toBe(workspaceId);
    expect(
      asList(await alphaAdminIdentity.query(api.embeds.list, { expectedOrgId: betaOrgId })),
    ).toEqual([]);

    // The previous organization's data is untouched.
    const oldEmbeds = await t.run(
      async (ctx) =>
        await ctx.db
          .query('embeds')
          .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspaceId))
          .collect(),
    );
    expect(oldEmbeds.map((embed) => embed._id)).toEqual([embedId]);
    expect(betaAdmin.orgId).not.toBe(betaOrgId);
  });

  test('resolves the exact current membership beyond 100 organizations', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'many-memberships', role: 'admin' });

    // Put the active organization beyond the old 100-row scan bound. The
    // compound organization+user index must still resolve the target exactly.
    for (let index = 0; index < 104; index++) {
      await addOrganization(t, {
        userId: seed.userId,
        slug: `many-membership-${index}`,
        role: 'member',
      });
    }
    const targetOrgId = await addOrganization(t, {
      userId: seed.userId,
      slug: 'many-membership-target',
      role: 'admin',
    });
    await setActiveOrganization(t, seed.sessionId, targetOrgId);

    // Prove the fixture: the old user-only scan bound would not see the target.
    const legacyScan = await t.run(
      async (ctx) =>
        await ctx.runQuery(components.betterAuth.adapter.findMany, {
          model: 'member',
          where: [{ field: 'userId', value: seed.userId }],
          paginationOpts: { numItems: 100, cursor: null },
        }),
    );
    const legacyRows = (legacyScan as { page: Array<{ organizationId: string }> }).page;
    expect(legacyRows.some((member) => member.organizationId === targetOrgId)).toBe(false);

    const identityForSeed = t.withIdentity(
      identity({ subject: seed.userId, sessionId: seed.sessionId }),
    );

    const workspaceId = await identityForSeed.mutation(api.workspaces.ensure, {
      expectedOrgId: targetOrgId,
    });
    expect(workspaceId).toBeDefined();
    expect(
      await identityForSeed.query(api.workspaces.current, { expectedOrgId: targetOrgId }),
    ).toEqual({ ready: true });
    expect(
      await identityForSeed.mutation(api.embeds.create, {
        expectedOrgId: targetOrgId,
        name: 'Beyond the scan bound',
        origin: 'https://many.example.com',
        metadata: {},
      }),
    ).toBeDefined();
  });

  test('fails closed on duplicate current-membership rows', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'duplicate-member', role: 'admin' });
    await addMember(t, {
      organizationId: seed.orgId,
      userId: seed.userId,
      role: 'admin',
    });

    const identityForSeed = t.withIdentity(
      identity({ subject: seed.userId, sessionId: seed.sessionId }),
    );

    expect(
      await errorCode(identityForSeed.query(api.embeds.list, { expectedOrgId: seed.orgId })),
    ).toBe('forbidden');
    expect(
      await errorCode(
        identityForSeed.mutation(api.workspaces.ensure, { expectedOrgId: seed.orgId }),
      ),
    ).toBe('forbidden');
  });

  test('rejects unsupported and repeated membership roles', async () => {
    const unsupportedRoles = ['viewer', 'owner,viewer', 'admin,admin', ''];
    for (const [index, role] of unsupportedRoles.entries()) {
      const t = newTest();
      const seed = await seedTenant(t, { slug: `unsupported-role-${index}`, role });
      const identityForSeed = t.withIdentity(
        identity({ subject: seed.userId, sessionId: seed.sessionId }),
      );

      expect(
        await errorCode(
          identityForSeed.query(api.embeds.list, { expectedOrgId: seed.orgId }),
          `role ${role}`,
        ),
      ).toBe('forbidden');
    }
  });
});

describe('workspaces.ensure', () => {
  test('is lazily idempotent for the first and subsequent organization members', async () => {
    const t = newTest();
    const alphaAdmin = await seedTenant(t, { slug: 'idem-alpha-admin', role: 'admin' });
    const alphaMember = await seedTenant(t, { slug: 'idem-alpha-member', role: 'member' });
    const otherAdmin = await seedTenant(t, { slug: 'idem-beta-admin', role: 'admin' });
    const admin = t.withIdentity(
      identity({ subject: alphaAdmin.userId, sessionId: alphaAdmin.sessionId }),
    );
    const member = t.withIdentity(
      identity({ subject: alphaMember.userId, sessionId: alphaMember.sessionId }),
    );
    const other = t.withIdentity(
      identity({ subject: otherAdmin.userId, sessionId: otherAdmin.sessionId }),
    );

    await addMember(t, {
      organizationId: alphaAdmin.orgId,
      userId: alphaMember.userId,
      role: 'member',
    });
    await setActiveOrganization(t, alphaMember.sessionId, alphaAdmin.orgId);

    const first = await admin.mutation(api.workspaces.ensure, { expectedOrgId: alphaAdmin.orgId });
    const second = await admin.mutation(api.workspaces.ensure, { expectedOrgId: alphaAdmin.orgId });
    const memberWorkspace = await member.mutation(api.workspaces.ensure, {
      expectedOrgId: alphaAdmin.orgId,
    });
    const otherWorkspace = await other.mutation(api.workspaces.ensure, {
      expectedOrgId: otherAdmin.orgId,
    });

    expect(second).toBe(first);
    expect(memberWorkspace).toBe(first);
    expect(otherWorkspace).not.toBe(first);

    const workspaces = await t.run(async (ctx) => await ctx.db.query('workspaces').collect());
    expect(workspaces).toHaveLength(2);
  });
});

describe('workspaces.current', () => {
  test('reports missing readiness without creating a workspace, then ready after ensure', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'readiness-alpha', role: 'member' });
    const identityForSeed = t.withIdentity(
      identity({ subject: seed.userId, sessionId: seed.sessionId }),
    );

    expect(
      await identityForSeed.query(api.workspaces.current, { expectedOrgId: seed.orgId }),
    ).toEqual({ ready: false });

    const before = await t.run(async (ctx) => await ctx.db.query('workspaces').collect());
    expect(before).toEqual([]);

    const workspaceId = await identityForSeed.mutation(api.workspaces.ensure, {
      expectedOrgId: seed.orgId,
    });
    expect(
      await identityForSeed.query(api.workspaces.current, { expectedOrgId: seed.orgId }),
    ).toEqual({ ready: true });

    const after = await t.run(async (ctx) => await ctx.db.query('workspaces').collect());
    expect(after.map((workspace) => workspace._id)).toEqual([workspaceId]);
  });

  test('is tenant-isolated and returns null for a stale organization assertion', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'readiness-alpha-2', role: 'admin' });
    const beta = await seedTenant(t, { slug: 'readiness-beta', role: 'admin' });
    const alphaIdentity = t.withIdentity(
      identity({ subject: alpha.userId, sessionId: alpha.sessionId }),
    );
    const betaIdentity = t.withIdentity(
      identity({ subject: beta.userId, sessionId: beta.sessionId }),
    );

    await alphaIdentity.mutation(api.workspaces.ensure, { expectedOrgId: alpha.orgId });

    expect(await betaIdentity.query(api.workspaces.current, { expectedOrgId: beta.orgId })).toEqual(
      { ready: false },
    );
    expect(
      await alphaIdentity.query(api.workspaces.current, { expectedOrgId: beta.orgId }),
    ).toBeNull();
  });

  test('fails closed without a session, active organization, or current membership', async () => {
    const t = newTest();
    expect(await errorCode(t.query(api.workspaces.current, { expectedOrgId: 'org_alpha' }))).toBe(
      'unauthenticated',
    );

    const noOrganization = await seedTenant(t, {
      slug: 'readiness-no-org',
      role: 'admin',
      activeOrganization: false,
    });
    const noOrgIdentity = t.withIdentity(
      identity({ subject: noOrganization.userId, sessionId: noOrganization.sessionId }),
    );
    expect(
      await errorCode(
        noOrgIdentity.query(api.workspaces.current, { expectedOrgId: noOrganization.orgId }),
      ),
    ).toBe('no_organization');

    const removed = await seedTenant(t, { slug: 'readiness-removed', role: 'admin' });
    await removeMember(t, removed.memberId);
    const removedIdentity = t.withIdentity(
      identity({ subject: removed.userId, sessionId: removed.sessionId }),
    );
    expect(
      await errorCode(
        removedIdentity.query(api.workspaces.current, { expectedOrgId: removed.orgId }),
      ),
    ).toBe('forbidden');
  });
});

describe('workspaces.sessionViewerAccess', () => {
  test('returns the literal true for owner, admin, and member in the live active organization', async () => {
    const t = newTest();
    const ownerSeed = await seedTenant(t, { slug: 'viewer-owner', role: 'owner' });
    const adminSeed = await seedTenant(t, { slug: 'viewer-admin', role: 'admin' });
    const memberSeed = await seedTenant(t, { slug: 'viewer-member', role: 'member' });

    await addMember(t, {
      organizationId: ownerSeed.orgId,
      userId: adminSeed.userId,
      role: 'admin',
    });
    await addMember(t, {
      organizationId: ownerSeed.orgId,
      userId: memberSeed.userId,
      role: 'member',
    });
    await setActiveOrganization(t, adminSeed.sessionId, ownerSeed.orgId);
    await setActiveOrganization(t, memberSeed.sessionId, ownerSeed.orgId);

    for (const seed of [ownerSeed, adminSeed, memberSeed]) {
      const caller = t.withIdentity(identity({ subject: seed.userId, sessionId: seed.sessionId }));
      const result = await caller.query(api.workspaces.sessionViewerAccess, {
        expectedOrgId: ownerSeed.orgId,
      });
      expect(result).toBe(true);
    }
  });

  test('rejects missing, forged, expired, revoked, and unverified sessions', async () => {
    const t = newTest();

    expect(
      await errorCode(t.query(api.workspaces.sessionViewerAccess, { expectedOrgId: 'org_alpha' })),
    ).toBe('unauthenticated');

    const alpha = await seedTenant(t, { slug: 'viewer-session-alpha', role: 'member' });
    const beta = await seedTenant(t, { slug: 'viewer-session-beta', role: 'member' });

    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: alpha.userId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('unauthenticated');

    // A real session id presented with a different subject is not accepted.
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: beta.userId, sessionId: alpha.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: beta.orgId }),
      ),
    ).toBe('unauthenticated');

    const expired = await seedTenant(t, {
      slug: 'viewer-expired',
      role: 'member',
      expiresAt: Date.now() - 1_000,
    });
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: expired.userId, sessionId: expired.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: expired.orgId }),
      ),
    ).toBe('unauthenticated');

    const unverified = await seedTenant(t, {
      slug: 'viewer-unverified',
      role: 'member',
      emailVerified: false,
    });
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: unverified.userId, sessionId: unverified.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: unverified.orgId }),
      ),
    ).toBe('unauthenticated');

    // Signing out deletes the session while the signed JWT can still be
    // replayed with the same session id.
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'session', where: [{ field: '_id', value: alpha.sessionId }] },
      });
    });
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: alpha.userId, sessionId: alpha.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('unauthenticated');

    const deletedUser = await seedTenant(t, { slug: 'viewer-deleted-user', role: 'member' });
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'user', where: [{ field: '_id', value: deletedUser.userId }] },
      });
    });
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: deletedUser.userId, sessionId: deletedUser.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: deletedUser.orgId }),
      ),
    ).toBe('unauthenticated');
  });

  test('rejects no active organization, revoked membership, deleted organization, and bad roles', async () => {
    const t = newTest();

    const noOrganization = await seedTenant(t, {
      slug: 'viewer-no-org',
      role: 'admin',
      activeOrganization: false,
    });
    expect(
      await errorCode(
        t
          .withIdentity(
            identity({ subject: noOrganization.userId, sessionId: noOrganization.sessionId }),
          )
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: noOrganization.orgId }),
      ),
    ).toBe('no_organization');

    const removed = await seedTenant(t, { slug: 'viewer-removed', role: 'admin' });
    await removeMember(t, removed.memberId);
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: removed.userId, sessionId: removed.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: removed.orgId }),
      ),
    ).toBe('forbidden');

    const deletedOrganization = await seedTenant(t, {
      slug: 'viewer-deleted-org',
      role: 'admin',
    });
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: {
          model: 'organization',
          where: [{ field: '_id', value: deletedOrganization.orgId }],
        },
      });
    });
    expect(
      await errorCode(
        t
          .withIdentity(
            identity({
              subject: deletedOrganization.userId,
              sessionId: deletedOrganization.sessionId,
            }),
          )
          .query(api.workspaces.sessionViewerAccess, {
            expectedOrgId: deletedOrganization.orgId,
          }),
      ),
    ).toBe('forbidden');

    const duplicate = await seedTenant(t, { slug: 'viewer-duplicate', role: 'admin' });
    await addMember(t, {
      organizationId: duplicate.orgId,
      userId: duplicate.userId,
      role: 'admin',
    });
    expect(
      await errorCode(
        t
          .withIdentity(identity({ subject: duplicate.userId, sessionId: duplicate.sessionId }))
          .query(api.workspaces.sessionViewerAccess, { expectedOrgId: duplicate.orgId }),
      ),
    ).toBe('forbidden');

    for (const [index, role] of ['viewer', 'admin,admin', ''].entries()) {
      const unsupported = await seedTenant(t, {
        slug: `viewer-role-${index}`,
        role,
      });
      expect(
        await errorCode(
          t
            .withIdentity(
              identity({ subject: unsupported.userId, sessionId: unsupported.sessionId }),
            )
            .query(api.workspaces.sessionViewerAccess, { expectedOrgId: unsupported.orgId }),
        ),
      ).toBe('forbidden');
    }
  });

  test('never selects a tenant from expectedOrgId and enforces the switch pin', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'viewer-switch-alpha', role: 'admin' });
    const betaOrgId = await addOrganization(t, {
      userId: alpha.userId,
      slug: 'viewer-switch-beta',
      role: 'admin',
    });
    const beta = await seedTenant(t, { slug: 'viewer-switch-other', role: 'admin' });

    const caller = t.withIdentity(identity({ subject: alpha.userId, sessionId: alpha.sessionId }));

    // The user is a member of both organizations, but only the active one is
    // authorized. expectedOrgId is an equality pin, never a selector.
    expect(
      await errorCode(
        caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: betaOrgId }),
      ),
    ).toBe('workspace_changed');
    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
    ).toBe(true);

    await setActiveOrganization(t, alpha.sessionId, betaOrgId);
    expect(
      await errorCode(
        caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('workspace_changed');
    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: betaOrgId }),
    ).toBe(true);

    // The other organization's assertion can never reach alpha's active tenant.
    const other = t.withIdentity(identity({ subject: beta.userId, sessionId: beta.sessionId }));
    expect(
      await errorCode(
        other.query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('workspace_changed');
    expect(
      await other.query(api.workspaces.sessionViewerAccess, { expectedOrgId: beta.orgId }),
    ).toBe(true);
  });

  test('switching organizations grants only the newly active organization', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'viewer-switch-in-alpha', role: 'member' });
    const betaOrgId = await addOrganization(t, {
      userId: alpha.userId,
      slug: 'viewer-switch-in-beta',
      role: 'member',
    });
    const caller = t.withIdentity(identity({ subject: alpha.userId, sessionId: alpha.sessionId }));

    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
    ).toBe(true);
    expect(
      await errorCode(
        caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: betaOrgId }),
      ),
    ).toBe('workspace_changed');

    await setActiveOrganization(t, alpha.sessionId, betaOrgId);
    expect(
      await errorCode(
        caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: alpha.orgId }),
      ),
    ).toBe('workspace_changed');
    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: betaOrgId }),
    ).toBe(true);
  });

  test('revalidates role changes and membership revocation on the next request', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'viewer-role-change', role: 'member' });
    const caller = t.withIdentity(identity({ subject: seed.userId, sessionId: seed.sessionId }));

    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: seed.orgId }),
    ).toBe(true);

    await setMemberRole(t, seed.memberId, 'owner');
    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: seed.orgId }),
    ).toBe(true);

    await setMemberRole(t, seed.memberId, 'admin');
    expect(
      await caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: seed.orgId }),
    ).toBe(true);

    await setMemberRole(t, seed.memberId, 'member');
    await removeMember(t, seed.memberId);
    expect(
      await errorCode(
        caller.query(api.workspaces.sessionViewerAccess, { expectedOrgId: seed.orgId }),
      ),
    ).toBe('forbidden');
  });
});

describe('embeds', () => {
  async function alphaAdminFixture() {
    const t = newTest();
    const adminSeed = await seedTenant(t, { slug: 'embed-admin', role: 'admin' });
    const memberSeed = await seedTenant(t, { slug: 'embed-member', role: 'member' });
    const admin = t.withIdentity(
      identity({ subject: adminSeed.userId, sessionId: adminSeed.sessionId }),
    );
    const member = t.withIdentity(
      identity({ subject: memberSeed.userId, sessionId: memberSeed.sessionId }),
    );
    return { t, admin, member, adminSeed, memberSeed };
  }

  test('admins create embeds and read the configuration, while members are denied', async () => {
    const { t, admin, member, adminSeed, memberSeed } = await alphaAdminFixture();

    const embedId = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: '  Checkout  ',
      origin: 'HTTPS://Example.com/',
      metadata: {
        environment: 'production',
        'feature.checkout': 'enabled',
      },
    });

    await addMember(t, {
      organizationId: adminSeed.orgId,
      userId: memberSeed.userId,
      role: 'member',
    });
    await setActiveOrganization(t, memberSeed.sessionId, adminSeed.orgId);

    const list = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    expect(list).toEqual([
      {
        _id: embedId,
        name: 'Checkout',
        origin: 'https://example.com',
        publicKey: expect.any(String),
        metadata: {
          environment: 'production',
          'feature.checkout': 'enabled',
        },
        createdAt: expect.any(Number),
        installToken: null,
      },
    ]);

    // The member is a real current member of the same organization, but the
    // list DTO contains site configuration and copy that this MVP restricts to
    // admins and owners.
    expect(await errorCode(member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );
    expect(
      await errorCode(
        member.mutation(api.embeds.create, {
          expectedOrgId: adminSeed.orgId,
          name: 'Member write',
          origin: 'https://member.example.com',
          metadata: {},
        }),
      ),
    ).toBe('forbidden');
  });

  test('scopes lists and revocation to the active organization', async () => {
    const t = newTest();
    const alphaSeed = await seedTenant(t, { slug: 'scope-alpha', role: 'admin' });
    const betaSeed = await seedTenant(t, { slug: 'scope-beta', role: 'admin' });
    const alpha = t.withIdentity(
      identity({ subject: alphaSeed.userId, sessionId: alphaSeed.sessionId }),
    );
    const beta = t.withIdentity(
      identity({ subject: betaSeed.userId, sessionId: betaSeed.sessionId }),
    );

    const alphaId = await alpha.mutation(api.embeds.create, {
      expectedOrgId: alphaSeed.orgId,
      name: 'Alpha',
      origin: 'https://alpha.example.com',
      metadata: {},
    });
    const betaId = await beta.mutation(api.embeds.create, {
      expectedOrgId: betaSeed.orgId,
      name: 'Beta',
      origin: 'https://beta.example.com',
      metadata: {},
    });

    expect(
      asList(await alpha.query(api.embeds.list, { expectedOrgId: alphaSeed.orgId })).map(
        (embed) => embed._id,
      ),
    ).toEqual([alphaId]);
    expect(
      asList(await beta.query(api.embeds.list, { expectedOrgId: betaSeed.orgId })).map(
        (embed) => embed._id,
      ),
    ).toEqual([betaId]);

    expect(
      await errorCode(
        alpha.mutation(api.embeds.remove, { id: betaId, expectedOrgId: alphaSeed.orgId }),
      ),
    ).toBe('not_found');
    expect(
      asList(await beta.query(api.embeds.list, { expectedOrgId: betaSeed.orgId })).map(
        (embed) => embed._id,
      ),
    ).toEqual([betaId]);
  });

  test('only admins/owners may revoke, and revocation disables public configuration', async () => {
    const { t, admin, member, adminSeed, memberSeed } = await alphaAdminFixture();

    const embedId = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Docs',
      origin: 'https://docs.example.com',
      metadata: { team: 'platform' },
    });
    const [embed] = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    const publicArgs = { publicKey: embed.publicKey, origin: 'https://docs.example.com' };

    expect(await t.query(api.embeds.publicConfig, publicArgs)).toEqual({
      metadata: { team: 'platform' },
    });

    expect(
      await errorCode(
        t.mutation(api.embeds.remove, { id: embedId, expectedOrgId: adminSeed.orgId }),
      ),
    ).toBe('unauthenticated');
    const noOrganization = await seedTenant(t, {
      slug: 'remove-no-org',
      role: 'admin',
      activeOrganization: false,
    });
    const noOrgIdentity = t.withIdentity(
      identity({ subject: noOrganization.userId, sessionId: noOrganization.sessionId }),
    );
    expect(
      await errorCode(
        noOrgIdentity.mutation(api.embeds.remove, {
          id: embedId,
          expectedOrgId: noOrganization.orgId,
        }),
      ),
    ).toBe('no_organization');
    expect(
      await errorCode(
        member.mutation(api.embeds.remove, { id: embedId, expectedOrgId: memberSeed.orgId }),
      ),
    ).toBe('forbidden');
    expect(await t.query(api.embeds.publicConfig, publicArgs)).not.toBeNull();

    expect(
      await admin.mutation(api.embeds.remove, { id: embedId, expectedOrgId: adminSeed.orgId }),
    ).toEqual({ removed: true });
    expect(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId })).toEqual([]);
    expect(await t.query(api.embeds.publicConfig, publicArgs)).toBeNull();
    expect(
      await errorCode(
        admin.mutation(api.embeds.remove, { id: embedId, expectedOrgId: adminSeed.orgId }),
      ),
    ).toBe('not_found');
  });

  test('publicConfig returns only metadata for the exact stored origin', async () => {
    const { t, admin, adminSeed } = await alphaAdminFixture();
    await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Bootstrap',
      origin: 'http://localhost:5173',
      metadata: { theme: 'dark' },
    });

    const [embed] = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    const args = { publicKey: embed.publicKey, origin: 'http://localhost:5173' };

    const config = await t.query(api.embeds.publicConfig, args);
    expect(config).toEqual({ metadata: { theme: 'dark' } });
    expect(Object.keys(config ?? {}).sort()).toEqual(['metadata']);
    expect(JSON.stringify(config)).not.toContain('workspace');
    expect(JSON.stringify(config)).not.toContain('organization');

    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: embed.publicKey,
        origin: 'http://localhost:5174',
      }),
    ).toBeNull();
    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: 'pk_does_not_exist_but_is_long_enough',
        origin: 'http://localhost:5173',
      }),
    ).toBeNull();
    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: 'not-a-public-key',
        origin: 'http://localhost:5173',
      }),
    ).toBeNull();
    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: embed.publicKey,
        origin: 'http://localhost:5173/path',
      }),
    ).toBeNull();
    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: embed.publicKey,
        origin: 'not a url',
      }),
    ).toBeNull();
  });

  test('rejects non-canonical and non-loopback plain-HTTP origins', async () => {
    const { admin, adminSeed } = await alphaAdminFixture();

    const invalidOrigins = [
      'http://example.com',
      'https://example.com/path',
      'https://example.com?query=1',
      'https://example.com#fragment',
      'https://user:password@example.com',
      'http://*.example.com',
      'https://*.*.example.com',
      'ftp://example.com',
      ' https://example.com',
      'not a url',
      '',
    ];

    for (const origin of invalidOrigins) {
      expect(
        await errorCode(
          admin.mutation(api.embeds.create, {
            expectedOrgId: adminSeed.orgId,
            name: 'Invalid',
            origin,
            metadata: {},
          }),
        ),
      ).toBe('invalid_origin');
    }

    for (const origin of [
      'https://example.com',
      'https://*.Example.com/',
      'http://localhost:5173',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
    ]) {
      const id = await admin.mutation(api.embeds.create, {
        expectedOrgId: adminSeed.orgId,
        name: origin,
        origin,
        metadata: {},
      });
      expect(id).toBeDefined();
    }

    const stored = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    expect(stored.map((embed) => embed.origin).sort()).toEqual(
      [
        'https://*.example.com',
        'http://[::1]:3000',
        'http://127.0.0.1:3000',
        'http://localhost:5173',
        'https://example.com',
      ].sort(),
    );
  });

  test('matches a wildcard site only for concrete HTTPS direct subdomains', async () => {
    vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', CAPTURE_SIGNING_SECRET);
    const { t, admin, adminSeed } = await alphaAdminFixture();
    await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Wildcard',
      origin: 'https://*.example.com',
      metadata: { plan: 'team' },
    });
    const [embed] = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));

    for (const origin of ['https://app.example.com', 'https://checkout.example.com']) {
      expect(
        await t.query(api.embeds.publicConfig, { publicKey: embed.publicKey, origin }),
      ).toEqual({ metadata: { plan: 'team' } });
    }
    for (const origin of [
      'https://example.com',
      'https://a.b.example.com',
      'http://app.example.com',
      'https://app.example.com:8443',
      'https://*.example.com',
    ]) {
      expect(
        await t.query(api.embeds.publicConfig, { publicKey: embed.publicKey, origin }),
      ).toBeNull();
    }
    expect(embed.installToken).toMatch(/^s1_/);
  });

  test('validates metadata bounds and shape', async () => {
    const { admin, adminSeed } = await alphaAdminFixture();

    const tooManyEntries = Object.fromEntries(
      Array.from({ length: MAX_METADATA_ENTRIES + 1 }, (_, index) => [`k${index}`, 'v']),
    );
    const tooLargeValue = 'x'.repeat(MAX_METADATA_VALUE_LENGTH + 1);
    const oversizedTotal = Object.fromEntries(
      Array.from({ length: MAX_METADATA_ENTRIES }, (_, index) => [
        `key${index}`,
        'x'.repeat(MAX_METADATA_VALUE_LENGTH),
      ]),
    );

    const invalidMetadata: Record<string, string>[] = [
      { 'bad key': 'value' },
      { '': 'value' },
      { constructor: 'value' },
      { prototype: 'value' },
      { key: tooLargeValue },
      { key: 'control\u0000character' },
      tooManyEntries,
      oversizedTotal,
    ];

    for (const [index, metadata] of invalidMetadata.entries()) {
      expect(
        await errorCode(
          admin.mutation(api.embeds.create, {
            expectedOrgId: adminSeed.orgId,
            name: 'Invalid metadata',
            origin: 'https://example.com',
            metadata,
          }),
          `invalid metadata ${index}: ${Object.keys(metadata).join(',')}`,
        ),
      ).toBe('invalid_metadata');
    }

    expect(() =>
      normalizeMetadata(JSON.parse('{"__proto__":"value"}') as Record<string, string>),
    ).toThrowError();

    const accepted = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Valid metadata',
      origin: 'https://example.com',
      metadata: {
        'release.version': '1.2.3',
        notes: 'line one\nline two',
      },
    });
    expect(accepted).toBeDefined();

    expect(new TextEncoder().encode(JSON.stringify(oversizedTotal)).byteLength).toBeGreaterThan(
      MAX_METADATA_BYTES,
    );
  });

  test('validates labels', async () => {
    const { admin, adminSeed } = await alphaAdminFixture();

    for (const name of ['', '   ', 'x'.repeat(81), 'bad\u0000label']) {
      expect(
        await errorCode(
          admin.mutation(api.embeds.create, {
            expectedOrgId: adminSeed.orgId,
            name,
            origin: 'https://example.com',
            metadata: {},
          }),
        ),
      ).toBe('invalid_name');
    }
  });

  test('bounds lists and refuses creation beyond the workspace cap', async () => {
    const { t, admin, adminSeed } = await alphaAdminFixture();
    const workspaceId = await admin.mutation(api.workspaces.ensure, {
      expectedOrgId: adminSeed.orgId,
    });

    await t.run(async (ctx) => {
      for (let index = 0; index < MAX_EMBEDS_PER_WORKSPACE + 5; index++) {
        await ctx.db.insert('embeds', {
          workspaceId,
          name: `Embed ${index}`,
          origin: 'https://example.com',
          publicKey: `pk_${String(index).padStart(24, '0')}`,
          metadata: {},
          createdAt: index,
          createdBy: adminSeed.userId,
        });
      }
    });

    const listed = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    expect(listed).toHaveLength(MAX_EMBEDS_PER_WORKSPACE);

    expect(
      await errorCode(
        admin.mutation(api.embeds.create, {
          expectedOrgId: adminSeed.orgId,
          name: 'Over the limit',
          origin: 'https://example.com',
          metadata: {},
        }),
      ),
    ).toBe('limit_reached');
  });

  test('admin list derives a distinct site capability and keeps it out of public output', async () => {
    vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', CAPTURE_SIGNING_SECRET);
    const { t, admin, member, adminSeed, memberSeed } = await alphaAdminFixture();

    const firstId = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'First',
      origin: 'https://first.example.com',
      metadata: {},
    });
    const secondId = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Second',
      origin: 'https://second.example.com',
      metadata: {},
    });

    const list = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    const first = list.find((embed) => embed._id === firstId)!;
    const second = list.find((embed) => embed._id === secondId)!;

    expect(first.installToken).toMatch(/^s1_/);
    expect(second.installToken).toMatch(/^s1_/);
    expect(first.installToken).not.toBe(second.installToken);

    const parsed = parseCaptureCapability(first.installToken!);
    expect(parsed?.publicKey).toBe(first.publicKey);
    expect(
      await verifyCaptureCapability(CAPTURE_SIGNING_SECRET, first.installToken!, {
        publicKey: first.publicKey,
        origin: first.origin,
        orgId: adminSeed.orgId,
      }),
    ).toBe(true);
    expect(
      await verifyCaptureCapability(CAPTURE_SIGNING_SECRET, first.installToken!, {
        publicKey: first.publicKey,
        origin: second.origin,
        orgId: adminSeed.orgId,
      }),
    ).toBe(false);
    expect(
      await verifyCaptureCapability(CAPTURE_SIGNING_SECRET, first.installToken!, {
        publicKey: first.publicKey,
        origin: first.origin,
        orgId: 'org_other',
      }),
    ).toBe(false);

    const publicConfig = await t.query(api.embeds.publicConfig, {
      publicKey: first.publicKey,
      origin: first.origin,
    });
    expect(Object.keys(publicConfig ?? {}).sort()).toEqual(['metadata']);
    expect(JSON.stringify(publicConfig)).not.toContain(first.installToken);
    expect(JSON.stringify(publicConfig)).not.toContain('s1_');
    expect(JSON.stringify(first.metadata)).not.toContain(first.installToken);

    // A current member of the same organization still receives no site config
    // or capability from this admin-only query.
    await addMember(t, {
      organizationId: adminSeed.orgId,
      userId: memberSeed.userId,
      role: 'member',
    });
    await setActiveOrganization(t, memberSeed.sessionId, adminSeed.orgId);
    expect(await errorCode(member.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }))).toBe(
      'forbidden',
    );

    // Without a signing key the list stays available but cannot issue a token.
    vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', '');
    const unconfigured = asList(
      await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }),
    );
    expect(unconfigured.every((embed) => embed.installToken === null)).toBe(true);
  });

  test('publicConfig returns null immediately when the owning workspace is deleted', async () => {
    const { t, admin, adminSeed } = await alphaAdminFixture();

    await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Orphaned by workspace deletion',
      origin: 'https://workspace-deleted.example.com',
      metadata: { state: 'live' },
    });
    const [embed] = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    const publicArgs = {
      publicKey: embed.publicKey,
      origin: 'https://workspace-deleted.example.com',
    };
    expect(await t.query(api.embeds.publicConfig, publicArgs)).toEqual({
      metadata: { state: 'live' },
    });

    const workspaceId = await admin.mutation(api.workspaces.ensure, {
      expectedOrgId: adminSeed.orgId,
    });
    await t.run(async (ctx) => {
      await ctx.db.delete('workspaces', workspaceId);
    });

    // The embed row is still present, but it no longer has a live workspace.
    expect(await t.query(api.embeds.publicConfig, publicArgs)).toBeNull();
  });

  test('publicConfig returns null when the owning organization is deleted', async () => {
    const { t, admin, adminSeed } = await alphaAdminFixture();

    await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Orphaned by organization deletion',
      origin: 'https://organization-deleted.example.com',
      metadata: { state: 'live' },
    });
    const [embed] = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));
    const publicArgs = {
      publicKey: embed.publicKey,
      origin: 'https://organization-deleted.example.com',
    };
    expect(await t.query(api.embeds.publicConfig, publicArgs)).toEqual({
      metadata: { state: 'live' },
    });

    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'organization', where: [{ field: '_id', value: adminSeed.orgId }] },
      });
    });

    // The workspace row survives without application-level cascade, but the
    // Better Auth organization is the tenant source of truth and is gone.
    const workspaces = await t.run(async (ctx) => await ctx.db.query('workspaces').collect());
    expect(workspaces).toHaveLength(1);
    expect(await t.query(api.embeds.publicConfig, publicArgs)).toBeNull();
  });

  test('publicConfig is safe without authentication but never exposes data on a mismatch', async () => {
    const { t, admin, adminSeed } = await alphaAdminFixture();

    const embedId = await admin.mutation(api.embeds.create, {
      expectedOrgId: adminSeed.orgId,
      name: 'Alpha only',
      origin: 'https://alpha.example.com',
      metadata: { tenant: 'alpha' },
    });
    const [embed] = asList(await admin.query(api.embeds.list, { expectedOrgId: adminSeed.orgId }));

    expect(embedId).toBeDefined();
    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: embed.publicKey,
        origin: 'https://beta.example.com',
      }),
    ).toBeNull();
    expect(
      await t.query(api.embeds.publicConfig, {
        publicKey: embed.publicKey,
        origin: 'https://alpha.example.com',
      }),
    ).toEqual({ metadata: { tenant: 'alpha' } });
  });
});

describe('Better Auth HTTP surface', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('fails closed before Better Auth when SITE_URL is absent or invalid', async () => {
    const t = newTest();

    vi.stubEnv('SITE_URL', '');
    const missing = await t.fetch('/api/auth/get-session');
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ error: 'Authentication is not configured.' });

    vi.stubEnv('SITE_URL', 'ftp://portal.test');
    const invalid = await t.fetch('/api/auth/get-session');
    expect(invalid.status).toBe(503);
  });
});

describe('Better Auth rate limiting', () => {
  test('persists counters in the local rateLimit table and queries by key', async () => {
    const t = newTest();
    const key = '203.0.113.10|/sign-in/email';

    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: 'rateLimit',
          data: { key, count: 1, lastRequest: Date.now() },
        },
      });
    });

    const row = await t.query(components.betterAuth.adapter.findOne, {
      model: 'rateLimit',
      where: [{ field: 'key', value: key }],
    });
    expect(row).toMatchObject({ key, count: 1, lastRequest: expect.any(Number) });
  });
});

describe('Better Auth email links', () => {
  test('invitation links are canonical, encoded, and built from SITE_URL', () => {
    expect(buildAcceptInvitationUrl(PORTAL_ORIGIN, 'inv_123')).toBe(
      'https://portal.test/accept-invitation?invitationId=inv_123',
    );
    expect(buildAcceptInvitationUrl(PORTAL_ORIGIN, 'inv 1&2')).toBe(
      'https://portal.test/accept-invitation?invitationId=inv+1%262',
    );
    expect(() => buildAcceptInvitationUrl('ftp://portal.test', 'inv_123')).toThrow();

    const invitation = buildInvitationEmail({
      siteUrl: PORTAL_ORIGIN,
      invitationId: 'inv_123',
      email: 'invitee@example.test',
      organizationName: 'Acme',
    });
    expect(invitation.to).toBe('invitee@example.test');
    expect(invitation.subject).toBe('Join Acme on Highlite');
    expect(invitation.text).toContain('https://portal.test/accept-invitation?invitationId=inv_123');
  });

  test('verification and reset callbacks are allowlisted to the SITE_URL origin', () => {
    const verification = buildVerificationEmail({
      siteUrl: PORTAL_ORIGIN,
      email: 'person@example.test',
      callbackUrl: `${PORTAL_ORIGIN}/verify-email?token=abc`,
    });
    expect(verification.text).toContain('https://portal.test/verify-email?token=abc');

    const reset = buildPasswordResetEmail({
      siteUrl: PORTAL_ORIGIN,
      email: 'person@example.test',
      callbackUrl: `${PORTAL_ORIGIN}/reset-password?token=abc`,
    });
    expect(reset.text).toContain('https://portal.test/reset-password?token=abc');

    expect(() =>
      buildVerificationEmail({
        siteUrl: PORTAL_ORIGIN,
        email: 'person@example.test',
        callbackUrl: 'https://attacker.test/verify-email?token=abc',
      }),
    ).toThrow(/outside the configured SITE_URL origin/);
    expect(() =>
      buildPasswordResetEmail({
        siteUrl: PORTAL_ORIGIN,
        email: 'person@example.test',
        callbackUrl: 'https://portal.test.evil.test/reset-password?token=abc',
      }),
    ).toThrow(/outside the configured SITE_URL origin/);
    expect(() =>
      buildPasswordResetEmail({
        siteUrl: PORTAL_ORIGIN,
        email: 'person@example.test',
        callbackUrl: 'javascript:alert(1)',
      }),
    ).toThrow();
  });
});
