import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

/**
 * A workspace is the Convex-side tenant for one active Better Auth Organization.
 *
 * Better Auth Organizations remain the source of truth for membership, roles,
 * and invitations. We only key local data by the active organization resolved
 * from the authenticated Better Auth session and its current member row; no
 * membership or role data is mirrored into these domain tables.
 */
export const workspaces = defineTable({
  orgId: v.string(),
  createdAt: v.number(),
  createdBy: v.string(),
}).index('by_org', ['orgId']);

/**
 * A persisted browser embed configuration.
 *
 * `publicKey` is an opaque, publishable identifier. It is safe to ship in a
 * website bundle, unlike the Convex document ID or any auth token.
 */
export const embeds = defineTable({
  workspaceId: v.id('workspaces'),
  name: v.string(),
  origin: v.string(),
  publicKey: v.string(),
  metadata: v.record(v.string(), v.string()),
  createdAt: v.number(),
  createdBy: v.string(),
})
  .index('by_workspace_created', ['workspaceId', 'createdAt'])
  .index('by_public_key_origin', ['publicKey', 'origin'])
  // Bounded exact-origin lookup for the browser upload preflight. The preflight
  // learns only the Origin header, so it checks that some registered site owns
  // that exact origin before echoing it in CORS; POST authorization still
  // resolves and verifies the full site capability independently.
  .index('by_origin', ['origin']);

/**
 * A temporary raw SDK source ZIP accepted by the opt-in first-pilot upload.
 *
 * The row stores private Convex storage metadata only. It never stores a
 * public URL, a compiled artifact, comments, a transcript, or a relay secret.
 * `metadata` is the bounded host-label map supplied with that one upload; old
 * rows have no field and render as an empty map.
 * `uploadId` is the browser's retry key; `sessionId` is the opaque identifier
 * returned to the browser and used by the server-only processor route.
 *
 * Expiry is checked on every read and enforced by an indexed cleanup job.
 * `by_org_status_expires` is the live-range bound: it lets the cap count only
 * rows with `expiresAt > now` instead of scanning an expired backlog.
 *
 * A `reserved` row holds a live slot while its Blob is being stored; it has no
 * storage ID until `finalizeUpload` attaches one and makes it `queued`.
 * A terminal row no longer holds a raw file or occupies a queue slot, but
 * preserves browser upload idempotency and the visible outcome until expiry.
 */
export const captureUploads = defineTable({
  orgId: v.string(),
  uploadId: v.string(),
  sessionId: v.string(),
  status: v.union(
    v.literal('reserved'),
    v.literal('queued'),
    v.literal('processed'),
    v.literal('failed'),
  ),
  sizeBytes: v.number(),
  /** Bounded host labels captured once at deliberate Stop & upload. */
  metadata: v.optional(v.record(v.string(), v.string())),
  storageId: v.optional(v.id('_storage')),
  createdAt: v.number(),
  expiresAt: v.number(),
})
  .index('by_org_upload', ['orgId', 'uploadId'])
  .index('by_org_session', ['orgId', 'sessionId'])
  .index('by_org_status_expires', ['orgId', 'status', 'expiresAt'])
  .index('by_expires_at', ['expiresAt']);

const schema = defineSchema({
  workspaces,
  embeds,
  captureUploads,
});

export default schema;
