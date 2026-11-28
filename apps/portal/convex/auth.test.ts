import { afterEach, describe, expect, test, vi } from 'vitest';

type Mail = { to: string; subject: string; text: string };

const sendAuthEmail = vi.fn(async (_message: Mail) => undefined);

vi.mock('./lib/mail', () => ({
  sendAuthEmail: (...args: Parameters<typeof sendAuthEmail>) => sendAuthEmail(...args),
}));

import { createAuthOptions, createHttpAuth } from './auth';
import betterAuthSchema from './betterAuth/schema';

const VALID_SECRET = 'test-only-better-auth-secret-0123456789abcdef';

afterEach(() => {
  vi.unstubAllEnvs();
  sendAuthEmail.mockClear();
});

function options() {
  return createAuthOptions({} as never) as any;
}

function authContext() {
  return {
    runQuery: async () => ({ page: [], isDone: true, continueCursor: '' }),
    runMutation: async () => null,
  } as never;
}

async function authRouteStatus(siteUrl: string, secret: string | undefined): Promise<number> {
  vi.stubEnv('SITE_URL', siteUrl);
  vi.stubEnv('BETTER_AUTH_SECRET', secret ?? '');
  const auth = createHttpAuth(authContext());
  const response = await auth.handler(new Request('https://convex.test/api/auth/get-session'));
  return response.status;
}

describe('Better Auth options', () => {
  test('requires verified email and explicitly enables database rate limiting', () => {
    vi.stubEnv('SITE_URL', 'https://portal.test');
    vi.stubEnv('NODE_ENV', 'development');

    const config = options();
    expect(config.emailAndPassword.requireEmailVerification).toBe(true);
    expect(config.emailVerification.sendOnSignUp).toBe(true);
    expect(config.baseURL).toBe('https://portal.test');
    expect(config.trustedOrigins).toEqual(['https://portal.test']);

    const organizationPlugin = config.plugins.find(
      (plugin: { id: string }) => plugin.id === 'organization',
    );
    expect(organizationPlugin.options.requireEmailVerificationOnInvitation).toBe(true);

    expect(config.rateLimit).toMatchObject({
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 20 },
        '/sign-up/email': { window: 60, max: 20 },
      },
    });
    expect(Object.keys(config.rateLimit.customRules).sort()).toEqual([
      '/sign-in/email',
      '/sign-up/email',
    ]);
    expect(
      betterAuthSchema.tables.rateLimit[' indexes']().map((index) => index.indexDescriptor),
    ).toEqual(expect.arrayContaining(['key', 'lastRequest']));
  });

  test('delegates admin and owner grant rules to Better Auth', () => {
    const config = options();
    const organizationPlugin = config.plugins.find(
      (plugin: { id: string }) => plugin.id === 'organization',
    );

    // The installed organization plugin lets owners and admins invite admins
    // and update member/admin roles, while protecting the owner role natively.
    // Keep this app free of a second, narrower grant hook.
    expect(organizationPlugin.options.organizationHooks).toBeUndefined();
    expect(config.hooks).toBeUndefined();
  });

  test('HTTP auth routes fail closed when SITE_URL is missing or invalid', async () => {
    vi.stubEnv('SITE_URL', '');
    const missing = createHttpAuth({} as never);
    const missingResponse = await missing.handler(
      new Request('https://convex.test/api/auth/get-session'),
    );
    expect(missingResponse.status).toBe(503);
    expect(await missingResponse.json()).toEqual({ error: 'Authentication is not configured.' });

    vi.stubEnv('SITE_URL', 'ftp://portal.test');
    const invalid = createHttpAuth({} as never);
    const invalidResponse = await invalid.handler(
      new Request('https://convex.test/api/auth/get-session'),
    );
    expect(invalidResponse.status).toBe(503);
  });

  test('HTTP auth routes serve requests when SITE_URL and the secret are configured', async () => {
    await expect(authRouteStatus('https://portal.test', VALID_SECRET)).resolves.toBe(200);
  });

  test('allows plain HTTP only for loopback development origins', async () => {
    await expect(authRouteStatus('http://localhost:3000', VALID_SECRET)).resolves.toBe(200);
    await expect(authRouteStatus('http://127.0.0.1:3000', VALID_SECRET)).resolves.toBe(200);
  });

  test('canonicalizes a trailing slash instead of rejecting the origin', async () => {
    vi.stubEnv('SITE_URL', 'https://portal.test/');
    expect(options().baseURL).toBe('https://portal.test');
  });

  test('HTTP auth routes fail closed with a missing, short, or fallback secret', async () => {
    const cases: Array<[label: string, secret: string | undefined]> = [
      ['missing', undefined],
      ['blank', '   '],
      ['short', 'a'.repeat(31)],
      ['library fallback', 'better-auth-secret-12345678901234567890'],
    ];

    for (const [label, secret] of cases) {
      await expect(authRouteStatus('https://portal.test', secret), label).resolves.toBe(503);
    }
  });

  test('HTTP auth routes fail closed for invalid and noncanonical SITE_URL values', async () => {
    const cases = [
      'ftp://portal.test',
      'https://portal.test/path',
      'https://portal.test?query=1',
      'https://portal.test#fragment',
      'https://user:password@portal.test',
      'http://portal.test',
      ' https://portal.test',
    ];

    for (const siteUrl of cases) {
      await expect(authRouteStatus(siteUrl, VALID_SECRET), siteUrl).resolves.toBe(503);
    }
  });

  test('invitation hook emails the canonical SITE_URL accept link', async () => {
    vi.stubEnv('SITE_URL', 'https://portal.test');
    const organizationPlugin = options().plugins.find(
      (plugin: { id: string }) => plugin.id === 'organization',
    );

    await organizationPlugin.options.sendInvitationEmail({
      id: 'inv_123',
      email: 'invitee@example.test',
      role: 'member',
      organization: { name: 'Acme' },
      invitation: {},
      inviter: {},
    });

    expect(sendAuthEmail).toHaveBeenCalledTimes(1);
    expect(sendAuthEmail.mock.calls[0]?.[0]).toEqual({
      to: 'invitee@example.test',
      subject: 'Join Acme on Highlite',
      text: expect.stringContaining('https://portal.test/accept-invitation?invitationId=inv_123'),
    });
  });

  test('verification and reset hooks send allowlisted callbacks and propagate failures', async () => {
    vi.stubEnv('SITE_URL', 'https://portal.test');
    const config = options();

    await config.emailVerification.sendVerificationEmail({
      user: { email: 'person@example.test' },
      url: 'https://portal.test/verify-email?token=abc',
      token: 'abc',
    });
    await config.emailAndPassword.sendResetPassword({
      user: { email: 'person@example.test' },
      url: 'https://portal.test/reset-password?token=def',
      token: 'def',
    });
    expect(sendAuthEmail).toHaveBeenCalledTimes(2);

    sendAuthEmail.mockClear();
    await expect(
      config.emailVerification.sendVerificationEmail({
        user: { email: 'person@example.test' },
        url: 'https://attacker.test/verify-email?token=abc',
        token: 'abc',
      }),
    ).rejects.toThrow(/outside the configured SITE_URL origin/);
    expect(sendAuthEmail).not.toHaveBeenCalled();

    sendAuthEmail.mockRejectedValueOnce(new Error('mail worker failed'));
    await expect(
      config.emailAndPassword.sendResetPassword({
        user: { email: 'person@example.test' },
        url: 'https://portal.test/reset-password?token=def',
        token: 'def',
      }),
    ).rejects.toThrow('mail worker failed');
  });
});
