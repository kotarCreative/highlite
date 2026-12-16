import { parseRecordingArtifactConfig } from '../../../../convex/captures/recordingArtifactConfig';
import {
  readRecordingArtifact,
  readRecordingContext,
  readRecordingFrame,
  type RecordingFetch,
} from '../../../../convex/captures/recordingArtifacts';
import { checkReadAccess } from '../../read-gateway/server/access';
import { admitReadRequest } from '../../read-gateway/server/admission';
import {
  readGatewayBinaryResponse,
  readGatewayErrorResponse,
  readGatewayJsonResponse,
} from '../../read-gateway/server/responses';
import { parseRecordingResource } from './admission';
import type { RecordingInteractionEvidence } from '../interaction-contract';

export interface RecordingViewerDeps {
  env: Record<string, string | undefined>;
  artifactFetch: RecordingFetch;
  checkAccess: (expectedOrgId: string, sessionId: string) => Promise<unknown>;
  detailTimeoutMs?: number;
  frameTimeoutMs?: number;
}

export async function handleRecordingRequest(
  request: Request,
  deps: RecordingViewerDeps,
): Promise<Response> {
  const admission = admitReadRequest(request, parseRecordingResource);
  if (!admission.ok) return readGatewayErrorResponse(admission.error);

  const config = parseRecordingArtifactConfig(deps.env);
  if (!config) return readGatewayErrorResponse('unavailable');

  const { resource, workspace } = admission;
  const access = await checkReadAccess(workspace, config.orgId, {
    kind: 'processed',
    sessionId: resource.sessionId,
    check: deps.checkAccess,
  });
  if (!access.ok) return readGatewayErrorResponse(access.error);

  if (resource.kind === 'detail') {
    const result = await readRecordingArtifact(
      config,
      deps.artifactFetch,
      resource.sessionId,
      deps.detailTimeoutMs,
    );
    return result.ok
      ? readGatewayJsonResponse(result.value)
      : readGatewayErrorResponse(result.kind);
  }
  if (resource.kind === 'interactions') {
    const result = await readRecordingContext(
      config,
      deps.artifactFetch,
      resource.sessionId,
      deps.detailTimeoutMs,
    );
    if (!result.ok) return readGatewayErrorResponse(result.kind);

    const evidence: RecordingInteractionEvidence = {
      actions: result.value.actions.map(({ seq, atMs, action, frameIndexes }) => ({
        seq,
        atMs,
        action,
        frameIndexes,
      })),
    };
    return readGatewayJsonResponse(evidence);
  }

  const result = await readRecordingFrame(
    config,
    deps.artifactFetch,
    resource.sessionId,
    resource.index,
    deps.frameTimeoutMs,
  );
  if (!result.ok) return readGatewayErrorResponse(result.kind);
  return readGatewayBinaryResponse(
    result.value,
    'image/png',
    `inline; filename="frame-${resource.index}.png"`,
  );
}
