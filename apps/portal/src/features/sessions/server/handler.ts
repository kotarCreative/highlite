import type { ReadFetch } from '../../../../shared/private-read/transport';
import { checkReadAccess } from '../../read-gateway/server/access';
import { admitReadRequest } from '../../read-gateway/server/admission';
import { readGatewayErrorResponse } from '../../read-gateway/server/responses';
import { parseSessionResource } from './admission';
import { parseSessionViewerConfig } from './config';
import { readRelayResource } from './relay';

export interface SessionViewerDeps {
  env: Record<string, string | undefined>;
  relayFetch: ReadFetch;
  checkAccess: (expectedOrgId: string) => Promise<unknown>;
  relayTimeoutMs?: number;
}

export async function handleSessionRequest(
  request: Request,
  deps: SessionViewerDeps,
): Promise<Response> {
  const admission = admitReadRequest(request, parseSessionResource);
  if (!admission.ok) return readGatewayErrorResponse(admission.error);

  const configured = parseSessionViewerConfig(deps.env);
  if (!configured.ok && configured.reason === 'invalid')
    return readGatewayErrorResponse('unavailable');

  // With no relay there is no pin. The assertion can only verify membership
  // before disclosing that state; it can never select a relay or workspace.
  const access = await checkReadAccess(
    admission.workspace,
    configured.ok ? configured.config.orgId : admission.workspace,
    { kind: 'membership', check: deps.checkAccess },
  );
  if (!access.ok) return readGatewayErrorResponse(access.error);
  if (!configured.ok) return readGatewayErrorResponse('not_configured');

  return readRelayResource(
    configured.config,
    admission.resource,
    deps.relayFetch,
    deps.relayTimeoutMs,
  );
}
