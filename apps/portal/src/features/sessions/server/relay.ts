import { readPrivate, type ReadFetch } from '../../../../shared/private-read/transport';
import {
  filterSessionList,
  parseSessionDetail,
  type SessionListResponse,
} from '../session-contract';
import {
  readGatewayBinaryResponse,
  readGatewayErrorResponse,
  readGatewayJsonResponse,
} from '../../read-gateway/server/responses';
import type { SessionResource } from './admission';
import type { SessionViewerConfig } from './config';

/** Only validated session resources may extend the pinned /v2/sessions base. */
export async function readRelayResource(
  config: SessionViewerConfig,
  resource: SessionResource,
  fetchImpl: ReadFetch,
  timeoutMs?: number,
): Promise<Response> {
  const request = { readToken: config.readToken, fetchImpl, timeoutMs };
  const base = config.endpoint.href;
  if (resource.kind === 'list') {
    const result = await readPrivate({
      ...request,
      url: base,
      accept: 'application/json',
      maxBytes: 8 * 1_024 * 1_024,
      parse: filterSessionList,
    });
    // A missing collection means the upstream itself is unavailable.
    if (!result.ok) return readGatewayErrorResponse('unavailable');
    const { sessions, truncated } = result.value;
    const payload: SessionListResponse = truncated ? { sessions, truncated } : { sessions };
    return readGatewayJsonResponse(payload);
  }

  const session = `${base}/${encodeURIComponent(resource.sessionId)}`;
  if (resource.kind === 'detail') {
    const result = await readPrivate({
      ...request,
      url: session,
      accept: 'application/json',
      maxBytes: 512 * 1_024,
      parse: parseSessionDetail,
    });
    return result.ok
      ? readGatewayJsonResponse(result.value)
      : readGatewayErrorResponse(result.kind);
  }

  const frame = resource.kind === 'frame';
  const contentType = frame ? 'image/png' : 'application/zip';
  const result = await readPrivate({
    ...request,
    url: frame ? `${session}/frames/${resource.frame}` : `${session}/bundle.zip`,
    accept: contentType,
    match: 'exact',
  });
  if (!result.ok) return readGatewayErrorResponse(result.kind);
  return readGatewayBinaryResponse(
    result.value,
    contentType,
    frame
      ? `inline; filename="frame-${resource.frame}.png"`
      : `attachment; filename="highlite-${resource.sessionId}.zip"`,
  );
}
