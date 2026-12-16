import { v } from 'convex/values';

import { components } from './_generated/api';
import { internalMutation, internalQuery, query } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import {
  CAPTURE_CLAIM_LEASE_MS,
  CAPTURE_CLAIM_SCAN_LIMIT,
  CAPTURE_CLEANUP_BATCH,
  CAPTURE_MAX_TRANSIENT_RETRIES,
  CAPTURE_MAX_UPLOAD_BYTES,
  CAPTURE_QUEUE_LIMIT,
  CAPTURE_RESERVATION_TTL_MS,
  CAPTURE_SOURCE_TTL_MS,
  type CaptureRetryClass,
  captureRetryDelayMs,
  isCaptureClaimToken,
  isCaptureOrgId,
  isCaptureSessionId,
  isCaptureUploadId,
  newCaptureClaimToken,
  newCaptureSessionId,
} from './captures/capturePolicy';
import { enqueueSessionAutomation } from './automations/sessionAutomation';
import { matchingSiteOrigins, normalizeSiteOriginPattern } from './captures/embedPolicy';
import { resolveRegisteredSite } from './captures/registeredSite';
import { normalizeSessionMetadata } from './captures/sessionMetadata';
import { requireTenantForExpectedOrg } from './lib/tenant';

const metadataValidator = v.record(v.string(), v.string());
const processingOutcome = v.union(v.literal('processed'), v.literal('failed'));

const queuedSourceValidator = v.object({
  sessionId: v.string(),
  createdAt: v.number(),
  sizeBytes: v.number(),
  status: v.literal('queued'),
  /** Bounded host labels; legacy rows without the field return `{}`. */
  metadata: metadataValidator,
});

const reservationResultValidator = v.union(
  v.object({
    kind: v.literal('reserved'),
    reservationId: v.id('captureUploads'),
    sessionId: v.string(),
  }),
  v.object({
    kind: v.literal('duplicate'),
    sessionId: v.string(),
  }),
  // A live reservation for the same retry key exists but has not stored its
  // file yet. The caller gets no storage and may retry later.
  v.object({ kind: v.literal('pending') }),
  v.object({ kind: v.literal('limit') }),
  v.object({ kind: v.literal('rejected') }),
);

const finalizeResultValidator = v.union(
  v.object({
    kind: v.literal('created'),
    sessionId: v.string(),
  }),
  v.object({
    kind: v.literal('duplicate'),
    sessionId: v.string(),
  }),
  // The reservation was already expired when its file arrived. The file is
  // deleted, or recorded on the expired row for indexed cleanup to reap.
  v.object({ kind: v.literal('retry') }),
);

type CaptureUploadDoc = Doc<'captureUploads'>;

type SiteScope = {
  embedId: Doc<'embeds'>['_id'];
  origin: string;
  orgId: string;
};

/**
 * Revalidate the site association inside the reservation/finalize transaction.
 * The HTTP action resolved and verified the capability before reading the body;
 * this check makes a site removed mid-request fail closed instead of accepting
 * bytes against a stale association.
 */
async function siteStillOwnsUpload(ctx: MutationCtx, scope: SiteScope): Promise<boolean> {
  const pattern = normalizeSiteOriginPattern(scope.origin);
  if (!isCaptureOrgId(scope.orgId) || !pattern.ok || pattern.value !== scope.origin) {
    return false;
  }

  const embed = await ctx.db.get('embeds', scope.embedId);
  if (embed === null || embed.origin !== scope.origin) {
    return false;
  }

  const workspace = await ctx.db.get('workspaces', embed.workspaceId);
  if (workspace === null || workspace.orgId !== scope.orgId) {
    return false;
  }

  return await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
    organizationId: workspace.orgId,
  });
}

async function deleteUploadRow(ctx: MutationCtx, row: CaptureUploadDoc): Promise<boolean> {
  if (row.storageId !== undefined) {
    try {
      await ctx.storage.delete(row.storageId);
    } catch {
      // Keep the row so an indexed cleanup can retry the file instead of
      // orphaning it in storage.
      return false;
    }
  }
  await ctx.db.delete('captureUploads', row._id);
  return true;
}

/**
 * Count rows that still occupy one of the 20 live slots.
 *
 * Both a reservation and its queued source consume a slot. Each range starts
 * at `expiresAt > now`, so an expired backlog — even one whose deletions are
 * failing — is excluded before the `take` bound and cannot hide a live row.
 */
async function liveSlotsFor(ctx: MutationCtx, orgId: string, now: number): Promise<number> {
  const reserved = await ctx.db
    .query('captureUploads')
    .withIndex('by_org_status_expires', (q) =>
      q.eq('orgId', orgId).eq('status', 'reserved').gt('expiresAt', now),
    )
    .take(CAPTURE_QUEUE_LIMIT);
  const queued = await ctx.db
    .query('captureUploads')
    .withIndex('by_org_status_expires', (q) =>
      q.eq('orgId', orgId).eq('status', 'queued').gt('expiresAt', now),
    )
    .take(CAPTURE_QUEUE_LIMIT);
  return reserved.length + queued.length;
}

/**
 * List the caller's queued raw sources for the portal worker.
 *
 * The live Better Auth session and current membership are validated through the
 * shared helper, and the tenant comes only from that validated session. There is
 * no deployment-wide organization pin on this read: a site-scoped upload belongs
 * to the workspace that registered the site, and current members of that
 * workspace see their own queue. A different organization sees nothing.
 *
 * The live-range index excludes expired rows before the bound, so an expired
 * backlog cannot hide a live source. Because the cap guarantees at most
 * `CAPTURE_QUEUE_LIMIT` live queued rows, reading that many is the complete
 * live set; the in-memory sort restores newest-first order without a second
 * index read.
 *
 * The DTO intentionally contains no storage ID, storage URL, organization ID,
 * upload key, capability, or archive content. It does include the bounded host
 * labels for the caller's own tenant; they are handled as untrusted text.
 */
export const listQueued = query({
  args: {
    expectedOrgId: v.string(),
  },
  returns: v.array(queuedSourceValidator),
  handler: async (ctx, args) => {
    const tenant = await requireTenantForExpectedOrg(ctx, args.expectedOrgId);

    const now = Date.now();
    const rows = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_status_expires', (q) =>
        q.eq('orgId', tenant.orgId).eq('status', 'queued').gt('expiresAt', now),
      )
      .take(CAPTURE_QUEUE_LIMIT);

    return rows
      .filter((row) => row.storageId !== undefined)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((row) => ({
        sessionId: row.sessionId,
        createdAt: row.createdAt,
        sizeBytes: row.sizeBytes,
        status: 'queued' as const,
        metadata: row.metadata ?? {},
      }));
  },
});

const captureSiteValidator = v.object({
  embedId: v.id('embeds'),
  publicKey: v.string(),
  origin: v.string(),
  orgId: v.string(),
});

/**
 * Resolve the site that a browser upload claims to belong to.
 *
 * This is a server-side lookup by the opaque public key and a matching concrete
 * Origin. It returns the trusted workspace organization only after the embed
 * row, its workspace, and the Better Auth organization still exist. It never
 * accepts a workspace, organization, or origin from a token or client value,
 * and a removed site is not returned, so its old capability stops immediately.
 */
export const resolveUploadSite = internalQuery({
  args: {
    publicKey: v.string(),
    origin: v.string(),
  },
  returns: v.union(v.null(), captureSiteValidator),
  handler: async (ctx, args) => {
    const site = await resolveRegisteredSite(ctx, args.publicKey, args.origin);
    if (site === null) {
      return null;
    }

    const { embed, orgId } = site;
    return {
      embedId: embed._id,
      publicKey: embed.publicKey,
      origin: embed.origin,
      orgId,
    };
  },
});

/**
 * Bounded preflight lookup. A CORS preflight cannot carry the Authorization
 * header, so it can only assert that the concrete Origin matches some
 * registered site. This grants nothing beyond the CORS echo for that origin;
 * the POST independently resolves and verifies the site capability before it
 * reads a byte.
 */
export const originHasRegisteredSite = internalQuery({
  args: {
    origin: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    for (const origin of matchingSiteOrigins(args.origin)) {
      const embed = await ctx.db
        .query('embeds')
        .withIndex('by_origin', (q) => q.eq('origin', origin))
        .first();
      if (embed && (await ctx.db.get('workspaces', embed.workspaceId))) {
        return true;
      }
    }
    return false;
  },
});

/**
 * Reserve one live slot before the HTTP action stores any Blob.
 *
 * Validation, the idempotency lookup, the live cap, and the reservation insert
 * all happen in one serializable mutation. Duplicate, rejected, and over-cap
 * retries therefore never reach storage, and two concurrent reservations
 * cannot both pass the cap from the same live count. The reservation has a
 * short TTL so a crashed request releases its slot quickly.
 *
 * An in-flight duplicate (a live `reserved` row for the same retry key) is
 * reported as `pending` so the caller can retry later instead of receiving a
 * misleading success or storing a second file.
 */
export const reserveUpload = internalMutation({
  args: {
    orgId: v.string(),
    embedId: v.id('embeds'),
    origin: v.string(),
    uploadId: v.string(),
    sizeBytes: v.number(),
    metadata: v.optional(metadataValidator),
  },
  returns: reservationResultValidator,
  handler: async (ctx, args) => {
    if (
      !isCaptureOrgId(args.orgId) ||
      !isCaptureUploadId(args.uploadId) ||
      !Number.isSafeInteger(args.sizeBytes) ||
      args.sizeBytes <= 0 ||
      args.sizeBytes > CAPTURE_MAX_UPLOAD_BYTES
    ) {
      return { kind: 'rejected' as const };
    }

    let metadata: Record<string, string> | undefined;
    if (args.metadata !== undefined) {
      const normalized = normalizeSessionMetadata(args.metadata);
      if (!normalized.ok) return { kind: 'rejected' as const };
      if (Object.keys(normalized.value).length > 0) metadata = normalized.value;
    }

    if (
      !(await siteStillOwnsUpload(ctx, {
        embedId: args.embedId,
        origin: args.origin,
        orgId: args.orgId,
      }))
    ) {
      return { kind: 'rejected' as const };
    }

    const now = Date.now();

    const existing = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_upload', (q) => q.eq('orgId', args.orgId).eq('uploadId', args.uploadId))
      .unique();

    if (existing !== null) {
      if (existing.expiresAt > now) {
        // A live retry key belongs to one registered site. A different site can
        // never observe or reuse the session created for another site; legacy
        // rows without an embed id keep their historical idempotency behavior.
        if (existing.embedId !== undefined && existing.embedId !== args.embedId) {
          return { kind: 'rejected' as const };
        }
        if (
          existing.status === 'processed' ||
          existing.status === 'failed' ||
          (existing.status === 'queued' && existing.storageId !== undefined)
        ) {
          return { kind: 'duplicate' as const, sessionId: existing.sessionId };
        }
        return { kind: 'pending' as const };
      }
      // The retry key is free again only after the expired row and its file
      // are gone; otherwise replacing it would lose the old storage handle.
      if (!(await deleteUploadRow(ctx, existing))) {
        return { kind: 'rejected' as const };
      }
    }

    if ((await liveSlotsFor(ctx, args.orgId, now)) >= CAPTURE_QUEUE_LIMIT) {
      return { kind: 'limit' as const };
    }

    const sessionId = newCaptureSessionId();
    const reservationId = await ctx.db.insert('captureUploads', {
      orgId: args.orgId,
      uploadId: args.uploadId,
      sessionId,
      embedId: args.embedId,
      status: 'reserved',
      sizeBytes: args.sizeBytes,
      ...(metadata !== undefined ? { metadata } : {}),
      createdAt: now,
      expiresAt: now + CAPTURE_RESERVATION_TTL_MS,
    });

    return { kind: 'reserved' as const, reservationId, sessionId };
  },
});

/**
 * Attach the stored file and turn a reservation into a queued source.
 *
 * This is the first mutation after `ctx.storage.store`, so it is the point
 * where the storage handle becomes durable. A live reservation is patched
 * atomically with its storage ID and the 7-day expiry. If the reservation
 * vanished, the file is deleted in this transaction. If it expired during the
 * upload, the file is deleted, or its handle is written to the expired row so
 * the indexed cleanup can reap it; either way the caller is told to retry.
 *
 * The action must call this immediately after storing and, if this call
 * throws, call `abandonUpload` with the same storage ID.
 */
export const finalizeUpload = internalMutation({
  args: {
    orgId: v.string(),
    embedId: v.id('embeds'),
    origin: v.string(),
    reservationId: v.id('captureUploads'),
    storageId: v.id('_storage'),
    /**
     * Versioned pre-recording disclosure opt-in from the upload request. Version
     * 1 is the legacy automatic Jira-graph marker; version 2 is the
     * model-driven session-automation marker; version 3 adds the reviewed
     * issue-create disclosure; version 4 adds judge access to recorded
     * interactions and selected screenshots. Only the first reserved→queued
     * transition records it; an idempotent repeat never changes an already
     * finalized row or upgrades its marker.
     */
    workflowDisclosure: v.optional(v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4))),
  },
  returns: finalizeResultValidator,
  handler: async (ctx, args) => {
    if (
      !isCaptureOrgId(args.orgId) ||
      !(await siteStillOwnsUpload(ctx, {
        embedId: args.embedId,
        origin: args.origin,
        orgId: args.orgId,
      }))
    ) {
      await ctx.storage.delete(args.storageId);
      return { kind: 'retry' as const };
    }

    const row = await ctx.db.get(args.reservationId);
    if (row === null || row.orgId !== args.orgId) {
      await ctx.storage.delete(args.storageId);
      return { kind: 'retry' as const };
    }
    if (row.embedId !== undefined && row.embedId !== args.embedId) {
      await ctx.storage.delete(args.storageId);
      return { kind: 'retry' as const };
    }

    const now = Date.now();

    if (row.status !== 'reserved') {
      if (row.storageId === args.storageId) {
        return row.expiresAt > now
          ? { kind: 'created' as const, sessionId: row.sessionId }
          : { kind: 'retry' as const };
      }
      await ctx.storage.delete(args.storageId);
      return row.expiresAt > now
        ? { kind: 'duplicate' as const, sessionId: row.sessionId }
        : { kind: 'retry' as const };
    }

    if (row.expiresAt <= now) {
      // Persist the handle on the already-expired row first, so a failed
      // delete leaves durable reaping metadata instead of an orphan.
      await ctx.db.patch(row._id, { storageId: args.storageId });
      try {
        await ctx.storage.delete(args.storageId);
        await ctx.db.delete('captureUploads', row._id);
      } catch {
        // The expired row now records the file; `cleanupExpired` retries it.
      }
      return { kind: 'retry' as const };
    }

    await ctx.db.patch(row._id, {
      status: 'queued',
      // New reservations already carry the site; attach it while finalizing a
      // legacy reserved row so it becomes authoritative from here on.
      embedId: args.embedId,
      storageId: args.storageId,
      expiresAt: now + CAPTURE_SOURCE_TTL_MS,
      ...(args.workflowDisclosure !== undefined
        ? { workflowDisclosure: args.workflowDisclosure }
        : {}),
    });
    return { kind: 'created' as const, sessionId: row.sessionId };
  },
});

/**
 * Drop a reservation whose Blob was never stored. This is the handled failure
 * for `ctx.storage.store`; it has no file to clean up and is a no-op if the
 * reservation already moved on.
 */
export const releaseReservation = internalMutation({
  args: {
    orgId: v.string(),
    reservationId: v.id('captureUploads'),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.reservationId);
    if (row === null || row.orgId !== args.orgId || row.status !== 'reserved') {
      return false;
    }
    if (row.storageId !== undefined) {
      // A finalize may have raced ahead of this compensation; leave the
      // queued row and its file alone.
      return false;
    }
    await ctx.db.delete('captureUploads', row._id);
    return true;
  },
});

/**
 * Compensate for a handled finalize failure without losing the file handle.
 *
 * The storage ID is attached to the reservation row first. If the row still
 * exists and the Blob delete then fails, indexed cleanup can find and retry it
 * after the reservation expires. A missing reservation cannot carry metadata,
 * so a failed delete there remains the inherent store-then-crash gap; no
 * global sweep is attempted.
 */
export const abandonUpload = internalMutation({
  args: {
    orgId: v.string(),
    reservationId: v.id('captureUploads'),
    storageId: v.id('_storage'),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.reservationId);
    let canDeleteRow = false;

    if (row !== null && row.orgId === args.orgId) {
      if (row.storageId === args.storageId) {
        // `finalizeUpload` committed but its response was lost; keep the live
        // source rather than deleting the file the processor may read.
        return true;
      }
      if (row.status === 'reserved' && row.storageId === undefined) {
        await ctx.db.patch(row._id, { storageId: args.storageId });
        canDeleteRow = true;
      }
    }

    try {
      await ctx.storage.delete(args.storageId);
    } catch {
      // The handle is attached when a reservation row exists, so cleanup can
      // retry. If the row is gone, the orphan is inherent to store-then-crash.
      return false;
    }

    if (row !== null && canDeleteRow) {
      await ctx.db.delete('captureUploads', row._id);
    }
    return true;
  },
});

const sourceResultValidator = v.union(
  v.object({
    kind: v.literal('source'),
    storageId: v.id('_storage'),
    sizeBytes: v.number(),
  }),
  v.object({ kind: v.literal('gone') }),
  v.object({ kind: v.literal('stale') }),
);

function isSafeTimestamp(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

/**
 * A queued row is discoverable only when its IDs and timestamps are well
 * formed, it has a file, it has not expired, its persisted retry deadline has
 * passed, and no live claim holds it. Malformed rows are skipped rather than
 * stalling claim or the legacy work list for other rows. An expired lease is
 * intentionally eligible so a crashed processor cannot strand a job.
 */
function processorRowEligible(row: CaptureUploadDoc, now: number): boolean {
  return (
    row.status === 'queued' &&
    isCaptureSessionId(row.sessionId) &&
    isSafeTimestamp(row.expiresAt) &&
    row.expiresAt > now &&
    row.storageId !== undefined &&
    (row.processorNextAttemptAt === undefined ||
      (isSafeTimestamp(row.processorNextAttemptAt) && row.processorNextAttemptAt <= now)) &&
    (row.processorLeaseExpiresAt === undefined ||
      (isSafeTimestamp(row.processorLeaseExpiresAt) && row.processorLeaseExpiresAt <= now))
  );
}

function orderTime(value: number | undefined): number {
  return isSafeTimestamp(value) ? value : 0;
}

function processorAttemptOrder(left: CaptureUploadDoc, right: CaptureUploadDoc): number {
  return (
    orderTime(left.processorNextAttemptAt) - orderTime(right.processorNextAttemptAt) ||
    orderTime(left.createdAt) - orderTime(right.createdAt) ||
    orderTime(left.expiresAt) - orderTime(right.expiresAt)
  );
}

/**
 * A legacy row that was never claimed may still use the tokenless protocol.
 * Once a row has been claimed, every source read and outcome must present the
 * current token while its lease is live. This rejects both a tokenless caller
 * and an expired/ancient token during backoff, after a lease expires, or after
 * a claim was released.
 */
function claimIsCurrent(
  row: CaptureUploadDoc,
  leaseToken: string | undefined,
  now: number,
): boolean {
  const everClaimed = row.processorClaimToken !== undefined || (row.processorAttempts ?? 0) > 0;
  if (leaseToken === undefined) return !everClaimed;
  if (row.processorClaimToken !== leaseToken) return false;
  return isSafeTimestamp(row.processorLeaseExpiresAt) && row.processorLeaseExpiresAt > now;
}

/** Discover eligible jobs without claiming them. Retained for older processors. */
export const workForProcessor = internalQuery({
  args: { orgId: v.string() },
  returns: v.array(v.object({ sessionId: v.string(), expiresAt: v.number() })),
  handler: async (ctx, { orgId }) => {
    if (
      !isCaptureOrgId(orgId) ||
      !(await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
        organizationId: orgId,
      }))
    ) {
      return [];
    }
    const now = Date.now();
    const rows = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_status_expires', (q) =>
        q.eq('orgId', orgId).eq('status', 'queued').gt('expiresAt', now),
      )
      .take(CAPTURE_CLAIM_SCAN_LIMIT);
    return rows
      .filter((row) => processorRowEligible(row, now))
      .sort(processorAttemptOrder)
      .map(({ sessionId, expiresAt }) => ({ sessionId, expiresAt }));
  },
});

/**
 * Atomically claim one eligible job for this processor instance.
 *
 * The query and patch run in one serializable mutation, so concurrent claims
 * cannot both hold the same row. The returned lease token is the only proof an
 * outcome or source read may present; a later claim replaces it, making the
 * abandoned worker's result stale. A lease that expired without a new claim is
 * recovered by this same mutation. Claiming increments only the diagnostic
 * attempt count; the explicit-failure retry budget is untouched.
 */
export const claimProcessorJob = internalMutation({
  args: { orgId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      sessionId: v.string(),
      expiresAt: v.number(),
      leaseToken: v.string(),
      attempt: v.number(),
    }),
  ),
  handler: async (ctx, { orgId }) => {
    if (
      !isCaptureOrgId(orgId) ||
      !(await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
        organizationId: orgId,
      }))
    ) {
      return null;
    }

    const now = Date.now();
    const rows = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_status_expires', (q) =>
        q.eq('orgId', orgId).eq('status', 'queued').gt('expiresAt', now),
      )
      .take(CAPTURE_CLAIM_SCAN_LIMIT);
    const row = rows
      .filter((candidate) => processorRowEligible(candidate, now))
      .sort(processorAttemptOrder)[0];
    if (row === undefined) return null;

    const attempt = (row.processorAttempts ?? 0) + 1;
    const leaseToken = newCaptureClaimToken();
    await ctx.db.patch(row._id, {
      processorClaimToken: leaseToken,
      processorClaimedAt: now,
      processorLeaseExpiresAt: now + CAPTURE_CLAIM_LEASE_MS,
      processorAttempts: attempt,
      processorNextAttemptAt: now,
      processorLastFailureClass: undefined,
    });
    return {
      sessionId: row.sessionId,
      expiresAt: row.expiresAt,
      leaseToken,
      attempt,
    };
  },
});

/**
 * Resolve one source for the server-only processor route.
 *
 * The organization pin comes from deployment configuration, never the request.
 * Expiration is checked here; an expired row and its file are deleted before
 * the route can read bytes. A reservation has no file yet and resolves to
 * `gone`. When a row has ever been claimed, only the current unexpired lease
 * token may read it; anything else is reported as `stale` so an abandoned
 * worker stops instead of racing a new claim. This mutation never returns a
 * public URL.
 */
export const sourceForProcessor = internalMutation({
  args: {
    orgId: v.string(),
    sessionId: v.string(),
    leaseToken: v.optional(v.string()),
  },
  returns: sourceResultValidator,
  handler: async (ctx, args) => {
    if (
      !isCaptureOrgId(args.orgId) ||
      !isCaptureSessionId(args.sessionId) ||
      (args.leaseToken !== undefined && !isCaptureClaimToken(args.leaseToken))
    ) {
      return { kind: 'gone' as const };
    }

    const row = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_session', (q) => q.eq('orgId', args.orgId).eq('sessionId', args.sessionId))
      .unique();

    if (
      row === null ||
      row.status !== 'queued' ||
      row.storageId === undefined ||
      !isCaptureSessionId(row.sessionId)
    ) {
      return { kind: 'gone' as const };
    }
    const now = Date.now();
    if (!isSafeTimestamp(row.expiresAt) || row.expiresAt <= now) {
      await deleteUploadRow(ctx, row);
      return { kind: 'gone' as const };
    }
    if (!claimIsCurrent(row, args.leaseToken, now)) {
      return { kind: 'stale' as const };
    }
    if (
      !(await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
        organizationId: args.orgId,
      }))
    ) {
      return { kind: 'gone' as const };
    }
    return { kind: 'source' as const, storageId: row.storageId, sizeBytes: row.sizeBytes };
  },
});

const outcomeResultValidator = v.union(
  v.object({ kind: v.literal('recorded') }),
  v.object({ kind: v.literal('duplicate') }),
  v.object({ kind: v.literal('failed') }),
  v.object({ kind: v.literal('stale') }),
  v.object({ kind: v.literal('gone') }),
);

const retryClassValidator = v.union(
  v.literal('source'),
  v.literal('asr'),
  v.literal('artifact'),
  v.literal('internal'),
);

/**
 * Record a terminal result or persist a transient retry.
 *
 * Terminal outcomes delete the raw source only after the processor has already
 * durably published (or definitively rejected) the input, and an idempotent
 * repeat of the same terminal status is accepted without repeating the
 * transition. A transient `retry` keeps the source, releases the live lease but
 * retains the last token as a stale marker, and stores an exponentially growing
 * `processorNextAttemptAt` so backoff survives a restart. Only explicit retry
 * reports increment the finite retry budget; lost acknowledgements and expired
 * leases do not. After the budget is exhausted the row becomes terminal
 * `failed`. Any outcome without the current unexpired token is `stale`; it must
 * never overwrite a newer worker's state.
 */
export const recordProcessingOutcome = internalMutation({
  args: {
    orgId: v.string(),
    sessionId: v.string(),
    status: v.union(processingOutcome, v.literal('retry')),
    leaseToken: v.optional(v.string()),
    failureClass: v.optional(retryClassValidator),
  },
  returns: outcomeResultValidator,
  handler: async (ctx, args) => {
    if (
      !isCaptureOrgId(args.orgId) ||
      !isCaptureSessionId(args.sessionId) ||
      (args.leaseToken !== undefined && !isCaptureClaimToken(args.leaseToken))
    ) {
      return { kind: 'gone' as const };
    }

    const row = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_session', (q) => q.eq('orgId', args.orgId).eq('sessionId', args.sessionId))
      .unique();
    if (row === null) return { kind: 'gone' as const };
    const now = Date.now();
    if (!isSafeTimestamp(row.expiresAt) || row.expiresAt <= now) return { kind: 'gone' as const };
    if (row.status === args.status) return { kind: 'duplicate' as const };
    if (
      row.status !== 'queued' ||
      row.storageId === undefined ||
      !isCaptureSessionId(row.sessionId)
    ) {
      return { kind: 'gone' as const };
    }
    if (!claimIsCurrent(row, args.leaseToken, now)) {
      return { kind: 'stale' as const };
    }

    if (args.status === 'retry') {
      const failureClass: CaptureRetryClass = args.failureClass ?? 'internal';
      const retryCount = (row.processorRetryCount ?? 0) + 1;
      if (retryCount >= CAPTURE_MAX_TRANSIENT_RETRIES) {
        await ctx.storage.delete(row.storageId);
        await ctx.db.patch(row._id, {
          status: 'failed',
          storageId: undefined,
          processorClaimToken: undefined,
          processorClaimedAt: undefined,
          processorLeaseExpiresAt: undefined,
          processorNextAttemptAt: undefined,
          processorRetryCount: retryCount,
          processorLastFailureClass: failureClass,
        });
        return { kind: 'failed' as const };
      }
      // Keep the last token as a stale marker, but release the lease. A retry
      // during backoff must not be accepted from a tokenless or expired caller.
      await ctx.db.patch(row._id, {
        processorClaimedAt: undefined,
        processorLeaseExpiresAt: undefined,
        processorNextAttemptAt: now + captureRetryDelayMs(retryCount),
        processorRetryCount: retryCount,
        processorLastFailureClass: failureClass,
      });
      return { kind: 'recorded' as const };
    }

    await ctx.storage.delete(row.storageId);
    await ctx.db.patch(row._id, {
      status: args.status,
      storageId: undefined,
      processorClaimToken: undefined,
      processorClaimedAt: undefined,
      processorLeaseExpiresAt: undefined,
      processorNextAttemptAt: undefined,
      processorLastFailureClass: undefined,
    });
    // Only the first terminal processed transition starts private automation,
    // and only for the current disclosure marker. A failure outcome and an
    // idempotent repeat returned above. `row` is the document read before this
    // patch, so the enqueue sees the finalized upload's organization, marker,
    // session, and expiry.
    if (args.status === 'processed') await enqueueSessionAutomation(ctx, row);
    return { kind: 'recorded' as const };
  },
});

const resultValidator = v.object({
  sessionId: v.string(),
  createdAt: v.number(),
  expiresAt: v.number(),
  metadata: metadataValidator,
  status: processingOutcome,
});
const HISTORY_LIMIT = 50;

/** Metadata only; compiled content is never read from or stored in Convex. */
export const listProcessingResults = query({
  args: { expectedOrgId: v.string() },
  returns: v.array(resultValidator),
  handler: async (ctx, { expectedOrgId }) => {
    const { orgId } = await requireTenantForExpectedOrg(ctx, expectedOrgId);
    const now = Date.now();
    const groups = await Promise.all(
      (['processed', 'failed'] as const).map(async (status) => {
        const rows = await ctx.db
          .query('captureUploads')
          .withIndex('by_org_status_expires', (q) =>
            q.eq('orgId', orgId).eq('status', status).gt('expiresAt', now),
          )
          .order('desc')
          .take(HISTORY_LIMIT);
        return rows.map(({ sessionId, createdAt, expiresAt, metadata }) => ({
          sessionId,
          createdAt,
          expiresAt,
          status,
          metadata: metadata ?? {},
        }));
      }),
    );
    return groups
      .flat()
      .sort((left, right) => right.expiresAt - left.expiresAt)
      .slice(0, HISTORY_LIMIT);
  },
});

/** Called on every artifact read, including individual image requests. */
export const canReadProcessed = query({
  args: { expectedOrgId: v.string(), sessionId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { expectedOrgId, sessionId }) => {
    const { orgId } = await requireTenantForExpectedOrg(ctx, expectedOrgId);
    if (!isCaptureSessionId(sessionId)) return false;
    const row = await ctx.db
      .query('captureUploads')
      .withIndex('by_org_session', (q) => q.eq('orgId', orgId).eq('sessionId', sessionId))
      .unique();
    return row !== null && row.status === 'processed' && row.expiresAt > Date.now();
  },
});

/**
 * Indexed expiry cleanup. The cron job calls this repeatedly; each invocation
 * removes a bounded batch so the transaction stays small. It reaps expired
 * reservations (usually fileless) and expired queued rows, including any row
 * whose file deletion was deferred by a handled failure.
 */
export const cleanupExpired = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const expired = await ctx.db
      .query('captureUploads')
      .withIndex('by_expires_at', (q) => q.lt('expiresAt', Date.now()))
      .take(CAPTURE_CLEANUP_BATCH);

    let removed = 0;
    for (const row of expired) {
      if (await deleteUploadRow(ctx, row)) {
        removed += 1;
      }
    }
    return removed;
  },
});
