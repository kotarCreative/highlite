import { convexTest } from 'convex-test';
import { makeSignature } from 'better-auth/crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const sendAuthEmail = vi.fn(async () => undefined);

vi.mock('./lib/mail', () => ({
  sendAuthEmail: (...args: Parameters<typeof sendAuthEmail>) => sendAuthEmail(...args),
}));

import { components } from './_generated/api';
import schema from './schema';
import betterAuthSchema from './betterAuth/schema';
import { createHttpAuth } from './auth';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const SECRET = 'test-only-better-auth-secret-0123456789abcdef';
const ORIGIN = 'https://portal.test';

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;
type Role = 'member' | 'admin' | 'owner';

type Actor = {
  userId: string;
  memberId: string;
  organizationId: string;
  token: string;
};

async function seedOrganization(t: Test): Promise<string> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organization = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'organization',
        data: { name: 'Acme', slug: `acme-${now}`, createdAt: now },
      },
    });
    return organization._id as string;
  });
}

async function seedMember(
  t: Test,
  options: { slug: string; role: Role; organizationId: string },
): Promise<Actor> {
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
    const member = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'member',
        data: {
          organizationId: options.organizationId,
          userId: user._id,
          role: options.role,
          createdAt: now,
        },
      },
    });
    const token = `token-${options.slug}-${now}`;
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: {
          expiresAt: now + 60 * 60 * 1000,
          token,
          createdAt: now,
          updatedAt: now,
          userId: user._id,
          activeOrganizationId: options.organizationId,
        },
      },
    });
    return {
      userId: user._id as string,
      memberId: member._id as string,
      organizationId: options.organizationId,
      token,
    };
  });
}

async function signedCookie(token: string): Promise<string> {
  const signed = `${token}.${await makeSignature(token, SECRET)}`;
  const value = encodeURIComponent(signed);
  // Better Auth selects the cookie name from the deployment URL; send both
  // forms so the test exercises the real handler without guessing its prefix.
  return `better-auth.session_token=${value}; __Secure-better-auth.session_token=${value}`;
}

async function endpoint(
  t: Test,
  options: {
    path: string;
    actor: Actor;
    body: Record<string, unknown>;
  },
): Promise<{ status: number; body: unknown }> {
  return await t.run(async (ctx) => {
    const auth = createHttpAuth(ctx as never);
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth${options.path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: await signedCookie(options.actor.token),
          origin: ORIGIN,
        },
        body: JSON.stringify({
          ...options.body,
          organizationId: options.actor.organizationId,
        }),
      }),
    );
    return { status: response.status, body: await response.json().catch(() => null) };
  });
}

async function invite(
  t: Test,
  actor: Actor,
  role: Role,
  email: string,
): Promise<{ status: number; body: unknown }> {
  return await endpoint(t, {
    path: '/organization/invite-member',
    actor,
    body: { email, role, resend: true },
  });
}

async function pendingInvitations(t: Test) {
  const result = await t.run(async (ctx) => {
    return await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: 'invitation',
      paginationOpts: { numItems: 20, cursor: null },
    });
  });
  return result.page as Array<{ role: string }>;
}

beforeEach(() => {
  vi.stubEnv('SITE_URL', ORIGIN);
  vi.stubEnv('BETTER_AUTH_SECRET', SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  sendAuthEmail.mockClear();
});

describe('organization role endpoints', () => {
  test('admins and owners can invite a new admin', async () => {
    const t = newTest();
    const organizationId = await seedOrganization(t);
    const owner = await seedMember(t, { slug: 'owner', role: 'owner', organizationId });
    const admin = await seedMember(t, { slug: 'admin', role: 'admin', organizationId });

    const ownerInvite = await invite(t, owner, 'admin', 'invited-by-owner@example.test');
    expect(ownerInvite.status).toBe(200);
    expect(ownerInvite.body).toMatchObject({ role: 'admin', organizationId });

    const adminInvite = await invite(t, admin, 'admin', 'invited-by-admin@example.test');
    expect(adminInvite.status).toBe(200);
    expect(adminInvite.body).toMatchObject({ role: 'admin', organizationId });

    expect(sendAuthEmail).toHaveBeenCalledTimes(2);
    expect((await pendingInvitations(t)).map((row) => row.role)).toEqual(['admin', 'admin']);
  });

  test('members cannot invite, and an admin cannot grant the owner role', async () => {
    const t = newTest();
    const organizationId = await seedOrganization(t);
    const owner = await seedMember(t, { slug: 'owner', role: 'owner', organizationId });
    const admin = await seedMember(t, { slug: 'admin', role: 'admin', organizationId });
    const member = await seedMember(t, { slug: 'member', role: 'member', organizationId });

    const memberInvite = await invite(t, member, 'admin', 'member-invite@example.test');
    expect(memberInvite.status).toBe(403);
    expect(sendAuthEmail).not.toHaveBeenCalled();

    const adminOwnerInvite = await invite(t, admin, 'owner', 'admin-owner@example.test');
    expect(adminOwnerInvite.status).toBe(403);
    expect(sendAuthEmail).not.toHaveBeenCalled();

    const ownerOwnerInvite = await invite(t, owner, 'owner', 'owner-owner@example.test');
    expect(ownerOwnerInvite.status).toBe(200);
    expect(sendAuthEmail).toHaveBeenCalledTimes(1);
  });

  test('admins can promote a member to admin while owner changes stay owner-only', async () => {
    const t = newTest();
    const organizationId = await seedOrganization(t);
    const owner = await seedMember(t, { slug: 'owner', role: 'owner', organizationId });
    const admin = await seedMember(t, { slug: 'admin', role: 'admin', organizationId });
    const member = await seedMember(t, { slug: 'member', role: 'member', organizationId });

    const memberPromote = await endpoint(t, {
      path: '/organization/update-member-role',
      actor: member,
      body: { memberId: member.memberId, role: 'admin' },
    });
    expect(memberPromote.status).toBe(403);

    const promote = await endpoint(t, {
      path: '/organization/update-member-role',
      actor: admin,
      body: { memberId: member.memberId, role: 'admin' },
    });
    expect(promote.status).toBe(200);
    expect(promote.body).toMatchObject({ role: 'admin' });

    const ownerGrant = await endpoint(t, {
      path: '/organization/update-member-role',
      actor: admin,
      body: { memberId: member.memberId, role: 'owner' },
    });
    expect(ownerGrant.status).toBe(403);

    const ownerDemote = await endpoint(t, {
      path: '/organization/update-member-role',
      actor: admin,
      body: { memberId: owner.memberId, role: 'member' },
    });
    expect(ownerDemote.status).toBe(403);

    const ownerPromote = await endpoint(t, {
      path: '/organization/update-member-role',
      actor: owner,
      body: { memberId: member.memberId, role: 'owner' },
    });
    expect(ownerPromote.status).toBe(200);
    expect(ownerPromote.body).toMatchObject({ role: 'owner' });
  });
});
