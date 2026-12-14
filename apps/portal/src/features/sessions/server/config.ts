import {
  parsePinnedEndpoint,
  parsePinnedOrgId,
  parseReadToken,
  readConfigString,
} from '../../../../shared/private-read/config';

/**
 * Server-only configuration for the pinned v2 relay reader.
 *
 * The endpoint, read token, and workspace pin are Worker runtime settings, not
 * VITE variables and never client input. There is exactly one relay and one
 * workspace per Worker: the browser's `workspace` value is an equality
 * assertion checked by the request handler, never a selector.
 *
 * Token and organization parsing are the shared read-gateway rules; this module
 * adds only the relay's exact `/v2/sessions` endpoint shape and its distinct
 * absent-versus-invalid deployment states.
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

const V2_READ_PATH = '/v2/sessions';

/**
 * Parse an operator-provided endpoint. A non-loopback relay must use HTTPS;
 * plain HTTP is accepted only for local development. The path must be exactly
 * `/v2/sessions` — no trailing slash, query, fragment, or credentials — so the
 * fixed reader cannot be pointed at v1 or an arbitrary upstream route.
 */
export function parseRelayEndpoint(value: string | null): URL | null {
  return parsePinnedEndpoint(value, V2_READ_PATH);
}

/**
 * Missing or malformed configuration fails closed as a generic 503. The read
 * token must be a single header-safe value; the relay itself enforces that it
 * is distinct from every ingest token.
 */
export function parseSessionViewerConfig(
  env: Record<string, string | undefined>,
): SessionViewerConfigResult {
  const endpointValue = readConfigString(env.HIGHLITE_RELAY_V2_ENDPOINT);
  const tokenValue = readConfigString(env.HIGHLITE_RELAY_READ_TOKEN);
  const orgValue = readConfigString(env.HIGHLITE_RELAY_VIEWER_ORG_ID);

  if (!endpointValue && !tokenValue && !orgValue) return { ok: false, reason: 'absent' };
  if (!endpointValue || !tokenValue || !orgValue) return { ok: false, reason: 'invalid' };

  const endpoint = parseRelayEndpoint(endpointValue);
  if (!endpoint) return { ok: false, reason: 'invalid' };

  const readToken = parseReadToken(tokenValue);
  if (!readToken) return { ok: false, reason: 'invalid' };

  const orgId = parsePinnedOrgId(orgValue);
  if (!orgId) return { ok: false, reason: 'invalid' };

  return { ok: true, config: { endpoint, readToken, orgId } };
}
