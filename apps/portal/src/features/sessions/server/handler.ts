import { admitSessionRequest } from './admission';
import { checkSessionViewerAccess } from './access';
import { parseSessionViewerConfig } from './config';
import {
  readGatewayBinaryResponse,
  readGatewayErrorResponse,
  readGatewayJsonResponse,
} from '../../read-gateway/server/responses';
import {
  readRelayBundle,
  readRelayFrame,
  readRelaySessionDetail,
  readRelaySessionList,
  type RelayFailureKind,
  type RelayFetch,
} from './relay';
import type { SessionListResponse } from '../session-contract';

/**
 * Server-only gateway for the read-only Sessions view.
 *
 * Order is intentional and fail-closed:
 *  1. admit only same-origin GETs on the exact four paths and one query key;
 *  2. load the Worker's pinned relay read configuration; a partial or malformed
 *     configuration is a generic 503, while a Worker with no relay configuration
 *     at all reports `not_configured` only after step 4 has proven membership;
 *  3. require the browser's workspace assertion to equal the Worker pin;
 *  4. revalidate the live Better Auth session/current membership through the
 *     official Convex bridge for this exact pinned organization;
 *  5. only then touch the relay.
 *
 * The relay endpoint, read token, and organization pin are never arguments.
 * Every response is rebuilt locally, so upstream headers/errors cannot leak.
 */

export interface SessionViewerDeps {
  /** Worker runtime environment. Injected in tests. */
  env: Record<string, string | undefined>;
  /** Relay transport. Injected in tests; the real one is global fetch. */
  relayFetch: RelayFetch;
  /** `fetchAuthQuery(api.workspaces.sessionViewerAccess, { expectedOrgId })`. */
  checkAccess: (expectedOrgId: string) => Promise<unknown>;
  /** Test-only override for relay timeouts. */
  relayTimeoutMs?: number;
}

function relayFailure(kind: RelayFailureKind): Response {
  return kind === 'not_found'
    ? readGatewayErrorResponse(404, 'not_found')
    : readGatewayErrorResponse(503, 'unavailable');
}

export async function handleSessionRequest(
  request: Request,
  deps: SessionViewerDeps,
): Promise<Response> {
  const admission = admitSessionRequest(request);
  if (!admission.ok) {
    return readGatewayErrorResponse(admission.status, admission.error, admission.headers);
  }

  const configured = parseSessionViewerConfig(deps.env);
  if (!configured.ok) {
    // An incomplete or malformed configuration is a real failure and stays
    // generic. A Worker with no relay setting at all is a deliberate deployment
    // state, but that fact is only reported to a caller whose live session and
    // current membership have just been validated through the official bridge;
    // anonymous and non-member callers get the same response as any other
    // deployment, and no relay is contacted either way.
    if (configured.reason === 'invalid') return readGatewayErrorResponse(503, 'unavailable');

    const absentAccess = await checkSessionViewerAccess(deps.checkAccess, admission.workspace);
    if (!absentAccess.ok) {
      return readGatewayErrorResponse(absentAccess.status, absentAccess.error);
    }
    return readGatewayErrorResponse(503, 'not_configured');
  }
  const config = configured.config;

  // The browser value is an assertion against the one pinned workspace, never
  // a tenant selector. Compare before any auth or relay I/O.
  if (admission.workspace !== config.orgId) {
    return readGatewayErrorResponse(403, 'forbidden');
  }

  const access = await checkSessionViewerAccess(deps.checkAccess, config.orgId);
  if (!access.ok) return readGatewayErrorResponse(access.status, access.error);

  switch (admission.resource.kind) {
    case 'list': {
      const result = await readRelaySessionList(config, deps.relayFetch, deps.relayTimeoutMs);
      if (!result.ok) return relayFailure(result.kind);

      const payload: SessionListResponse = result.value.truncated
        ? { sessions: result.value.sessions, truncated: true }
        : { sessions: result.value.sessions };
      return readGatewayJsonResponse(payload);
    }
    case 'detail': {
      const result = await readRelaySessionDetail(
        config,
        deps.relayFetch,
        admission.resource.sessionId,
        deps.relayTimeoutMs,
      );
      if (!result.ok) return relayFailure(result.kind);
      return readGatewayJsonResponse(result.value);
    }
    case 'frame': {
      const result = await readRelayFrame(
        config,
        deps.relayFetch,
        admission.resource.sessionId,
        admission.resource.frame,
        deps.relayTimeoutMs,
      );
      if (!result.ok) return relayFailure(result.kind);
      return readGatewayBinaryResponse(
        result.value.body,
        'image/png',
        `inline; filename="frame-${admission.resource.frame}.png"`,
      );
    }
    case 'bundle': {
      const result = await readRelayBundle(
        config,
        deps.relayFetch,
        admission.resource.sessionId,
        deps.relayTimeoutMs,
      );
      if (!result.ok) return relayFailure(result.kind);
      return readGatewayBinaryResponse(
        result.value.body,
        'application/zip',
        `attachment; filename="highlite-${admission.resource.sessionId}.zip"`,
      );
    }
  }
}
