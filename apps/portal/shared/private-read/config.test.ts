import { describe, expect, it } from 'vitest';

import { parsePinnedEndpoint, parsePinnedOrgId, parseReadToken, readConfigString } from './config';

describe('readConfigString', () => {
  it('trims present values and treats blanks as absent', () => {
    expect(readConfigString(' value ')).toBe('value');
    expect(readConfigString('   ')).toBeNull();
    expect(readConfigString('')).toBeNull();
    expect(readConfigString(undefined)).toBeNull();
    expect(readConfigString(null)).toBeNull();
    expect(readConfigString(42)).toBeNull();
  });
});

describe('parseReadToken', () => {
  it('accepts a header-safe token and trims surrounding space', () => {
    expect(parseReadToken('read-secret')).toBe('read-secret');
    expect(parseReadToken('  read-secret  ')).toBe('read-secret');
    expect(parseReadToken('a'.repeat(4_096))).toBe('a'.repeat(4_096));
  });

  it.each(['', '   ', 'bad token', 'line\ntoken', 'tab\ttoken', '\u007f', 'a'.repeat(4_097)])(
    'rejects an unsafe or oversized token %s',
    (token) => {
      expect(parseReadToken(token)).toBeNull();
    },
  );
});

describe('parsePinnedOrgId', () => {
  it('accepts an organization-id shape', () => {
    expect(parsePinnedOrgId('org_alpha')).toBe('org_alpha');
    expect(parsePinnedOrgId('o'.repeat(191))).toBe('o'.repeat(191));
  });

  it.each(['', ' ', 'org alpha', 'org.alpha', 'org/alpha', 'o'.repeat(192)])(
    'rejects a malformed organization pin %s',
    (orgId) => {
      expect(parsePinnedOrgId(orgId)).toBeNull();
    },
  );
});

describe('parsePinnedEndpoint', () => {
  const PATH = '/v2/sessions';

  it('accepts an exact HTTPS endpoint and loopback HTTP', () => {
    expect(parsePinnedEndpoint('https://relay.example.com/v2/sessions', PATH)?.href).toBe(
      'https://relay.example.com/v2/sessions',
    );
    expect(parsePinnedEndpoint('http://127.0.0.1:8787/v2/sessions', PATH)?.host).toBe(
      '127.0.0.1:8787',
    );
  });

  it.each([
    'https://relay.example.com/v2/sessions/',
    'https://relay.example.com/v2/sessions?x=1',
    'https://relay.example.com/v2/sessions#x',
    'https://relay.example.com/v2/sessions?',
    'https://relay.example.com/v2/sessions#',
    'https://*.example.com/v2/sessions',
    'https://relay.example.com/v1/sessions',
    'https://user:pass@relay.example.com/v2/sessions',
    'http://relay.example.com/v2/sessions',
    'ftp://relay.example.com/v2/sessions',
    'not a url',
    '',
  ])('rejects a non-exact or unsafe endpoint %s', (value) => {
    expect(parsePinnedEndpoint(value, PATH)).toBeNull();
  });
});
