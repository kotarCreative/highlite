import { describe, expect, it } from 'vitest';

import { parseRelayEndpoint, parseSessionViewerConfig } from './config';

const ENV = {
  HIGHLITE_RELAY_V2_ENDPOINT: 'https://relay.example.com/v2/sessions',
  HIGHLITE_RELAY_READ_TOKEN: 'read-secret',
  HIGHLITE_RELAY_VIEWER_ORG_ID: 'org_alpha',
};

describe('parseRelayEndpoint', () => {
  it('accepts an exact HTTPS v2 read base', () => {
    expect(parseRelayEndpoint('https://relay.example.com/v2/sessions')?.href).toBe(
      'https://relay.example.com/v2/sessions',
    );
  });

  it('accepts plain HTTP only for loopback development', () => {
    expect(parseRelayEndpoint('http://localhost:8787/v2/sessions')?.host).toBe('localhost:8787');
    expect(parseRelayEndpoint('http://127.0.0.1:8787/v2/sessions')?.host).toBe('127.0.0.1:8787');
    expect(parseRelayEndpoint('http://[::1]:8787/v2/sessions')?.host).toBe('[::1]:8787');
    expect(parseRelayEndpoint('http://relay.example.com/v2/sessions')).toBeNull();
  });

  it.each([
    'https://relay.example.com/v2/sessions/',
    'https://relay.example.com/v2/sessions?x=1',
    'https://relay.example.com/v2/sessions#x',
    'https://relay.example.com/v1/sessions',
    'https://relay.example.com/v2/sessions/extra',
    'https://user:pass@relay.example.com/v2/sessions',
    'ftp://relay.example.com/v2/sessions',
    'not a url',
  ])('rejects a non-exact or unsafe endpoint %s', (value) => {
    expect(parseRelayEndpoint(value)).toBeNull();
  });
});

describe('parseSessionViewerConfig', () => {
  it('returns a pinned one-workspace configuration', () => {
    const result = parseSessionViewerConfig({ ...ENV });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.orgId).toBe('org_alpha');
    expect(result.config.readToken).toBe('read-secret');
    expect(result.config.endpoint.pathname).toBe('/v2/sessions');
  });

  it.each([
    [{ ...ENV, HIGHLITE_RELAY_V2_ENDPOINT: undefined }],
    [{ ...ENV, HIGHLITE_RELAY_READ_TOKEN: undefined }],
    [{ ...ENV, HIGHLITE_RELAY_VIEWER_ORG_ID: undefined }],
    [{ ...ENV, HIGHLITE_RELAY_READ_TOKEN: ' ' }],
    [{ ...ENV, HIGHLITE_RELAY_VIEWER_ORG_ID: 'org with space' }],
    [{ ...ENV, HIGHLITE_RELAY_VIEWER_ORG_ID: 'o'.repeat(192) }],
    [{ ...ENV, HIGHLITE_RELAY_READ_TOKEN: 'line\nbreak' }],
    [{ ...ENV, HIGHLITE_RELAY_V2_ENDPOINT: 'https://relay.example.com/v1/sessions' }],
    [{ ...ENV, HIGHLITE_RELAY_V2_ENDPOINT: 'http://relay.example.com/v2/sessions' }],
  ])('reports an incomplete or malformed configuration as invalid', (env) => {
    const result = parseSessionViewerConfig(env);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('invalid');
  });

  it.each([
    [{}],
    [{ HIGHLITE_RELAY_V2_ENDPOINT: '' }],
    [
      {
        HIGHLITE_RELAY_V2_ENDPOINT: '  ',
        HIGHLITE_RELAY_READ_TOKEN: '',
        HIGHLITE_RELAY_VIEWER_ORG_ID: ' ',
      },
    ],
  ])('reports a Worker with no relay configuration at all as absent', (env) => {
    const result = parseSessionViewerConfig(env);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('absent');
  });
});
