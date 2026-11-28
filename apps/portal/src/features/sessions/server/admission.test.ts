import { describe, expect, it } from 'vitest';

import { admitSessionRequest, parseSessionResource } from './admission';

const PORTAL = 'https://portal.example.com';

function sessionRequest(path: string, init: RequestInit = {}): Request {
  return new Request(`${PORTAL}${path}`, init);
}

describe('parseSessionResource', () => {
  it.each([
    ['/api/sessions', { kind: 'list' }],
    ['/api/sessions/reviewed-1', { kind: 'detail', sessionId: 'reviewed-1' }],
    ['/api/sessions/reviewed-1/bundle.zip', { kind: 'bundle', sessionId: 'reviewed-1' }],
    ['/api/sessions/reviewed-1/frames/2', { kind: 'frame', sessionId: 'reviewed-1', frame: 2 }],
  ])('maps %s to the exact resource', (path, expected) => {
    expect(parseSessionResource(path)).toEqual(expected);
  });

  it.each([
    '/api/sessions/',
    '/api/sessions//x',
    '/api/sessions/../admin',
    '/api/sessions/%2e%2e/admin',
    '/api/sessions/a%2Fb',
    '/api/sessions/a%5cb',
    '/api/sessions/-bad',
    '/api/sessions/two..dots',
    '/api/sessions/x/bundle',
    '/api/sessions/x/bundle.zip/extra',
    '/api/sessions/x/frames/0',
    '/api/sessions/x/frames/25',
    '/api/sessions/x/frames/01',
    '/api/sessions/x/frames/abc',
    '/api/sessions/x/frames/2/extra',
    '/api/session',
    '/api/sessions-other',
  ])('rejects unknown or malformed path %s', (path) => {
    expect(parseSessionResource(path)).toBeNull();
  });
});

describe('admitSessionRequest', () => {
  it('admits a same-origin GET with exactly one workspace', () => {
    const result = admitSessionRequest(
      sessionRequest('/api/sessions/reviewed-1?workspace=org_alpha', {
        headers: { origin: PORTAL, 'sec-fetch-site': 'same-origin' },
      }),
    );

    expect(result).toEqual({
      ok: true,
      resource: { kind: 'detail', sessionId: 'reviewed-1' },
      workspace: 'org_alpha',
    });
  });

  it('admits direct navigation (no Origin, Sec-Fetch-Site: none)', () => {
    const result = admitSessionRequest(
      sessionRequest('/api/sessions/reviewed-1/bundle.zip?workspace=org_alpha', {
        headers: { 'sec-fetch-site': 'none' },
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('rejects state-changing methods before any I/O', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
      const result = admitSessionRequest(
        sessionRequest('/api/sessions?workspace=org_alpha', { method }),
      );
      expect(result).toMatchObject({
        ok: false,
        status: 405,
        error: 'method_not_allowed',
        headers: { Allow: 'GET' },
      });
    }
  });

  it.each([
    '/api/sessions',
    '/api/sessions?workspace=org_alpha&extra=1',
    '/api/sessions?workspace=org_alpha&workspace=org_beta',
    '/api/sessions?workspace=',
    '/api/sessions?workspace=   ',
    `/api/sessions?workspace=${'o'.repeat(192)}`,
    '/api/sessions?workspace=org_alpha%00',
  ])('rejects an unknown, missing, duplicate, or oversized query %s', (path) => {
    const result = admitSessionRequest(
      sessionRequest(path, { headers: { origin: PORTAL, 'sec-fetch-site': 'same-origin' } }),
    );
    expect(result).toMatchObject({ ok: false, status: 400, error: 'invalid_request' });
  });

  it('rejects a cross-origin Origin exactly', () => {
    const result = admitSessionRequest(
      sessionRequest('/api/sessions?workspace=org_alpha', {
        headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      }),
    );
    expect(result).toMatchObject({ ok: false, status: 403, error: 'forbidden' });
  });

  it('rejects a null Origin and cross-site Fetch Metadata', () => {
    const cases: Array<Record<string, string>> = [
      { origin: 'null', 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ];
    for (const headers of cases) {
      const result = admitSessionRequest(
        sessionRequest('/api/sessions?workspace=org_alpha', { headers }),
      );
      expect(result).toMatchObject({ ok: false, status: 403, error: 'forbidden' });
    }
  });

  it('returns 404 for an unknown session path without revealing a reason', () => {
    const result = admitSessionRequest(
      sessionRequest('/api/sessions/bad..id?workspace=org_alpha', {
        headers: { origin: PORTAL },
      }),
    );
    expect(result).toMatchObject({ ok: false, status: 404, error: 'not_found' });
  });
});
