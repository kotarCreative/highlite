import {
  parseArtifactOrigin,
  type RecordingArtifactConfig,
} from '../../../../convex/captures/recordingArtifactConfig';
import {
  parsePinnedOrgId,
  parseReadToken,
  readConfigString,
} from '../../read-gateway/server/config';

/**
 * Server-only configuration for the processed-recording read gateway.
 *
 * The three Worker/SSR names are unchanged. Token and organization validation
 * are the shared read-gateway rules. The bare processor origin keeps its own
 * rule in `convex/captures/recordingArtifactConfig.ts`, which the Convex workflow
 * reader also uses; this adapter must not restate it.
 *
 * There is exactly one processor and one workspace per deployment: the
 * browser's `workspace` value is an equality assertion checked by the request
 * handler, never a selector. Any missing or malformed value fails closed; this
 * path has no `not_configured` state.
 */
export function parseRecordingViewerConfig(
  env: Record<string, string | undefined>,
): RecordingArtifactConfig | null {
  const originValue = readConfigString(env.HIGHLITE_CAPTURE_ARTIFACT_ORIGIN);
  const tokenValue = readConfigString(env.HIGHLITE_CAPTURE_ARTIFACT_TOKEN);
  const orgValue = readConfigString(env.HIGHLITE_CAPTURE_ARTIFACT_ORG_ID);
  if (!originValue || !tokenValue || !orgValue) return null;

  const origin = parseArtifactOrigin(originValue);
  if (!origin) return null;

  const readToken = parseReadToken(tokenValue);
  if (!readToken) return null;

  const orgId = parsePinnedOrgId(orgValue);
  if (!orgId) return null;

  return { origin, readToken, orgId };
}
