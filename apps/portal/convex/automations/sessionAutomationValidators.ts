import { v } from 'convex/values';

const workflowArgumentSource = v.union(
  v.object({ kind: v.literal('input') }),
  v.object({
    kind: v.literal('literal'),
    value: v.union(v.string(), v.number(), v.boolean()),
  }),
  v.object({ kind: v.literal('judge_reason'), stepId: v.string() }),
  v.object({ kind: v.literal('result_text'), stepId: v.string() }),
  v.object({ kind: v.literal('result_field'), stepId: v.string(), field: v.string() }),
  v.object({
    kind: v.literal('session_frame'),
    index: v.number(),
    part: v.union(v.literal('base64'), v.literal('sha256'), v.literal('filename')),
  }),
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

export const workflowAgentToolValidator = v.object({
  connectionId: v.string(),
  toolName: v.string(),
  mode: v.union(v.literal('read'), v.literal('write')),
});

export const workflowAgentStepValidator = v.object({
  id: v.string(),
  type: v.literal('agent'),
  connectionId: v.string(),
  instruction: v.string(),
  contextStepId: v.union(v.string(), v.null()),
  tools: v.array(workflowAgentToolValidator),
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
  workflowAgentStepValidator,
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
  type: v.union(
    v.literal('mcp'),
    v.literal('judge'),
    v.literal('agent'),
    v.literal('condition'),
    v.literal('stop'),
  ),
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
  /** Exact approved runtime model for a model pin; absent on legacy pins. */
  model: v.optional(v.string()),
});

export const workflowPlanConnectionPin = v.object({
  connectionId: v.id('integrations'),
  pin: automationConnectionPin,
});

export const automationDraftFields = {
  revision: v.number(),
  prompt: v.string(),
  modelId: v.union(v.id('integrations'), v.null()),
  /** Specific authoring model selected for `modelId`; absent on legacy rows. */
  model: v.optional(v.string()),
  /** Runtime model provider and specific model; absent on legacy rows. */
  judgeModelId: v.optional(v.union(v.id('integrations'), v.null())),
  judgeModel: v.optional(v.string()),
  toolIds: v.array(v.id('integrations')),
  /** Target site for this draft; absent means all workspace sites. */
  embedId: v.optional(v.id('embeds')),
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
export const automationRunOutcomeCode = v.union(
  v.literal('stop'),
  v.literal('empty_input'),
  v.literal('invalid_judgment'),
  v.literal('unknown_step'),
  v.literal('step_limit'),
  v.literal('tool_failed'),
  v.literal('tool_uncertain'),
  v.literal('judge_failed'),
  v.literal('agent_failed'),
  v.literal('limit_exceeded'),
  v.literal('script_error'),
  v.literal('host_error'),
  v.literal('executor_timeout'),
  v.literal('executor_unavailable'),
  v.literal('compile_failed'),
  v.literal('recording_unavailable'),
  v.literal('connection_unavailable'),
  v.literal('plan_unavailable'),
  v.literal('inactive'),
  v.literal('interrupted'),
  v.literal('invalid_outcome'),
  v.literal('execution_failed'),
);
/** Bounded result metadata; never tool output, judge text, or provider bodies. */
export const automationRunOutcome = v.object({
  code: automationRunOutcomeCode,
  reason: v.optional(v.string()),
  stepId: v.optional(v.string()),
});
export const automationRunTraceStatus = v.union(
  v.literal('ok'),
  v.literal('failed'),
  v.literal('uncertain'),
);
export const automationRunTraceEntry = v.object({
  kind: v.union(v.literal('tool'), v.literal('judge'), v.literal('agent')),
  stepId: v.string(),
  status: automationRunTraceStatus,
  text: v.optional(v.string()),
  truncated: v.optional(v.boolean()),
  decision: v.optional(v.boolean()),
  reason: v.optional(v.string()),
});

const sessionAutomationRun = v.object({
  id: v.id('sessionAutomationRuns'),
  sessionId: v.string(),
  status: automationRunStatus,
  toolCalls: v.number(),
  createdAt: v.number(),
  outcome: v.optional(automationRunOutcome),
  trace: v.optional(v.array(automationRunTraceEntry)),
});

export const sessionAutomationSummary = v.object({
  id: v.id('sessionAutomations'),
  name: v.string(),
  status: automationState,
  activeRevision: v.union(v.number(), v.null()),
  ready: v.boolean(),
  /** Draft target site; absent means all workspace sites. */
  embedId: v.optional(v.id('embeds')),
  /** Active activation's site snapshot; absent for workspace-wide or inactive rows. */
  activeEmbedId: v.optional(v.id('embeds')),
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
  /** Active activation's site snapshot; absent for workspace-wide or inactive rows. */
  activeEmbedId: v.optional(v.id('embeds')),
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
  runs: v.array(sessionAutomationRun),
});

export const sessionAutomationSaved = v.object({
  id: v.id('sessionAutomations'),
  name: v.string(),
  status: automationState,
  revision: v.number(),
  /** Draft target site; absent means all workspace sites. */
  embedId: v.optional(v.id('embeds')),
  plan: v.optional(workflowPlanValidator),
  /** Fresh server approval bound to this automation, revision, plan, and site target. */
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
  runs: v.array(sessionAutomationRun),
});
