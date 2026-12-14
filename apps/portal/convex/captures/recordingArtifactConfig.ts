import {
  parsePinnedEndpoint,
  parsePinnedOrgId,
  parseReadToken,
  readConfigString,
} from '../../shared/private-read/config';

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

/**
 * Parse an operator-provided processor origin. A non-loopback processor must
 * use HTTPS; plain HTTP is accepted only for local development. The value must
 * be a bare origin: no path, query, fragment, credentials, or wildcard.
 */
export function parseArtifactOrigin(value: string | null): URL | null {
  return parsePinnedEndpoint(value, '/');
}

/**
 * Missing, partial, or malformed configuration fails closed as a generic 503.
 * The read token must be a single header-safe value; it is independent of the
 * processor intake token, the legacy relay token, and every browser value.
 */
export function parseRecordingArtifactConfig(
  env: Record<string, string | undefined>,
): RecordingArtifactConfig | null {
  const origin = parseArtifactOrigin(readConfigString(env.HIGHLITE_CAPTURE_ARTIFACT_ORIGIN));
  const readToken = parseReadToken(env.HIGHLITE_CAPTURE_ARTIFACT_TOKEN);
  const orgId = parsePinnedOrgId(env.HIGHLITE_CAPTURE_ARTIFACT_ORG_ID);
  return origin && readToken && orgId ? { origin, readToken, orgId } : null;
}
