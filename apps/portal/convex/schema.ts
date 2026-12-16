import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

import { workflowGraphValidator } from './automations/workflowValidators';
import { workflowRunFields } from './automations/workflowRunValidators';
import {
  automationConnectionPin,
  automationDraftFields,
  automationOAuthToken,
  automationPendingTool,
  automationRunOutcome,
  automationRunStatus,
  automationRunTraceEntry,
  automationState,
  automationToolAccess,
  reviewedIssueActivation,
  workflowPlanConnectionPin,
  workflowPlanValidator,
} from './automations/sessionAutomationValidators';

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
  // Bounded lookup for upload preflight by exact origin or its one possible
  // wildcard rule. CORS echoes the concrete Origin; POST authorization still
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
  /**
   * Server-resolved site that accepted this upload. Absent only on legacy rows
   * written before uploads recorded their registered site.
   */
  embedId: v.optional(v.id('embeds')),
  status: v.union(
    v.literal('reserved'),
    v.literal('queued'),
    v.literal('processed'),
    v.literal('failed'),
  ),
  sizeBytes: v.number(),
  /** Bounded host labels captured once at deliberate Stop & upload. */
  metadata: v.optional(v.record(v.string(), v.string())),
  workflowDisclosure: v.optional(v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4))),
  storageId: v.optional(v.id('_storage')),
  /**
   * Durable processor lifecycle. All fields are optional so rows written by an
   * older deployment remain readable. A live claim holds the row out of work
   * discovery; an expired lease is recoverable by the next atomic claim.
   */
  processorClaimToken: v.optional(v.string()),
  processorClaimedAt: v.optional(v.number()),
  processorLeaseExpiresAt: v.optional(v.number()),
  processorAttempts: v.optional(v.number()),
  /** Count of explicit transient failure reports, separate from claim attempts. */
  processorRetryCount: v.optional(v.number()),
  processorNextAttemptAt: v.optional(v.number()),
  processorLastFailureClass: v.optional(
    v.union(v.literal('source'), v.literal('asr'), v.literal('artifact'), v.literal('internal')),
  ),
  createdAt: v.number(),
  expiresAt: v.number(),
})
  .index('by_org_upload', ['orgId', 'uploadId'])
  .index('by_org_session', ['orgId', 'sessionId'])
  .index('by_org_status_expires', ['orgId', 'status', 'expiresAt'])
  .index('by_expires_at', ['expiresAt']);

/**
 * One external provider connection for a workspace.
 *
 * `config` holds non-secret provider settings only (for example a default
 * model name). The credential itself lives in `integrationSecrets`, encrypted
 * at rest, and is never returned by a query or mutation. `state` is the last
 * known connection state; it is not an authorization decision.
 *
 * A workspace may have at most one connection per provider unless the registry
 * entry allows multiple connections (custom MCP servers). The mutation checks
 * this through the `by_workspace_provider` index.
 */
export const integrations = defineTable({
  workspaceId: v.id('workspaces'),
  providerId: v.string(),
  label: v.string(),
  config: v.record(v.string(), v.string()),
  state: v.union(
    v.literal('unverified'),
    v.literal('connected'),
    v.literal('error'),
    v.literal('disabled'),
  ),
  lastCheckedAt: v.optional(v.number()),
  lastErrorCode: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
  createdBy: v.string(),
})
  .index('by_workspace_created', ['workspaceId', 'createdAt'])
  .index('by_workspace_provider', ['workspaceId', 'providerId']);

/**
 * The encrypted credential for one integration connection.
 *
 * This is the only place third-party credentials are persisted. Ciphertext is
 * AES-256-GCM with a random IV and AAD binding the provider and organization.
 * Only server actions decrypt it; it is never part of a DTO, log, or error.
 */
export const integrationSecrets = defineTable({
  workspaceId: v.id('workspaces'),
  integrationId: v.id('integrations'),
  providerId: v.string(),
  keyVersion: v.string(),
  iv: v.string(),
  ciphertext: v.string(),
  createdAt: v.number(),
  updatedAt: v.number(),
}).index('by_integration', ['integrationId']);

/**
 * The single draft Workflow Builder canvas for a workspace.
 *
 * Draft-only: a graph is a named, non-executing Session → AI → Jira pipeline
 * plus the integration connections its steps select. Incomplete graphs are
 * valid. `revision` is the optimistic-concurrency token: it starts at 0 for an
 * absent draft and increases by one on every successful save. The row never
 * stores provider credentials, capture content, or an execution result.
 */
export const workflowDrafts = defineTable({
  workspaceId: v.id('workspaces'),
  graph: workflowGraphValidator,
  revision: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  updatedBy: v.string(),
}).index('by_workspace', ['workspaceId']);

// Legacy native-Jira schema retained for compatibility with existing rows.
const workflowActivations = defineTable({
  workspaceId: v.id('workspaces'),
  graph: workflowGraphValidator,
  revision: v.number(),
  activatedAt: v.number(),
  aiUpdatedAt: v.number(),
  jiraUpdatedAt: v.number(),
}).index('by_workspace', ['workspaceId']);

const workflowRuns = defineTable({
  workspaceId: v.id('workspaces'),
  activationId: v.id('workflowActivations'),
  captureId: v.id('captureUploads'),
  ...workflowRunFields,
})
  .index('by_capture', ['captureId'])
  .index('by_activation_status_expires', ['activationId', 'status', 'expiresAt'])
  .index('by_workspace_created', ['workspaceId', 'createdAt'])
  .index('by_expires', ['expiresAt']);

const sessionAutomations = defineTable({
  workspaceId: v.id('workspaces'),
  /** A clear admin-supplied name. Absent only on the pre-multi-automation singleton. */
  name: v.optional(v.string()),
  /** Persisted lifecycle label so a paused automation is distinct from a never-enabled draft. */
  status: v.optional(automationState),
  createdAt: v.optional(v.number()),
  updatedAt: v.optional(v.number()),
  ...automationDraftFields,
})
  .index('by_workspace', ['workspaceId'])
  .index('by_workspace_created', ['workspaceId', 'createdAt']);

const sessionAutomationActivations = defineTable({
  workspaceId: v.id('workspaces'),
  /** Absent only on activations created before automations were named records. */
  automationId: v.optional(v.id('sessionAutomations')),
  revision: v.number(),
  prompt: v.string(),
  /** Snapshot of the approved target site; absent for workspace-wide legacy rows. */
  embedId: v.optional(v.id('embeds')),
  /** Present for a generic plan activation; absent on retired legacy rows. */
  plan: v.optional(workflowPlanValidator),
  planConnections: v.optional(v.array(workflowPlanConnectionPin)),
  /** Retired model mode pin; only legacy rows carry it. */
  model: v.optional(automationConnectionPin),
  tools: v.array(automationConnectionPin),
  /** Explicit reviewed issue-create mode. Retired; legacy rows only. */
  reviewedIssue: v.optional(v.boolean()),
  reviewedIssuePlan: v.optional(reviewedIssueActivation),
  enabledAt: v.number(),
})
  .index('by_workspace', ['workspaceId'])
  .index('by_automation', ['automationId']);

const sessionAutomationRuns = defineTable({
  workspaceId: v.id('workspaces'),
  /** The owning named automation. Absent only on runs from the old singleton model. */
  automationId: v.optional(v.id('sessionAutomations')),
  activationId: v.id('sessionAutomationActivations'),
  captureId: v.id('captureUploads'),
  sessionId: v.string(),
  status: automationRunStatus,
  permitHash: v.optional(v.string()),
  allowedTools: v.optional(v.array(v.string())),
  toolModes: v.optional(v.record(v.string(), automationToolAccess)),
  /** Generic plan only: logical tool name -> discovered MCP alias. */
  planToolAliases: v.optional(v.record(v.string(), v.string())),
  /** Generic plan only: logical tool name -> selected workspace connection. */
  planToolConnections: v.optional(v.record(v.string(), v.id('integrations'))),
  writeCounts: v.optional(
    v.array(v.object({ connectionId: v.id('integrations'), count: v.number() })),
  ),
  /** Logical write-step names already claimed; each node is write-once. */
  claimedWriteNodes: v.optional(v.array(v.string())),
  oauthTokens: v.optional(v.array(automationOAuthToken)),
  modelCalls: v.number(),
  toolCalls: v.number(),
  pendingTool: v.optional(automationPendingTool),
  pendingConnectionId: v.optional(v.id('integrations')),
  pendingStepId: v.optional(v.string()),
  /** Bounded result detail for the expandable run list. */
  outcome: v.optional(automationRunOutcome),
  /** Bounded normalized MCP results and judge decisions/reasons; expires with the run. */
  trace: v.optional(v.array(automationRunTraceEntry)),
  automaticAttempted: v.boolean(),
  createdAt: v.number(),
  expiresAt: v.number(),
})
  .index('by_capture', ['captureId'])
  .index('by_capture_automation', ['captureId', 'automationId'])
  .index('by_automation_created', ['automationId', 'createdAt'])
  .index('by_workspace_created', ['workspaceId', 'createdAt'])
  .index('by_expires', ['expiresAt']);

const schema = defineSchema({
  workspaces,
  embeds,
  captureUploads,
  integrations,
  integrationSecrets,
  workflowDrafts,
  workflowActivations,
  workflowRuns,
  sessionAutomations,
  sessionAutomationActivations,
  sessionAutomationRuns,
});

export default schema;
