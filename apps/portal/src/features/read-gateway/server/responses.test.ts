import { describe, expect, it } from 'vitest';

import {
  readGatewayBinaryResponse,
  readGatewayErrorResponse,
  readGatewayJsonResponse,
} from './responses';

function expectHardened(response: Response): void {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('pragma')).toBe('no-cache');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  expect(response.headers.get('x-frame-options')).toBe('DENY');
  expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
  expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
}

describe('readGatewayErrorResponse', () => {
  it('returns only the stable code with hardened headers and extra headers', async () => {
    const response = readGatewayErrorResponse(405, 'method_not_allowed', { Allow: 'GET' });

    expect(response.status).toBe(405);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('allow')).toBe('GET');
    expectHardened(response);
    expect(await response.json()).toEqual({ error: 'method_not_allowed' });
  });
});

describe('readGatewayJsonResponse', () => {
  it('returns a no-store JSON body', async () => {
    const response = readGatewayJsonResponse({ sessions: [] });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expectHardened(response);
    expect(await response.json()).toEqual({ sessions: [] });
  });
});

describe('readGatewayBinaryResponse', () => {
  it('fixes the media type and disposition and streams the body', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const response = readGatewayBinaryResponse(
      new Blob([bytes]).stream(),
      'image/png',
      'inline; filename="frame-1.png"',
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-disposition')).toBe('inline; filename="frame-1.png"');
    expectHardened(response);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });
});
