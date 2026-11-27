import { describe, expect, it } from 'vitest';

import { validateConvexDeploymentUrls } from './convex-urls';

describe('validateConvexDeploymentUrls', () => {
  it('accepts a matching Convex Cloud API and site pair', () => {
    expect(
      validateConvexDeploymentUrls(
        'https://adjective-animal-123.convex.cloud',
        'https://adjective-animal-123.convex.site',
      ),
    ).toEqual({
      ok: true,
      config: {
        convexUrl: 'https://adjective-animal-123.convex.cloud',
        convexSiteUrl: 'https://adjective-animal-123.convex.site',
      },
    });
  });

  it('accepts distinct custom HTTPS origins', () => {
    expect(
      validateConvexDeploymentUrls('https://api.example.com', 'https://auth.example.com'),
    ).toMatchObject({
      ok: true,
      config: {
        convexUrl: 'https://api.example.com',
        convexSiteUrl: 'https://auth.example.com',
      },
    });
  });

  it('accepts loopback HTTP origins with distinct ports', () => {
    expect(
      validateConvexDeploymentUrls('http://127.0.0.1:3210', 'http://localhost:3211'),
    ).toMatchObject({
      ok: true,
      config: {
        convexUrl: 'http://127.0.0.1:3210',
        convexSiteUrl: 'http://localhost:3211',
      },
    });
  });

  it('rejects plain HTTP for non-loopback hosts', () => {
    expect(
      validateConvexDeploymentUrls('http://api.example.com', 'https://auth.example.com'),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('VITE_CONVEX_URL'),
    });
  });

  it('rejects a .convex.cloud host copied into the site URL', () => {
    expect(
      validateConvexDeploymentUrls(
        'https://adjective-animal-123.convex.cloud',
        'https://adjective-animal-123.convex.cloud',
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('different origins'),
    });

    expect(
      validateConvexDeploymentUrls(
        'https://adjective-animal-123.convex.cloud',
        'https://other-deployment.convex.cloud',
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('.convex.cloud'),
    });
  });

  it('rejects a .convex.site host used as the API URL', () => {
    expect(
      validateConvexDeploymentUrls(
        'https://adjective-animal-123.convex.site',
        'https://adjective-animal-123.convex.site',
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('different origins'),
    });

    expect(
      validateConvexDeploymentUrls(
        'https://adjective-animal-123.convex.site',
        'https://adjective-animal-123.convex.cloud',
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('.convex.site'),
    });
  });

  it('rejects mismatched Convex Cloud deployment slugs', () => {
    expect(
      validateConvexDeploymentUrls(
        'https://adjective-animal-123.convex.cloud',
        'https://other-animal-456.convex.site',
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('same Convex deployment'),
    });
  });

  it('rejects malformed URLs, credentials, paths, queries, and missing values', () => {
    const cases: Array<[string | undefined, string | undefined]> = [
      ['not a URL', 'https://adjective-animal-123.convex.site'],
      ['https://adjective-animal-123.convex.cloud', 'not a URL'],
      [
        'https://user:pass@adjective-animal-123.convex.cloud',
        'https://adjective-animal-123.convex.site',
      ],
      ['https://adjective-animal-123.convex.cloud/api', 'https://adjective-animal-123.convex.site'],
      ['https://adjective-animal-123.convex.cloud', 'https://adjective-animal-123.convex.site?x=1'],
      [undefined, 'https://adjective-animal-123.convex.site'],
      ['https://adjective-animal-123.convex.cloud', ''],
    ];

    for (const [api, site] of cases) {
      expect(validateConvexDeploymentUrls(api, site).ok).toBe(false);
    }
  });
});
