import { describe, expect, it, vi } from 'vitest';
import {
  handleEmbedConfigRequest,
  parseEmbedConfigRequest,
  type EmbedConfigLookup,
} from '../src/lib/embed-config';

const KEY = `pk_${'b'.repeat(24)}`;
const PORTAL_URL = `https://portal.example.com/api/embed-config?key=${KEY}`;

function request(headers: Record<string, string> = {}, url = PORTAL_URL): Request {
  return new Request(url, { headers });
}

describe('parseEmbedConfigRequest', () => {
  it('normalizes a cross-origin Origin header', () => {
    expect(parseEmbedConfigRequest(request({ origin: 'https://SITE.example:443/' }))).toEqual({
      ok: true,
      input: { publicKey: KEY, origin: 'https://site.example' },
    });
  });

  it('uses the request origin only when Origin is absent and the fetch is same-origin', () => {
    expect(parseEmbedConfigRequest(request({ 'sec-fetch-site': 'same-origin' }))).toEqual({
      ok: true,
      input: { publicKey: KEY, origin: 'https://portal.example.com' },
    });
  });

  it('rejects a cross-site request that omits Origin', () => {
    expect(parseEmbedConfigRequest(request({ 'sec-fetch-site': 'cross-site' }))).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it('rejects opaque and malformed origins and bad keys', () => {
    expect(parseEmbedConfigRequest(request({ origin: 'null' }))).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(parseEmbedConfigRequest(request({ origin: 'javascript:alert(1)' }))).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(
      parseEmbedConfigRequest(
        request({ origin: 'https://site.example' }, 'https://portal.example.com/api/embed-config'),
      ),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      parseEmbedConfigRequest(
        request(
          { origin: 'https://site.example' },
          'https://portal.example.com/api/embed-config?key=bad',
        ),
      ),
    ).toMatchObject({ ok: false, status: 400 });
  });
});

describe('handleEmbedConfigRequest', () => {
  it('returns public metadata with exact-origin CORS and no-store headers', async () => {
    const lookup = vi.fn<EmbedConfigLookup>(async () => ({
      name: 'Ignored internal summary',
      metadata: { 'tenant.id': '42', plan: 'pro' },
    }));

    const response = await handleEmbedConfigRequest(
      request({ origin: 'https://site.example' }),
      lookup,
    );

    expect(lookup).toHaveBeenCalledWith({
      publicKey: KEY,
      origin: 'https://site.example',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://site.example');
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(response.headers.get('vary')).toContain('Origin');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      metadata: { 'tenant.id': '42', plan: 'pro' },
    });
  });

  it('returns JSON null without leaking whether a key or origin exists', async () => {
    const lookup = vi.fn<EmbedConfigLookup>(async () => null);
    const response = await handleEmbedConfigRequest(
      request({ origin: 'https://site.example' }),
      lookup,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://site.example');
    expect(await response.json()).toBeNull();
  });

  it('does not call the backend for missing or invalid input', async () => {
    const lookup = vi.fn<EmbedConfigLookup>(async () => null);

    const missingKey = await handleEmbedConfigRequest(
      request({ origin: 'https://site.example' }, 'https://portal.example.com/api/embed-config'),
      lookup,
    );
    expect(missingKey.status).toBe(400);
    expect(missingKey.headers.get('access-control-allow-origin')).toBe('https://site.example');

    const badOrigin = await handleEmbedConfigRequest(request({ origin: 'null' }), lookup);
    expect(badOrigin.status).toBe(400);
    expect(badOrigin.headers.get('access-control-allow-origin')).toBeNull();

    expect(lookup).not.toHaveBeenCalled();
  });

  it('accepts a same-origin request that omits Origin', async () => {
    const lookup = vi.fn<EmbedConfigLookup>(async () => ({ metadata: { plan: 'pro' } }));
    const response = await handleEmbedConfigRequest(
      request({ 'sec-fetch-site': 'same-origin' }),
      lookup,
    );

    expect(lookup).toHaveBeenCalledWith({
      publicKey: KEY,
      origin: 'https://portal.example.com',
    });
    expect(response.status).toBe(200);
  });

  it('collapses backend failures and malformed responses to a generic 503', async () => {
    const throwing = vi.fn<EmbedConfigLookup>(async () => {
      throw new Error('Convex credential internals must not escape');
    });
    const failed = await handleEmbedConfigRequest(
      request({ origin: 'https://site.example' }),
      throwing,
    );
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'Embed configuration is unavailable.' });

    const malformed = vi.fn<EmbedConfigLookup>(async () => ({ metadata: { 'bad key': 'x' } }));
    const invalid = await handleEmbedConfigRequest(
      request({ origin: 'https://site.example' }),
      malformed,
    );
    expect(invalid.status).toBe(503);
    expect(await invalid.json()).toEqual({ error: 'Embed configuration is unavailable.' });
  });
});
