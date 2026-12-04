import { describe, expect, it } from 'vitest';

import { decodePathSegment, isSameOriginRequest, parseWorkspaceAssertion } from './admission';

const PORTAL = 'https://portal.example.com';

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`${PORTAL}${path}`, init);
}

function url(path: string): URL {
  return new URL(`${PORTAL}${path}`);
}

describe('decodePathSegment', () => {
  it('decodes a normal segment', () => {
    expect(decodePathSegment('reviewed-1')).toBe('reviewed-1');
    expect(decodePathSegment('a%20b')).toBe('a b');
  });

  it.each(['', 'a%2Fb', 'a%5cb', '%2e%2e', 'two..dots', 'a%00b', '%E0%A4%A'])(
    'rejects a reshaping or malformed segment %s',
    (segment) => {
      expect(decodePathSegment(segment)).toBeNull();
    },
  );
});

describe('isSameOriginRequest', () => {
  it('accepts an exact Origin and direct navigation', () => {
    expect(
      isSameOriginRequest(
        request('/x', { headers: { origin: PORTAL, 'sec-fetch-site': 'same-origin' } }),
        PORTAL,
      ),
    ).toBe(true);

    expect(
      isSameOriginRequest(request('/x', { headers: { 'sec-fetch-site': 'none' } }), PORTAL),
    ).toBe(true);
    expect(isSameOriginRequest(request('/x'), PORTAL)).toBe(true);
  });

  it.each<Record<string, string>>([
    { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
    { origin: 'null', 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
  ])('rejects a cross-origin request %o', (headers) => {
    expect(isSameOriginRequest(request('/x', { headers }), PORTAL)).toBe(false);
  });
});

describe('parseWorkspaceAssertion', () => {
  it('returns the single trimmed workspace assertion', () => {
    expect(parseWorkspaceAssertion(url('/api/sessions?workspace=org_alpha'))).toBe('org_alpha');
    expect(parseWorkspaceAssertion(url('/api/sessions?workspace=%20org_alpha%20'))).toBe(
      'org_alpha',
    );
  });

  it.each([
    '/api/sessions',
    '/api/sessions?workspace=',
    '/api/sessions?workspace=%20%20',
    '/api/sessions?workspace=org_alpha&extra=1',
    '/api/sessions?workspace=org_alpha&workspace=org_beta',
    '/api/sessions?workspace=org.alpha',
    '/api/sessions?workspace=org%00alpha',
    `/api/sessions?workspace=${'o'.repeat(192)}`,
  ])('rejects an unknown, missing, duplicate, or malformed query %s', (path) => {
    expect(parseWorkspaceAssertion(url(path))).toBeNull();
  });
});
