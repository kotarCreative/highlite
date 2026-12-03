/**
 * Server-only configuration for the private recording artifact reader.
 *
 * The origin, read token, and workspace pin are runtime settings: Worker/SSR
 * environment values for the authenticated Sessions reader and Convex
 * deployment variables for the workflow reader. They are not VITE variables
 * and never client input. There is exactly one processor and one workspace per
 * deployment: the browser's `workspace` value is an equality assertion checked
 * by the request handler, never a selector. This is a separate path from the
 * legacy relay reader; its configuration names are not shared, and neither can
 * stand in for the other.
 */

export interface RecordingArtifactConfig {
  /** Bare processor origin, HTTPS (loopback HTTP only for local tests). */
  origin: URL;
  /** Processor read credential. Sent only as `Authorization: Bearer`. */
  readToken: string;
  /** Better Auth organization pinned to this Worker and processor. */
  orgId: string;
}

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;
const MAX_READ_TOKEN_LENGTH = 4_096;

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Parse an operator-provided processor origin. A non-loopback processor must
 * use HTTPS; plain HTTP is accepted only for local development. The value must
 * be a bare origin: no path, query, fragment, credentials, or wildcard.
 */
export function parseArtifactOrigin(value: string | null): URL | null {
  if (!value || value.length > 2_048) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) return null;
  if (url.hostname.includes('*')) return null;
  if (url.username || url.password) return null;
  if (url.pathname !== '/') return null;
  if (url.search || url.hash) return null;

  return new URL(url.origin);
}

/**
 * Missing, partial, or malformed configuration fails closed as a generic 503.
 * The read token must be a single header-safe value; it is independent of the
 * processor intake token, the legacy relay token, and every browser value.
 */
export function parseRecordingArtifactConfig(
  env: Record<string, string | undefined>,
): RecordingArtifactConfig | null {
  const originValue = nonEmpty(env.HIGHLITE_CAPTURE_ARTIFACT_ORIGIN);
  const readToken = nonEmpty(env.HIGHLITE_CAPTURE_ARTIFACT_TOKEN);
  const orgId = nonEmpty(env.HIGHLITE_CAPTURE_ARTIFACT_ORG_ID);

  if (!originValue || !readToken || !orgId) return null;

  const origin = parseArtifactOrigin(originValue);
  if (!origin) return null;
  if (readToken.length > MAX_READ_TOKEN_LENGTH) return null;
  for (const character of readToken) {
    const code = character.charCodeAt(0);
    if (character.trim() === '' || code < 0x20 || code === 0x7f) return null;
  }
  if (!ORG_ID_PATTERN.test(orgId)) return null;

  return { origin, readToken, orgId };
}
