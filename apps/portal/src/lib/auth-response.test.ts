import { describe, expect, it } from 'vitest';

import { authJsonError, hardenAuthResponse } from './auth-response';

function upstreamResponse(): Response {
  const headers = new Headers({
    'Access-Control-Allow-Origin': 'https://attacker.example',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Expose-Headers': 'set-cookie',
    'Access-Control-Max-Age': '600',
    'Timing-Allow-Origin': 'https://attacker.example',
    'Cache-Control': 'public, max-age=3600',
    'Content-Security-Policy': 'default-src *',
    'Content-Type': 'application/json',
    Expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
    Vary: 'Origin',
  });
  headers.append('Set-Cookie', 'session=one; Path=/; HttpOnly');
  headers.append('Set-Cookie', 'refresh=two; Path=/; HttpOnly');

  return new Response('{"ok":true}', { status: 200, headers });
}

describe('hardenAuthResponse', () => {
  it('strips upstream CORS credential headers while preserving cookies and body', async () => {
    const response = hardenAuthResponse(upstreamResponse());

    for (const header of [
      'access-control-allow-origin',
      'access-control-allow-credentials',
      'access-control-allow-methods',
      'access-control-allow-headers',
      'access-control-expose-headers',
      'access-control-max-age',
      'timing-allow-origin',
    ]) {
      expect(response.headers.get(header)).toBeNull();
    }

    expect(response.headers.getSetCookie()).toEqual([
      'session=one; Path=/; HttpOnly',
      'refresh=two; Path=/; HttpOnly',
    ]);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('pragma')).toBe('no-cache');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('content-security-policy')).not.toContain('default-src');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(response.headers.get('vary')).toContain('Cookie');
    expect(response.headers.get('vary')).toContain('Origin');
    expect(response.headers.get('expires')).toBeNull();
    expect(await response.text()).toBe('{"ok":true}');
  });

  it('keeps the status and adds Vary: Cookie when upstream has no Vary header', () => {
    const upstream = new Response(null, { status: 204, headers: { Vary: '' } });
    const response = hardenAuthResponse(upstream);

    expect(response.status).toBe(204);
    expect(response.headers.get('vary')).toBe('Cookie, Origin');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('authJsonError', () => {
  it('uses the same no-store security policy as proxied responses', async () => {
    const response = authJsonError(405, 'Method not allowed.', { Allow: 'GET, POST' });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, POST');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('vary')).toBe('Cookie, Origin');
    expect(await response.json()).toEqual({ error: 'Method not allowed.' });
  });
});
