/**
 * Server-only configuration for the pinned v2 relay reader.
 *
 * The endpoint, read token, and workspace pin are Worker runtime settings, not
 * VITE variables and never client input. There is exactly one relay and one
 * workspace per Worker: the browser's `workspace` value is an equality
 * assertion checked by the request handler, never a selector.
 */

export interface SessionViewerConfig {
  /** Exact relay read base, always `<origin>/v2/sessions`. */
  endpoint: URL;
  /** Relay read credential. Sent only as `Authorization: Bearer`. */
  readToken: string;
  /** Better Auth organization pinned to this Worker and relay namespace. */
  orgId: string;
}

/**
 * `absent` means the Worker carries no relay read configuration at all; it is a
 * deliberate deployment state (a portal with no legacy relay), not a failure.
 * `invalid` means configuration exists but is incomplete or unsafe, which stays
 * a generic failure so a typo is never reported as "not set up". Callers decide
 * who may learn the difference; the parser itself reveals nothing.
 */
export type SessionViewerConfigResult =
  | { ok: true; config: SessionViewerConfig }
  | { ok: false; reason: 'absent' | 'invalid' };

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;
const MAX_READ_TOKEN_LENGTH = 4_096;
const V2_READ_PATH = '/v2/sessions';

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Parse an operator-provided endpoint. A non-loopback relay must use HTTPS;
 * plain HTTP is accepted only for local development. The path must be exactly
 * `/v2/sessions` — no trailing slash, query, fragment, or credentials — so the
 * fixed reader cannot be pointed at v1 or an arbitrary upstream route.
 */
export function parseRelayEndpoint(value: string | null): URL | null {
  if (!value || value.length > 2_048) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) return null;
  if (url.username || url.password) return null;
  if (url.pathname !== V2_READ_PATH) return null;
  if (url.search || url.hash) return null;

  return url;
}

/**
 * Missing or malformed configuration fails closed as a generic 503. The read
 * token must be a single header-safe value; the relay itself enforces that it
 * is distinct from every ingest token.
 */
export function parseSessionViewerConfig(
  env: Record<string, string | undefined>,
): SessionViewerConfigResult {
  const endpointValue = nonEmpty(env.HIGHLITE_RELAY_V2_ENDPOINT);
  const readToken = nonEmpty(env.HIGHLITE_RELAY_READ_TOKEN);
  const orgId = nonEmpty(env.HIGHLITE_RELAY_VIEWER_ORG_ID);

  if (!endpointValue && !readToken && !orgId) return { ok: false, reason: 'absent' };
  if (!endpointValue || !readToken || !orgId) return { ok: false, reason: 'invalid' };

  const endpoint = parseRelayEndpoint(endpointValue);
  if (!endpoint) return { ok: false, reason: 'invalid' };
  if (readToken.length > MAX_READ_TOKEN_LENGTH) return { ok: false, reason: 'invalid' };
  for (const character of readToken) {
    const code = character.charCodeAt(0);
    if (character.trim() === '' || code < 0x20 || code === 0x7f) {
      return { ok: false, reason: 'invalid' };
    }
  }
  if (!ORG_ID_PATTERN.test(orgId)) return { ok: false, reason: 'invalid' };

  return { ok: true, config: { endpoint, readToken, orgId } };
}
