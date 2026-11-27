/**
 * Validate the two public Convex deployment URLs as one pair.
 *
 * `VITE_CONVEX_URL` is the Convex API origin (`*.convex.cloud` on Convex
 * Cloud). `VITE_CONVEX_SITE_URL` is the HTTP-actions origin used by Better Auth
 * (`*.convex.site`). Custom HTTPS domains are supported; plain HTTP is allowed
 * only for loopback development origins.
 *
 * This intentionally does not "fix up" a wrong host: a copied `.convex.cloud`
 * site URL is reported as invalid so the UI can show setup and the auth proxy
 * can fail closed instead of throwing during helper construction.
 */

export interface ConvexDeploymentConfig {
  convexUrl: string;
  convexSiteUrl: string;
}

export type ConvexDeploymentConfigResult =
  | { ok: true; config: ConvexDeploymentConfig }
  | { ok: false; reason: string };

const CONVEX_CLOUD_SUFFIX = '.convex.cloud';
const CONVEX_SITE_SUFFIX = '.convex.site';

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === '[::1]' ||
    host === '::1'
  );
}

function parseOrigin(value: string | undefined): URL | null {
  const raw = value?.trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  if (url.pathname !== '/' || url.search || url.hash) return null;
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) return null;

  return url;
}

function deploymentSlug(hostname: string, suffix: string): string | null {
  const host = hostname.toLowerCase();
  if (!host.endsWith(suffix)) return null;

  const slug = host.slice(0, -suffix.length);
  return slug.length > 0 ? slug : null;
}

export function validateConvexDeploymentUrls(
  convexUrl: string | undefined,
  convexSiteUrl: string | undefined,
): ConvexDeploymentConfigResult {
  const api = parseOrigin(convexUrl);
  if (!api) {
    return {
      ok: false,
      reason: 'VITE_CONVEX_URL must be an absolute HTTPS origin, or a loopback HTTP origin.',
    };
  }

  const site = parseOrigin(convexSiteUrl);
  if (!site) {
    return {
      ok: false,
      reason: 'VITE_CONVEX_SITE_URL must be an absolute HTTPS origin, or a loopback HTTP origin.',
    };
  }

  if (api.origin === site.origin) {
    return {
      ok: false,
      reason: 'VITE_CONVEX_URL and VITE_CONVEX_SITE_URL must use different origins.',
    };
  }

  const apiCloudSlug = deploymentSlug(api.hostname, CONVEX_CLOUD_SUFFIX);
  const apiSiteSlug = deploymentSlug(api.hostname, CONVEX_SITE_SUFFIX);
  const siteCloudSlug = deploymentSlug(site.hostname, CONVEX_CLOUD_SUFFIX);
  const siteSiteSlug = deploymentSlug(site.hostname, CONVEX_SITE_SUFFIX);

  if (apiSiteSlug) {
    return {
      ok: false,
      reason: 'VITE_CONVEX_URL must not use a .convex.site host.',
    };
  }

  if (siteCloudSlug) {
    return {
      ok: false,
      reason: 'VITE_CONVEX_SITE_URL must not use a .convex.cloud host.',
    };
  }

  if (apiCloudSlug && siteSiteSlug && apiCloudSlug !== siteSiteSlug) {
    return {
      ok: false,
      reason: 'VITE_CONVEX_URL and VITE_CONVEX_SITE_URL must belong to the same Convex deployment.',
    };
  }

  return {
    ok: true,
    config: {
      convexUrl: api.origin,
      convexSiteUrl: site.origin,
    },
  };
}
