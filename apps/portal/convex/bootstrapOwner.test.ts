import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

type Mail = { to: string; subject: string; text: string };

const sendAuthEmail = vi.fn(async (_message: Mail) => undefined);

vi.mock('./lib/mail', () => ({
  sendAuthEmail: (...args: Parameters<typeof sendAuthEmail>) => sendAuthEmail(...args),
}));

import { components, internal } from './_generated/api';
import { createAuth, createHttpAuth } from './auth';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const SECRET = 'test-only-better-auth-secret-0123456789abcdef';
const ORIGIN = 'https://portal.test';
const OWNER_EMAIL = 'operator-owner@example.test';
const OWNER_PASSWORD = 'test-owner-password-0123456789';

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;

function configure(overrides: { email?: string; password?: string; secret?: string } = {}) {
  vi.stubEnv('SITE_URL', ORIGIN);
  vi.stubEnv('BETTER_AUTH_SECRET', overrides.secret ?? SECRET);
  vi.stubEnv('HIGHLITE_BOOTSTRAP_OWNER_EMAIL', overrides.email ?? OWNER_EMAIL);
  vi.stubEnv('HIGHLITE_BOOTSTRAP_OWNER_PASSWORD', overrides.password ?? OWNER_PASSWORD);
}

async function runBootstrap(t: Test) {
  return await t.action(internal.bootstrapOwner.bootstrapOwner, {});
}

async function listRows(
  t: Test,
  model: 'user' | 'account' | 'session' | 'organization' | 'member',
) {
  return await t.run(async (ctx) => {
    const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model,
      paginationOpts: { numItems: 50, cursor: null },
    });
    return result.page as Array<Record<string, any>>;
  });
}

async function passwordMatches(t: Test, hash: string, password: string): Promise<boolean> {
  return await t.run(async (ctx) => {
    const auth = createAuth(ctx as never);
    const authContext = await auth.$context;
    return await authContext.password.verify({ hash, password });
  });
}

async function publicSignUp(t: Test, email: string, password: string, name: string) {
  await t.run(async (ctx) => {
    const auth = createHttpAuth(ctx as never);
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ email, password, name }),
      }),
    );
    expect(response.status).toBe(200);
  });
}

async function signIn(t: Test, email: string, password: string): Promise<number> {
  return await t.run(async (ctx) => {
    const auth = createHttpAuth(ctx as never);
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ email, password }),
      }),
    );
    return response.status;
  });
}

beforeEach(() => {
  configure();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  sendAuthEmail.mockClear();
});

describe('operator owner bootstrap', () => {
  test('creates one verified credential account without mail, a session, or a role', async () => {
    const t = newTest();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const result = await runBootstrap(t);

    expect(result).toEqual({ status: 'created' });
    expect(sendAuthEmail).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    const users = await listRows(t, 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      email: OWNER_EMAIL,
      emailVerified: true,
      name: 'Owner',
    });

    const accounts = await listRows(t, 'account');
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ providerId: 'credential', userId: users[0]!._id });
    expect(accounts[0]!.password).not.toBe(OWNER_PASSWORD);
    expect(await passwordMatches(t, accounts[0]!.password as string, OWNER_PASSWORD)).toBe(true);

    // Bootstrap creates no session and grants no tenant role; the operator
    // signs in and uses the native organization onboarding afterwards.
    expect(await listRows(t, 'session')).toHaveLength(0);
    expect(await listRows(t, 'organization')).toHaveLength(0);
    expect(await listRows(t, 'member')).toHaveLength(0);

    // The ordinary auth entry point still accepts the verified credential.
    expect(await signIn(t, OWNER_EMAIL, OWNER_PASSWORD)).toBe(200);
  });

  test('refuses to verify or overwrite a prior public signup for the same email', async () => {
    const t = newTest();
    const priorPassword = 'prior-public-password-012345';
    await publicSignUp(t, OWNER_EMAIL, priorPassword, 'Prior User');
    sendAuthEmail.mockClear();

    await expect(runBootstrap(t)).rejects.toMatchObject({ code: 'existing_account' });
    expect(sendAuthEmail).not.toHaveBeenCalled();

    const users = await listRows(t, 'user');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      email: OWNER_EMAIL,
      emailVerified: false,
      name: 'Prior User',
    });

    const accounts = await listRows(t, 'account');
    expect(accounts).toHaveLength(1);
    expect(await passwordMatches(t, accounts[0]!.password as string, priorPassword)).toBe(true);
    expect(await passwordMatches(t, accounts[0]!.password as string, OWNER_PASSWORD)).toBe(false);
    expect(await listRows(t, 'session')).toHaveLength(0);

    // Ordinary sign-in still enforces email verification for the untouched
    // prior signup, and bootstrap did not create a session for it.
    expect(await signIn(t, OWNER_EMAIL, priorPassword)).toBe(403);
  });

  test('refuses once any auth user exists, even for a different email', async () => {
    const t = newTest();
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: 'user',
          data: {
            name: 'Existing',
            email: 'existing@example.test',
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    });

    await expect(runBootstrap(t)).rejects.toMatchObject({ code: 'already_initialized' });
    expect((await listRows(t, 'user')).map((row) => row.email)).toEqual(['existing@example.test']);
  });

  test('fails closed without the one-shot credentials or auth runtime configuration', async () => {
    configure({ email: '', password: '' });
    const t = newTest();
    await expect(runBootstrap(t)).rejects.toMatchObject({ code: 'not_configured' });
    expect(await listRows(t, 'user')).toHaveLength(0);

    configure({ secret: '' });
    await expect(runBootstrap(t)).rejects.toMatchObject({ code: 'not_configured' });
    expect(await listRows(t, 'user')).toHaveLength(0);
  });

  test('does not create an account when Better Auth rejects the password', async () => {
    configure({ password: 'short' });
    const t = newTest();

    await expect(runBootstrap(t)).rejects.toMatchObject({ code: 'sign_up_failed' });
    expect(await listRows(t, 'user')).toHaveLength(0);
    expect(await listRows(t, 'account')).toHaveLength(0);
  });

  test('returns only a status and never logs the password or verification token', async () => {
    const consoleSpies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
    ];
    const t = newTest();

    const result = await runBootstrap(t);

    expect(Object.keys(result)).toEqual(['status']);
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain(OWNER_PASSWORD);
      }
    }
  });
});
