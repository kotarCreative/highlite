import { v } from 'convex/values';

const workflowArgumentSource = v.union(
  v.object({ kind: v.literal('input') }),
  v.object({
    kind: v.literal('literal'),
    value: v.union(v.string(), v.number(), v.boolean()),
  }),
  v.object({ kind: v.literal('judge_reason'), stepId: v.string() }),
  v.object({ kind: v.literal('result_text'), stepId: v.string() }),
);

const workflowArgumentBinding = v.object({
  name: v.string(),
  source: workflowArgumentSource,
});

export const workflowMcpStepValidator = v.object({
  id: v.string(),
  type: v.literal('mcp'),
  connectionId: v.string(),
  toolName: v.string(),
  mode: v.union(v.literal('read'), v.literal('write')),
  arguments: v.array(workflowArgumentBinding),
  next: v.string(),
});

export const workflowJudgeStepValidator = v.object({
  id: v.string(),
  type: v.literal('judge'),
  connectionId: v.string(),
  instruction: v.string(),
  contextStepId: v.union(v.string(), v.null()),
  next: v.string(),
});

export const workflowConditionStepValidator = v.object({
  id: v.string(),
  type: v.literal('condition'),
  sourceStepId: v.string(),
  path: v.literal('decision'),
  equals: v.boolean(),
  trueNext: v.string(),
  falseNext: v.string(),
});

export const workflowStopStepValidator = v.object({
  id: v.string(),
  type: v.literal('stop'),
  outcome: v.union(v.literal('completed'), v.literal('skipped')),
  reason: v.string(),
});

export const workflowStepValidator = v.union(
  workflowMcpStepValidator,
  workflowJudgeStepValidator,
  workflowConditionStepValidator,
  workflowStopStepValidator,
);

export const workflowPlanValidator = v.object({
  version: v.literal(1),
  start: v.string(),
  steps: v.array(workflowStepValidator),
});

export const workflowPlanFlowStepValidator = v.object({
  id: v.string(),
  type: v.union(v.literal('mcp'), v.literal('judge'), v.literal('condition'), v.literal('stop')),
  title: v.string(),
  detail: v.string(),
});

export const workflowPlanPreviewValidator = v.object({
  revision: v.number(),
  steps: v.array(workflowPlanFlowStepValidator),
  /** Exact admin approval bound to the saved revision and connection pins. */
  approvalToken: v.string(),
});

export const workflowPlanToolValidator = v.object({
  name: v.string(),
  mode: v.union(v.literal('read'), v.literal('write')),
});

export const workflowPlanConnectionToolsValidator = v.object({
  connectionId: v.id('integrations'),
  connectionName: v.string(),
  tools: v.array(workflowPlanToolValidator),
});

export const automationConnectionPin = v.object({
  id: v.id('integrations'),
  updatedAt: v.number(),
  credentialIv: v.string(),
  // Exact reviewed MCP endpoint and reviewed tools/modes (never credentials).
  scope: v.string(),
});

export const workflowPlanConnectionPin = v.object({
  connectionId: v.id('integrations'),
  pin: automationConnectionPin,
});

export const automationDraftFields = {
  revision: v.number(),
  prompt: v.string(),
  modelId: v.union(v.id('integrations'), v.null()),
  toolIds: v.array(v.id('integrations')),
  /** Canonical, versioned plan for the current generic workflow draft. */
  plan: v.optional(workflowPlanValidator),
  /** Explicit legacy reviewed issue-create mode. Not authored by the new UI. */
  reviewedIssue: v.optional(v.boolean()),
};
export const automationDraft = v.object(automationDraftFields);

/** Stored lifecycle state. Enabled is also derived from a live activation row. */
export const automationState = v.union(
  v.literal('draft'),
  v.literal('enabled'),
  v.literal('paused'),
);

export const automationRunResult = v.union(
  v.literal('completed'),
  v.literal('failed'),
  v.literal('uncertain'),
  v.literal('stopped'),
  v.literal('skipped'),
);
export const automationRunStatus = v.union(
  v.literal('queued'),
  v.literal('running'),
  automationRunResult,
);

export const sessionAutomationSummary = v.object({
  id: v.id('sessionAutomations'),
  name: v.string(),
  status: automationState,
  activeRevision: v.union(v.number(), v.null()),
  ready: v.boolean(),
  /** A queued or running run for this automation, distinct from its lifecycle state. */
  runInProgress: v.boolean(),
  lastRunAt: v.union(v.number(), v.null()),
  updatedAt: v.union(v.number(), v.null()),
});

export const sessionAutomationList = v.object({
  configured: v.boolean(),
  automations: v.array(sessionAutomationSummary),
});

export const sessionAutomationCanvas = v.object({
  source: v.union(v.literal('active'), v.literal('draft')),
  plan: workflowPlanValidator,
  steps: v.array(workflowPlanFlowStepValidator),
});

export const sessionAutomationDetail = v.object({
  id: v.id('sessionAutomations'),
  name: v.string(),
  status: automationState,
  activeRevision: v.union(v.number(), v.null()),
  ready: v.boolean(),
  rateLimited: v.boolean(),
  runInProgress: v.boolean(),
  updatedAt: v.union(v.number(), v.null()),
  draft: automationDraft,
  /** Present only for a valid saved generic plan draft and exact connection pins. */
  planPreview: v.optional(workflowPlanPreviewValidator),
  /** Catalog connections and tools the builder may select. */
  planConnections: v.array(workflowPlanConnectionToolsValidator),
  /** The enabled plan when available, otherwise the latest saved draft plan. */
  canvas: v.optional(sessionAutomationCanvas),
  runs: v.array(
    v.object({
      id: v.id('sessionAutomationRuns'),
      sessionId: v.string(),
      status: automationRunStatus,
      toolCalls: v.number(),
      createdAt: v.number(),
    }),
  ),
});

export const sessionAutomationSaved = v.object({
  id: v.id('sessionAutomations'),
  name: v.string(),
  status: automationState,
  revision: v.number(),
  plan: v.optional(workflowPlanValidator),
  /** Fresh server approval bound to this automation, revision, and plan. */
  planPreview: v.optional(workflowPlanPreviewValidator),
});

export const automationConnection = v.object({
  id: v.id('integrations'),
  providerId: v.string(),
  config: v.record(v.string(), v.string()),
  secret: v.object({ keyVersion: v.string(), iv: v.string(), ciphertext: v.string() }),
});

/** Exact reviewed issue-create pin copied onto an activation. */
export const reviewedIssueActivation = v.object({
  destination: v.string(),
  toolName: v.string(),
  version: v.number(),
});

export const reviewedIssuePreview = v.object({
  connectionId: v.id('integrations'),
  destination: v.string(),
  toolName: v.string(),
  version: v.number(),
  connectionName: v.string(),
  /** Exact admin approval bound to the current draft/revision/connection pin. */
  approvalToken: v.string(),
});

export const automationToolAccess = v.union(
  v.literal('read'),
  v.literal('write'),
  v.literal('destructive'),
);
/** `automatic` is retained for runs created before permission presets. */
export const automationPendingTool = v.union(
  v.literal('read'),
  v.literal('write'),
  v.literal('automatic'),
);
export const automationOAuthToken = v.object({
  connectionId: v.id('integrations'),
  keyVersion: v.string(),
  iv: v.string(),
  ciphertext: v.string(),
  expiresAt: v.number(),
});

export const automationOverview = v.object({
  configured: v.boolean(),
  draft: automationDraft,
  activeRevision: v.union(v.number(), v.null()),
  ready: v.boolean(),
  rateLimited: v.boolean(),
  /** Present only for a valid generic plan draft and exact connection pins. */
  planPreview: v.optional(workflowPlanPreviewValidator),
  /** Catalog connections and tools the builder may select. */
  planConnections: v.array(workflowPlanConnectionToolsValidator),
  runs: v.array(
    v.object({
      id: v.id('sessionAutomationRuns'),
      sessionId: v.string(),
      status: automationRunStatus,
      toolCalls: v.number(),
      createdAt: v.number(),
    }),
  ),
});
