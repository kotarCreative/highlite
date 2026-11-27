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
  .index('by_public_key_origin', ['publicKey', 'origin']);

const schema = defineSchema({
  workspaces,
  embeds,
});

export default schema;
