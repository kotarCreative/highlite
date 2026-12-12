import type { GenericId } from 'convex/values';

import { internal } from './_generated/api';
import { httpAction } from './_generated/server';
import { verifyCaptureCapability } from './captures/captureCapability';
import { readCaptureProcessorConfig, readCaptureSigningSecret } from './captures/captureConfig';
import {
  CAPTURE_CLAIM_HEADER_LOWER,
  CAPTURE_MAX_UPLOAD_BYTES,
  isCaptureClaimToken,
  isCaptureSessionId,
  isCaptureUploadId,
  isCaptureRetryClass,
  normalizeCaptureOrigin,
  parseCaptureCapability,
  readBearerToken,
  safeEqual,
} from './captures/capturePolicy';
import {
  decodeSessionMetadataHeader,
  SESSION_METADATA_HEADER_NAME,
  SESSION_METADATA_HEADER_NAME_LOWER,
} from './captures/sessionMetadata';
import {
  parseWorkflowDisclosureHeader,
  WORKFLOW_DISCLOSURE_HEADER_NAME,
  WORKFLOW_DISCLOSURE_HEADER_NAME_LOWER,
} from './automations/workflowDisclosure';

/**
 * Edge adapter for the opt-in first-pilot raw-source upload.
 *
 * POST/OPTIONS `/api/capture-upload` is the only browser-facing intake. It
 * resolves the registered site from the browser's bearer capability and the
 * exact request Origin, then verifies the site-scoped HMAC before reading the
 * body. There is no deployment-wide ingest token: a removed site, a key from
 * another origin, and an old snippet all fail closed.
 *
 * GET `/api/capture-upload/source?id=...` is a server-only operational route.
 * It requires a separate processor token, has no browser CORS or credentials,
 * pins the organization from deployment configuration, and returns stored
 * bytes directly through `ctx.storage.get`. It never mints a public URL.
 */

const ALLOWED_REQUEST_HEADERS = new Set([
  'authorization',
  'content-type',
  'x-highlite-upload-id',
  SESSION_METADATA_HEADER_NAME_LOWER,
  WORKFLOW_DISCLOSURE_HEADER_NAME_LOWER,
]);
const ALLOWED_REQUEST_HEADERS_VALUE = `Authorization, Content-Type, X-Highlite-Upload-Id, ${SESSION_METADATA_HEADER_NAME}, ${WORKFLOW_DISCLOSURE_HEADER_NAME}`;

const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const ZIP_CONTENT_TYPE = 'application/zip';
const OPAQUE_ERROR = 'Upload rejected.';

function corsHeaders(origin: string): Headers {
  return new Headers({
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': ALLOWED_REQUEST_HEADERS_VALUE,
    'Access-Control-Expose-Headers': 'X-Highlite-Upload-Id, Retry-After',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
}

function responseHeaders(origin?: string): Headers {
  const headers = origin === undefined ? new Headers() : corsHeaders(origin);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return headers;
}

function jsonResponse(
  status: number,
  body: object,
  origin?: string,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = responseHeaders(origin);
  headers.set('Content-Type', JSON_CONTENT_TYPE);
  for (const [name, value] of Object.entries(extraHeaders ?? {})) {
    headers.set(name, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function opaqueError(status: number, origin?: string): Response {
  return jsonResponse(status, { error: OPAQUE_ERROR }, origin);
}

/**
 * Tell a caller to retry manually later. No automatic retry is implied; the
 * browser still owns the visible retry action. `Retry-After` is exposed to the
 * embed so it can wait if it chooses.
 */
function retryLater(status: 409 | 503, origin: string): Response {
  return jsonResponse(status, { error: OPAQUE_ERROR }, origin, {
    'Retry-After': '1',
  });
}

function requestOrigin(request: Request): string | null {
  const value = request.headers.get('origin');
  return value === null ? null : normalizeCaptureOrigin(value);
}

function requestedHeadersAreAllowed(request: Request): boolean {
  const raw = request.headers.get('access-control-request-headers');
  if (raw === null) {
    return true;
  }
  const names = raw
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0);
  return names.length > 0 && names.every((name) => ALLOWED_REQUEST_HEADERS.has(name));
}

function parseContentLength(value: string | null): number | null | 'invalid' {
  if (value === null) {
    return null;
  }
  if (!/^\d+$/.test(value)) {
    return 'invalid';
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : 'invalid';
}

type BoundedBody =
  | { status: 'ok'; blob: Blob; sizeBytes: number }
  | { status: 'too_large' | 'empty' | 'failed' };

type ReservationResult =
  | { kind: 'reserved'; reservationId: GenericId<'captureUploads'>; sessionId: string }
  | { kind: 'duplicate'; sessionId: string }
  | { kind: 'pending' }
  | { kind: 'limit' }
  | { kind: 'rejected' };

type FinalizeResult =
  | { kind: 'created'; sessionId: string }
  | { kind: 'duplicate'; sessionId: string }
  | { kind: 'retry' };

/**
 * Buffer the request body without ever holding more than the hard limit.
 * Content-Length is an early rejection hint only; the streamed byte count is
 * authoritative and cancels the read as soon as it is exceeded. No storage
 * write happens here: the reservation mutation validates the retry key and
 * live cap before the caller stores anything.
 */
async function readBoundedBody(request: Request): Promise<BoundedBody> {
  const body = request.body;
  if (body === null) {
    return { status: 'empty' };
  }

  const reader = body.getReader();
  const chunks: BlobPart[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > CAPTURE_MAX_UPLOAD_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // The rejection is already decided.
        }
        return { status: 'too_large' };
      }
      // The ArrayBufferLike generic does not matter to Blob at runtime.
      chunks.push(value as unknown as BlobPart);
    }
  } catch {
    return { status: 'failed' };
  }

  if (total === 0) {
    return { status: 'empty' };
  }

  return {
    status: 'ok',
    blob: new Blob(chunks, { type: ZIP_CONTENT_TYPE }),
    sizeBytes: total,
  };
}

export const captureUploadOptions = httpAction(async (ctx, request) => {
  const signingSecret = readCaptureSigningSecret();
  if (signingSecret === null) {
    return opaqueError(503);
  }

  const origin = requestOrigin(request);
  if (origin === null) {
    return opaqueError(403);
  }

  let registered: boolean;
  try {
    registered = await ctx.runQuery(internal.captureUploads.originHasRegisteredSite, { origin });
  } catch {
    return opaqueError(503);
  }
  if (!registered) {
    return opaqueError(403);
  }

  const requestedMethod = request.headers.get('access-control-request-method');
  if (requestedMethod !== null && requestedMethod.toUpperCase() !== 'POST') {
    return opaqueError(403, origin);
  }
  if (!requestedHeadersAreAllowed(request)) {
    return opaqueError(403, origin);
  }

  return new Response(null, {
    status: 204,
    headers: corsHeaders(origin),
  });
});

export const captureUploadPost = httpAction(async (ctx, request) => {
  const signingSecret = readCaptureSigningSecret();
  if (signingSecret === null) {
    return opaqueError(503);
  }

  const origin = requestOrigin(request);
  if (origin === null) {
    return opaqueError(403);
  }

  const token = readBearerToken(request.headers.get('authorization'));
  if (token === null) {
    return opaqueError(401, origin);
  }

  const parsed = parseCaptureCapability(token);
  if (parsed === null) {
    return opaqueError(401, origin);
  }

  let site: {
    embedId: GenericId<'embeds'>;
    publicKey: string;
    origin: string;
    orgId: string;
  } | null;
  try {
    site = await ctx.runQuery(internal.captureUploads.resolveUploadSite, {
      publicKey: parsed.publicKey,
      origin,
    });
  } catch {
    return opaqueError(503, origin);
  }
  if (site === null) {
    return opaqueError(401, origin);
  }

  let authorized: boolean;
  try {
    authorized = await verifyCaptureCapability(signingSecret, token, {
      publicKey: site.publicKey,
      origin: site.origin,
      orgId: site.orgId,
    });
  } catch {
    return opaqueError(503, origin);
  }
  if (!authorized) {
    return opaqueError(401, origin);
  }

  const contentType = request.headers.get('content-type');
  const mediaType = contentType?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== ZIP_CONTENT_TYPE) {
    return opaqueError(415, origin);
  }

  const contentEncoding = request.headers.get('content-encoding');
  if (contentEncoding !== null && contentEncoding.trim().toLowerCase() !== 'identity') {
    return opaqueError(415, origin);
  }

  const rawUploadId = request.headers.get('x-highlite-upload-id');
  const uploadId = rawUploadId?.trim().toLowerCase();
  if (uploadId === undefined || !isCaptureUploadId(uploadId)) {
    return opaqueError(400, origin);
  }

  const metadataHeader = decodeSessionMetadataHeader(
    request.headers.get(SESSION_METADATA_HEADER_NAME_LOWER),
  );
  if (metadataHeader.status === 'invalid') {
    return opaqueError(400, origin);
  }
  const metadata = metadataHeader.status === 'ok' ? metadataHeader.value : undefined;

  // The versioned disclosure marker is a consent record, not authorization.
  // An unknown version is treated as absent; the upload itself stays valid.
  const workflowDisclosure = parseWorkflowDisclosureHeader(
    request.headers.get(WORKFLOW_DISCLOSURE_HEADER_NAME_LOWER),
  );

  const contentLength = parseContentLength(request.headers.get('content-length'));
  if (contentLength === 'invalid') {
    return opaqueError(400, origin);
  }
  if (contentLength !== null && contentLength > CAPTURE_MAX_UPLOAD_BYTES) {
    return opaqueError(413, origin);
  }

  const body = await readBoundedBody(request);
  if (body.status === 'too_large') {
    return opaqueError(413, origin);
  }
  if (body.status !== 'ok') {
    return opaqueError(body.status === 'empty' ? 400 : 503, origin);
  }

  let reservation: ReservationResult;
  try {
    reservation = await ctx.runMutation(internal.captureUploads.reserveUpload, {
      orgId: site.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId,
      sizeBytes: body.sizeBytes,
      ...(metadata !== undefined ? { metadata } : {}),
    });
  } catch {
    return opaqueError(503, origin);
  }

  if (reservation.kind === 'duplicate') {
    return jsonResponse(200, { sessionId: reservation.sessionId, status: 'queued' }, origin, {
      'X-Highlite-Upload-Id': uploadId,
    });
  }
  if (reservation.kind === 'pending') {
    return retryLater(409, origin);
  }
  if (reservation.kind === 'limit') {
    return opaqueError(429, origin);
  }
  if (reservation.kind === 'rejected') {
    return opaqueError(400, origin);
  }

  // The reservation now owns a live slot, so storage is the first durable
  // byte write. Remainder of the inherent window: if this action dies after
  // `store` returns and before `finalizeUpload` commits, the reservation row
  // expires without a storage ID and the Blob has no handle. Convex exposes no
  // lookup from an upload key to a storage ID, so closing that would require a
  // speculative global storage sweep; this path deliberately does not sweep.
  let storageId: GenericId<'_storage'>;
  try {
    storageId = await ctx.storage.store(body.blob);
  } catch {
    await ctx
      .runMutation(internal.captureUploads.releaseReservation, {
        orgId: site.orgId,
        reservationId: reservation.reservationId,
      })
      .catch(() => undefined);
    return opaqueError(503, origin);
  }

  let finalized: FinalizeResult;
  try {
    finalized = await ctx.runMutation(internal.captureUploads.finalizeUpload, {
      orgId: site.orgId,
      embedId: site.embedId,
      origin: site.origin,
      reservationId: reservation.reservationId,
      storageId,
      ...(workflowDisclosure !== undefined ? { workflowDisclosure } : {}),
    });
  } catch {
    await ctx
      .runMutation(internal.captureUploads.abandonUpload, {
        orgId: site.orgId,
        reservationId: reservation.reservationId,
        storageId,
      })
      .catch(() => undefined);
    return opaqueError(503, origin);
  }

  if (finalized.kind === 'created') {
    return jsonResponse(201, { sessionId: finalized.sessionId, status: 'queued' }, origin, {
      'X-Highlite-Upload-Id': uploadId,
    });
  }
  if (finalized.kind === 'duplicate') {
    return jsonResponse(200, { sessionId: finalized.sessionId, status: 'queued' }, origin, {
      'X-Highlite-Upload-Id': uploadId,
    });
  }

  return retryLater(503, origin);
});

function processorOrg(request: Request): string | Response {
  if (request.headers.has('origin')) return opaqueError(403);
  const config = readCaptureProcessorConfig();
  if (config === null) {
    return opaqueError(503);
  }

  const token = readBearerToken(request.headers.get('authorization'));
  if (token === null || !safeEqual(token, config.processorToken)) {
    return opaqueError(401);
  }
  return config.orgId;
}

function processorLease(request: Request): string | null | 'invalid' {
  const value = request.headers.get(CAPTURE_CLAIM_HEADER_LOWER);
  if (value === null) return null;
  return isCaptureClaimToken(value) ? value : 'invalid';
}

export const captureUploadSource = httpAction(async (ctx, request) => {
  const orgId = processorOrg(request);
  if (typeof orgId !== 'string') return orgId;

  const url = new URL(request.url);
  const ids = url.searchParams.getAll('id');
  if (ids.length !== 1 || !isCaptureSessionId(ids[0]!)) {
    return opaqueError(400);
  }
  const sessionId = ids[0]!;
  const leaseToken = processorLease(request);
  if (leaseToken === 'invalid') return opaqueError(400);

  let source:
    | { kind: 'source'; storageId: GenericId<'_storage'>; sizeBytes: number }
    | { kind: 'gone' }
    | { kind: 'stale' };
  try {
    source = await ctx.runMutation(internal.captureUploads.sourceForProcessor, {
      orgId,
      sessionId,
      ...(leaseToken !== null ? { leaseToken } : {}),
    });
  } catch {
    return opaqueError(503);
  }

  if (source.kind === 'stale') {
    return opaqueError(409);
  }
  if (source.kind === 'gone') {
    return opaqueError(404);
  }

  const blob = await ctx.storage.get(source.storageId);
  if (blob === null) {
    return opaqueError(404);
  }

  return new Response(blob, {
    status: 200,
    headers: {
      'Content-Type': ZIP_CONTENT_TYPE,
      'Content-Length': String(blob.size),
      'Content-Disposition': `attachment; filename="${sessionId}.zip"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

/** Legacy read-only discovery. New processors use the atomic claim route. */
export const captureUploadWork = httpAction(async (ctx, request) => {
  const orgId = processorOrg(request);
  if (typeof orgId !== 'string') return orgId;
  if (new URL(request.url).search) return opaqueError(400);
  try {
    const jobs = await ctx.runQuery(internal.captureUploads.workForProcessor, { orgId });
    return jsonResponse(200, { jobs });
  } catch {
    return opaqueError(503);
  }
});

export const captureUploadClaim = httpAction(async (ctx, request) => {
  const orgId = processorOrg(request);
  if (typeof orgId !== 'string') return orgId;
  if (new URL(request.url).search) return opaqueError(400);
  try {
    const job = await ctx.runMutation(internal.captureUploads.claimProcessorJob, { orgId });
    return jsonResponse(200, { job });
  } catch {
    return opaqueError(503);
  }
});

export const captureUploadOutcome = httpAction(async (ctx, request) => {
  const orgId = processorOrg(request);
  if (typeof orgId !== 'string') return orgId;
  const params = new URL(request.url).searchParams;
  const sessionId = params.get('id');
  const status = params.get('status');
  const rawFailureClass = params.get('class');
  const retryClass =
    rawFailureClass !== null && status === 'retry' && isCaptureRetryClass(rawFailureClass)
      ? rawFailureClass
      : null;
  const hasExpectedParams =
    sessionId !== null &&
    isCaptureSessionId(sessionId) &&
    (status === 'processed' || status === 'failed' || status === 'retry') &&
    (rawFailureClass === null || retryClass !== null) &&
    (rawFailureClass === null || status === 'retry');
  if (!hasExpectedParams || params.size !== (rawFailureClass === null ? 2 : 3)) {
    return opaqueError(400);
  }
  const leaseToken = processorLease(request);
  if (leaseToken === 'invalid') return opaqueError(400);

  try {
    const saved = await ctx.runMutation(internal.captureUploads.recordProcessingOutcome, {
      orgId,
      sessionId: sessionId!,
      status: status!,
      ...(leaseToken !== null ? { leaseToken } : {}),
      ...(retryClass !== null ? { failureClass: retryClass } : {}),
    });
    if (saved.kind === 'recorded' || saved.kind === 'duplicate' || saved.kind === 'failed') {
      return new Response(null, { status: 204, headers: responseHeaders() });
    }
    return opaqueError(saved.kind === 'stale' ? 409 : 404);
  } catch {
    return opaqueError(503);
  }
});
