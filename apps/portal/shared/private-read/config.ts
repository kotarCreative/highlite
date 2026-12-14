/**
 * Server-only configuration rules shared by the Worker and Convex actions.
 * Each reader supplies its own environment values and exact upstream path.
 */

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;
const MAX_READ_TOKEN_LENGTH = 4_096;

/** Trim an environment value; missing, non-string, and blank values are absent. */
export function readConfigString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * The read token must be a single header-safe value. The relay and processor
 * each enforce that it is independent of their other credentials.
 */
export function parseReadToken(value: unknown): string | null {
  const token = readConfigString(value);
  if (!token || token.length > MAX_READ_TOKEN_LENGTH) return null;

  for (const character of token) {
    const code = character.charCodeAt(0);
    if (character.trim() === '' || code < 0x20 || code === 0x7f) return null;
  }

  return token;
}

/** A pinned Better Auth organization ID, not a workspace document or label. */
export function parsePinnedOrgId(value: unknown): string | null {
  const orgId = readConfigString(value);
  return orgId && ORG_ID_PATTERN.test(orgId) ? orgId : null;
}

/**
 * Parse an operator-provided endpoint whose path is pinned exactly. A
 * non-loopback host must use HTTPS; plain HTTP is accepted only for local
 * development. Credentials, queries, fragments, and other paths are rejected
 * so the fixed reader cannot be pointed at a different upstream route.
 */
export function parsePinnedEndpoint(value: string | null, path: string): URL | null {
  if (!value || value.length > 2_048) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) return null;
  if (url.hostname.includes('*') || url.username || url.password) return null;
  if (url.pathname !== path) return null;
  // URL.search/hash omit an empty delimiter, which would swallow a path suffix.
  if (url.href !== `${url.origin}${path}`) return null;

  return url;
}
