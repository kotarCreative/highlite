import { describe, expect, it } from 'vitest';

import {
  admitReadRequest,
  decodePathSegment,
  isSameOriginRequest,
  parseWorkspaceAssertion,
} from './admission';

const PORTAL = 'https://portal.example.com';
const RESOURCE = { kind: 'item', id: 'abc' } as const;

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`${PORTAL}${path}`, init);
}

function url(path: string): URL {
  return new URL(`${PORTAL}${path}`);
}

function sameOrigin(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (!headers.has('origin')) headers.set('origin', PORTAL);
  if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
  return request(path, { ...init, headers });
}

function injected() {
  const calls: string[] = [];
  const parse = (pathname: string) => {
    calls.push(pathname);
    return pathname === '/read/abc' ? RESOURCE : null;
  };
  return { calls, parse };
}

describe('admitReadRequest with an injected path parser', () => {
  it('admits a same-origin GET and passes only the pathname to the parser', () => {
    const { calls, parse } = injected();
    const result = admitReadRequest(sameOrigin('/read/abc?workspace=org_alpha'), parse);

    expect(result).toEqual({ ok: true, resource: RESOURCE, workspace: 'org_alpha' });
    expect(calls).toEqual(['/read/abc']);
  });

  it('admits direct navigation without an Origin header', () => {
    const { parse } = injected();
    const result = admitReadRequest(
      request('/read/abc?workspace=org_alpha', { headers: { 'sec-fetch-site': 'none' } }),
      parse,
    );

    expect(result).toEqual({ ok: true, resource: RESOURCE, workspace: 'org_alpha' });
  });

  it('admits a request with no Fetch Metadata headers', () => {
    const { parse } = injected();
    expect(admitReadRequest(request('/read/abc?workspace=org_alpha'), parse)).toEqual({
      ok: true,
      resource: RESOURCE,
      workspace: 'org_alpha',
    });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])(
    'rejects %s before parsing any path',
    (method) => {
      const { calls, parse } = injected();
      expect(
        admitReadRequest(sameOrigin('/read/abc?workspace=org_alpha', { method }), parse),
      ).toEqual({ ok: false, error: 'method_not_allowed' });
      expect(calls).toEqual([]);
    },
  );

  it('rejects a malformed URL before parsing any path', () => {
    const { calls, parse } = injected();
    const malformed = {
      method: 'GET',
      url: 'not a url',
      headers: new Headers(),
    } as unknown as Request;

    expect(admitReadRequest(malformed, parse)).toEqual({ ok: false, error: 'invalid_request' });
    expect(calls).toEqual([]);
  });

  it('reports an unknown path as not_found', () => {
    const { calls, parse } = injected();
    expect(admitReadRequest(sameOrigin('/unknown'), parse)).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(calls).toEqual(['/unknown']);
  });

  it.each([
    '/read/abc',
    '/read/abc?workspace=',
    '/read/abc?workspace=%20%20',
    '/read/abc?workspace=org_alpha&extra=1',
    '/read/abc?workspace=org_alpha&workspace=org_beta',
    '/read/abc?workspace=org.alpha',
    '/read/abc?workspace=org%00alpha',
    `/read/abc?workspace=${'o'.repeat(192)}`,
  ])('rejects an unknown, missing, duplicate, or malformed query %s', (path) => {
    const { parse } = injected();
    expect(admitReadRequest(sameOrigin(path), parse)).toEqual({
      ok: false,
      error: 'invalid_request',
    });
  });

  it.each<Record<string, string>>([
    { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
    { origin: 'null' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
  ])('rejects a cross-origin request before parsing the workspace: %o', (headers) => {
    const { calls, parse } = injected();
    expect(admitReadRequest(request('/read/abc', { headers }), parse)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(calls).toEqual(['/read/abc']);
  });
});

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
    expect(parseWorkspaceAssertion(url('/read?workspace=org_alpha'))).toBe('org_alpha');
    expect(parseWorkspaceAssertion(url('/read?workspace=%20org_alpha%20'))).toBe('org_alpha');
  });

  it.each([
    '/read',
    '/read?workspace=',
    '/read?workspace=%20%20',
    '/read?workspace=org_alpha&extra=1',
    '/read?workspace=org_alpha&workspace=org_beta',
    '/read?workspace=org.alpha',
    '/read?workspace=org%00alpha',
    `/read?workspace=${'o'.repeat(192)}`,
  ])('rejects an unknown, missing, duplicate, or malformed query %s', (path) => {
    expect(parseWorkspaceAssertion(url(path))).toBeNull();
  });
});
