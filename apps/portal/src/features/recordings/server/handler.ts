import { checkRecordingAccess } from './access';
import { admitRecordingRequest } from './admission';
import { parseRecordingViewerConfig } from './config';
import {
  readGatewayBinaryResponse,
  readGatewayErrorResponse,
  readGatewayJsonResponse,
} from '../../read-gateway/server/responses';
import {
  readRecordingArtifact,
  readRecordingFrame,
  type RecordingFailureKind,
  type RecordingFetch,
} from '../../../../convex/captures/recordingArtifacts';

/**
 * Server-only gateway for processed portal recordings.
 *
 * Order is intentional and fail-closed:
 *  1. admit only same-origin GETs on the exact two paths and one query key;
 *  2. load the Worker's pinned processor origin, read token, and workspace pin;
 *     any missing, partial, or malformed configuration is a generic 503;
 *  3. require the browser's workspace assertion to equal the Worker pin;
 *  4. revalidate the live Better Auth session/current membership and the
 *     processed, unexpired row through the official Convex bridge for this
 *     exact pinned organization and session — on every detail and frame read;
 *  5. only then touch the processor.
 *
 * The processor origin, read token, and organization pin are never arguments.
 * This path is separate from the legacy relay gateway and never uses its
 * configuration, storage, or response mapping.
 */

export interface RecordingViewerDeps {
  /** Worker runtime environment. Injected in tests. */
  env: Record<string, string | undefined>;
  /** Processor transport. Injected in tests; the real one is global fetch. */
  artifactFetch: RecordingFetch;
  /** `fetchAuthQuery(api.captureUploads.canReadProcessed, { expectedOrgId, sessionId })`. */
  checkAccess: (expectedOrgId: string, sessionId: string) => Promise<unknown>;
  /** Test-only overrides for processor timeouts. */
  detailTimeoutMs?: number;
  frameTimeoutMs?: number;
}

function artifactFailure(kind: RecordingFailureKind): Response {
  return kind === 'not_found'
    ? readGatewayErrorResponse(404, 'not_found')
    : readGatewayErrorResponse(503, 'unavailable');
}

export async function handleRecordingRequest(
  request: Request,
  deps: RecordingViewerDeps,
): Promise<Response> {
  const admission = admitRecordingRequest(request);
  if (!admission.ok) {
    return readGatewayErrorResponse(admission.status, admission.error, admission.headers);
  }

  const config = parseRecordingViewerConfig(deps.env);
  if (!config) return readGatewayErrorResponse(503, 'unavailable');

  // The browser value is an assertion against the one pinned workspace, never
  // a tenant selector. Compare before any auth or processor I/O.
  if (admission.workspace !== config.orgId) {
    return readGatewayErrorResponse(403, 'forbidden');
  }

  const { resource } = admission;
  const access = await checkRecordingAccess(deps.checkAccess, config.orgId, resource.sessionId);
  if (!access.ok) return readGatewayErrorResponse(access.status, access.error);

  switch (resource.kind) {
    case 'detail': {
      const result = await readRecordingArtifact(
        config,
        deps.artifactFetch,
        resource.sessionId,
        deps.detailTimeoutMs,
      );
      if (!result.ok) return artifactFailure(result.kind);
      return readGatewayJsonResponse(result.value);
    }
    case 'frame': {
      const result = await readRecordingFrame(
        config,
        deps.artifactFetch,
        resource.sessionId,
        resource.index,
        deps.frameTimeoutMs,
      );
      if (!result.ok) return artifactFailure(result.kind);
      return readGatewayBinaryResponse(
        result.value.body,
        'image/png',
        `inline; filename="frame-${resource.index}.png"`,
      );
    }
  }
}
