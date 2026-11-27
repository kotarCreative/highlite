import { describe, expect, it } from 'vitest';

import { admitAuthRequest, isAuthPath } from './auth-request';

const PORTAL = 'https://portal.example.com';

function authRequest(path: string, init: RequestInit = {}): Request {
  return new Request(`${PORTAL}${path}`, init);
}

describe('isAuthPath', () => {
  it('accepts the auth base path and its descendants', () => {
    expect(isAuthPath('/api/auth')).toBe(true);
    expect(isAuthPath('/api/auth/sign-in/email')).toBe(true);
    expect(isAuthPath('/api/auth/organization/accept-invitation')).toBe(true);
  });

  it.each([
    '/api/authz',
    '/api/authentication',
    '/api/not-auth',
    '/api/auth/..%2f..%2fadmin',
    '/api/auth/%2e%2e/admin',
    '/api/auth//double-slash',
    '/api/auth/%5cwindows',
    '/api/auth/%E0%A4%A',
  ])('rejects non-auth or traversal path %s', (path) => {
    expect(isAuthPath(path)).toBe(false);
  });
});

describe('admitAuthRequest', () => {
  it('admits a same-origin POST', () => {
    const result = admitAuthRequest(
      authRequest('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { origin: PORTAL },
      }),
    );

    expect(result).toEqual({ ok: true, pathname: '/api/auth/sign-in/email' });
  });

  it('admits a non-browser POST that omits Fetch Metadata and Origin', () => {
    const result = admitAuthRequest(authRequest('/api/auth/sign-in/email', { method: 'POST' }));

    expect(result.ok).toBe(true);
  });

  it('admits Origin: null only when Fetch Metadata confirms same-origin', () => {
    expect(
      admitAuthRequest(
        authRequest('/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin: 'null', 'sec-fetch-site': 'same-origin' },
        }),
      ).ok,
    ).toBe(true);

    expect(
      admitAuthRequest(
        authRequest('/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin: 'null', 'sec-fetch-site': 'cross-site' },
        }),
      ).ok,
    ).toBe(false);
  });

  it('rejects a POST from another origin before it reaches the proxy', () => {
    const result = admitAuthRequest(
      authRequest('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { origin: 'https://attacker.example' },
      }),
    );

    expect(result).toEqual({
      ok: false,
      status: 403,
      error: 'Cross-origin authentication requests are not accepted.',
    });
  });

  it('rejects cross-site and same-site Fetch Metadata even when Origin is absent', () => {
    for (const fetchSite of ['cross-site', 'same-site']) {
      const result = admitAuthRequest(
        authRequest('/api/auth/sign-in/email', {
          method: 'POST',
          headers: { 'sec-fetch-site': fetchSite },
        }),
      );

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.status).toBe(403);
    }
  });

  it('allows cross-site GET below /api/auth for emailed one-time links', () => {
    const result = admitAuthRequest(
      authRequest('/api/auth/verify-email?token=one-time', {
        headers: {
          origin: 'https://mail.example',
          'sec-fetch-site': 'cross-site',
        },
      }),
    );

    expect(result.ok).toBe(true);
  });

  it('rejects unsupported methods before configuration is read', () => {
    const result = admitAuthRequest(authRequest('/api/auth/sign-in/email', { method: 'PUT' }));

    expect(result).toEqual({
      ok: false,
      status: 405,
      error: 'Method not allowed.',
      headers: { Allow: 'GET, POST' },
    });
  });

  it('rejects paths outside the auth facade', () => {
    const result = admitAuthRequest(authRequest('/api/embed-config?key=pk_test'));

    expect(result).toEqual({ ok: false, status: 404, error: 'Not found.' });
  });
});
