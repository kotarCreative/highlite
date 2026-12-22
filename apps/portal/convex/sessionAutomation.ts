import { v } from 'convex/values';
import type { Infer } from 'convex/values';
import { action, internalMutation, internalQuery, mutation, query } from './_generated/server';
import type { ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { appError } from './lib/errors';
import { automationJson } from './automations/automationExecutor';
import { automationSecrets } from './automations/automationSecrets';
import { mcpPermissionAllows, mcpPlanMode, mcpTargetFor } from './integrations/mcp';
import { withMcpConnection } from './integrations/mcpConnection';
import { runtimeToolInputSchema } from './automations/toolInputSchema';
import {
  authoringPayload,
  authoringToolShortlist,
  buildWorkflowPlanFromDraft,
  parseAuthoringDraft,
  normalizeWorkflowModelId,
  parseAuthoringJson,
  parseAuthoringProviderResponse,
  parseAuthoringText,
  parseAuthoringTurns,
  readAuthoringNoPlan,
  readAuthoringQuestion,
  readAuthoringSearch,
  searchAuthoringTools,
  validateAuthoringDraftTools,
  WORKFLOW_AUTHORING_LIMITS,
} from './automations/workflowAuthoring';
import type { AuthoringDraft, AuthoringToolDescriptor } from './automations/workflowAuthoring';
import {
  applyAuthoringPatch,
  authoringDraftFromPlan,
  authoringPatchPayload,
  authoringPatchToolShortlist,
  parseAuthoringPatch,
} from './automations/workflowPatch';
import {
  workflowAgentToolName,
  workflowPlanDigest,
  workflowPlanFlow,
  workflowPlanToolName,
  validateWorkflowPlan,
} from './automations/workflowPlan';
import type {
  WorkflowArgumentSource,
  WorkflowPlan,
  WorkflowPlanFlowStep,
  WorkflowAgentStep,
} from './automations/workflowPlan';
import {
  mintWorkflowPlanApproval,
  verifyWorkflowPlanApproval,
} from './automations/workflowPlanApproval';
import type { WorkflowPlanApprovalConnection } from './automations/workflowPlanApproval';
import {
  MAX_AUTOMATION_CALLS,
  MAX_AUTOMATION_MODEL_CALLS,
  MAX_AUTOMATIONS_PER_WORKSPACE,
  MAX_ENABLED_AUTOMATIONS,
  activationForAutomation,
  automationConfigured,
  automationConnectionFor,
  automationConnections,
  automationDisplayName,
  automationLifecycleStatus,
  automationRowFor,
  automationRowsFor,
  automationRunsFor,
  automationRateLimited,
  liveAutomation,
  liveWorkspaceEmbed,
  normalizeAutomationName,
} from './automations/sessionAutomation';
import {
  automationConnection,
  automationOAuthToken,
  automationOverview,
  automationRunOutcome,
  automationRunTraceEntry,
  automationToolAccess,
  sessionAutomationDetail,
  sessionAutomationList,
  sessionAutomationSaved,
  workflowPlanFlowStepValidator,
  workflowPlanValidator,
} from './automations/sessionAutomationValidators';
import { normalizeAutomationRunOutcome } from './automations/runOutcome';
import { AUTOMATION_RUN_TRACE_MAX, normalizeAutomationRunTraceEntry } from './automations/runTrace';
import { requireAdminForExpectedOrg, requireAdminForExpectedOrgOrNull } from './lib/tenant';
import { findWorkspaceByOrgId } from './lib/workspaces';

const OFFICIAL_LINEAR_MCP_URL = 'https://mcp.linear.app/mcp';
const OFFICIAL_LINEAR_ISSUE_TOOL = 'save_issue';

const empty = { revision: 0, prompt: '', modelId: null, toolIds: [] };
const runArgs = { runId: v.id('sessionAutomationRuns') };
const permitArgs = { ...runArgs, permitHash: v.string() };
const planConnectionArgs = v.object({
  connectionId: v.id('integrations'),
  connection: automationConnection,
});

const conflict = () => appError('workflow_conflict', 'Reload the saved workflow and try again.');

function hasOfficialLinearSaveIssue(
  tools: readonly AuthoringToolDescriptor[],
  connectionIds: ReadonlySet<string>,
) {
  return tools.some(
    (tool) => connectionIds.has(tool.connectionId) && tool.toolName === OFFICIAL_LINEAR_ISSUE_TOOL,
  );
}

type GeneratedWorkflow = {
  plan: WorkflowPlan;
  steps: WorkflowPlanFlowStep[];
  judgeIncluded: boolean;
};

type AuthoringQuestionResult = {
  kind: 'question';
  question: string;
  choices: string[];
  outline: Array<{ label: string; unresolved: boolean }>;
};

type DesignWorkflowResult =
  | { kind: 'ready'; plan: WorkflowPlan; steps?: WorkflowPlanFlowStep[]; judgeIncluded?: boolean }
  | AuthoringQuestionResult;

type AuthoringActionArgs = {
  expectedOrgId: string;
  prompt: string;
  modelId: Id<'integrations'>;
  model?: string;
  connectionIds: Id<'integrations'>[];
  judgeModelId?: Id<'integrations'> | null;
  judgeModel?: string;
  patch?: {
    automationId: Id<'sessionAutomations'>;
    revision: number;
    instruction: string;
  };
};

type AuthoringRunArgs = AuthoringActionArgs & {
  turns?: Array<{ question: string; answer: string }>;
  basePlan?: WorkflowPlan;
};

function pendingWrite(mode: string | undefined): boolean {
  return mode === 'write' || mode === 'automatic';
}

function isCatalogMcpTarget(providerId: string, config: Record<string, string>) {
  const target = mcpTargetFor(providerId, config);
  return target && target.tools !== null ? target : null;
}

type PlanConnections = {
  model: Awaited<ReturnType<typeof automationConnectionFor>> | null;
  tools: Array<{
    connectionId: Id<'integrations'>;
    pin: NonNullable<Awaited<ReturnType<typeof automationConnectionFor>>>['pin'];
    connection: NonNullable<Awaited<ReturnType<typeof automationConnectionFor>>>['connection'];
  }>;
};

type GatedWorkflowPlan = {
  plan: WorkflowPlan;
  /** Non-null when the exact plan exceeds a connection's write budget. */
  writeIssue: string | null;
  /** Null when a model or MCP connection is missing, revoked, or ineligible. */
  connections: PlanConnections | null;
  steps: WorkflowPlanFlowStep[];
};

type WorkflowPlanGate = { ok: true; value: GatedWorkflowPlan } | { ok: false; message: string };

/**
 * Revalidate the exact plan against the caller's live workspace connections.
 * Catalog read tools must be pinned read-only and catalog write tools must be
 * pinned `automatic` (create-only). Workspace endpoints use their configured
 * permissions; tool access is rediscovered before execution.
 */
async function resolvePlanConnections(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
  plan: WorkflowPlan,
  runtimeModel?: string,
): Promise<PlanConnections | null> {
  const modelStep = plan.steps.find((step) => step.type === 'judge' || step.type === 'agent');
  const model = modelStep
    ? await automationConnectionFor(
        ctx,
        workspaceId,
        modelStep.connectionId as Id<'integrations'>,
        'model',
        undefined,
        runtimeModel,
      )
    : null;
  if (modelStep && !model) return null;

  const byConnection = new Map<string, PlanConnections['tools'][number]>();
  async function checkTool(connectionIdValue: string, toolName: string, mode: 'read' | 'write') {
    const connectionId = connectionIdValue as Id<'integrations'>;
    let resolved = byConnection.get(connectionIdValue);
    if (!resolved) {
      const pinned = await automationConnectionFor(ctx, workspaceId, connectionId, 'tool');
      if (!pinned) return null;
      resolved = {
        connectionId,
        pin: pinned.pin,
        connection: pinned.connection,
      };
      byConnection.set(connectionIdValue, resolved);
    }
    const target = mcpTargetFor(resolved.connection.providerId, resolved.connection.config);
    if (!target) return null;
    if (target.tools === null) {
      return mcpPermissionAllows(target.permission, mode) ? true : null;
    }
    const tool = target.tools.find((entry) => entry.name === toolName);
    if (!tool) return null;
    if (mode === 'read' && tool.mode !== 'read') return null;
    if (mode === 'write' && tool.mode !== 'automatic') return null;
    return true;
  }
  for (const step of plan.steps) {
    if (step.type === 'mcp') {
      if (!(await checkTool(step.connectionId, step.toolName, step.mode))) return null;
    } else if (step.type === 'agent') {
      for (const tool of step.tools) {
        if (!(await checkTool(tool.connectionId, tool.toolName, tool.mode))) return null;
      }
    }
  }
  return { model: model ?? null, tools: [...byConnection.values()] };
}

// Catalog connections keep their own cap in addition to the shared plan budget.
const CATALOG_WRITES_PER_CONNECTION_PER_RUN = 1;

/** Report the reviewed catalog limit before dispatch; the broker also checks it atomically. */
async function planWriteBudgetIssue(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
  plan: WorkflowPlan,
): Promise<string | null> {
  const counts = new Map<string, number>();
  for (const step of plan.steps) {
    if (step.type === 'mcp' && step.mode === 'write') {
      counts.set(step.connectionId, (counts.get(step.connectionId) ?? 0) + 1);
    } else if (step.type === 'agent') {
      for (const tool of step.tools) {
        if (tool.mode !== 'write') continue;
        counts.set(tool.connectionId, (counts.get(tool.connectionId) ?? 0) + 1);
      }
    }
  }
  for (const [connectionId, count] of counts) {
    const connection = await ctx.db.get('integrations', connectionId as Id<'integrations'>);
    if (!connection || connection.workspaceId !== workspaceId) {
      return 'A write step references a connection outside this workspace.';
    }
    const target = mcpTargetFor(connection.providerId, connection.config);
    if (!target) return 'A write step references an unavailable connection.';
    if (target.tools === null) {
      if (!mcpPermissionAllows(target.permission, 'write')) {
        return 'A write step requires an MCP connection with write permission.';
      }
      continue;
    }
    if (count > CATALOG_WRITES_PER_CONNECTION_PER_RUN) {
      return `This plan needs ${count} writes on ${connection.label}, but that connection permits ${CATALOG_WRITES_PER_CONNECTION_PER_RUN}.`;
    }
  }
  return null;
}

async function planConnectionLabels(
  ctx: Parameters<typeof automationConnectionFor>[0],
  connections: PlanConnections,
): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  if (connections.model) {
    const model = await ctx.db.get('integrations', connections.model.pin.id);
    if (model) labels.set(model._id as string, model.label);
  }
  for (const tool of connections.tools) {
    const connection = await ctx.db.get('integrations', tool.connectionId);
    if (connection) labels.set(connection._id as string, connection.label);
  }
  return labels;
}

/**
 * The one gate every generated or saved plan passes before it is previewed,
 * validated, saved, or enabled: structural validation, the per-connection
 * write budget, live connection resolution, and the exact flowchart. Views use
 * the result to decide whether a saved plan may render or mint a token; writes
 * use `requireGatedPlan` to map the same result to their stable error codes.
 */
async function gateWorkflowPlan(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
  value: unknown,
  runtimeModel?: string,
): Promise<WorkflowPlanGate> {
  const validated = validateWorkflowPlan(value);
  if (!validated.ok) return { ok: false, message: validated.message };
  const plan = validated.value;
  const writeIssue = await planWriteBudgetIssue(ctx, workspaceId, plan);
  const connections = await resolvePlanConnections(ctx, workspaceId, plan, runtimeModel);
  const labels = connections
    ? await planConnectionLabels(ctx, connections)
    : new Map<string, string>();
  return {
    ok: true,
    value: { plan, writeIssue, connections, steps: workflowPlanFlow(plan, labels) },
  };
}

/**
 * Map a gate result to the operation's stable error. Validation and budget
 * errors are shared; only the connection message differs by operation.
 */
function requireGatedPlan(
  gate: WorkflowPlanGate,
  connectionsMessage: string,
): GatedWorkflowPlan & { connections: PlanConnections } {
  if (!gate.ok) return appError('invalid_workflow', gate.message);
  if (gate.value.writeIssue) return appError('invalid_workflow', gate.value.writeIssue);
  const { connections } = gate.value;
  if (!connections) return appError('workflow_connections_required', connectionsMessage);
  return { ...gate.value, connections };
}

type PlanIdentity = {
  orgId: string;
  workspaceId: Id<'workspaces'>;
  automationId: Id<'sessionAutomations'>;
  revision: number;
  embedId: Id<'embeds'> | null;
};

type AutomationReadCtx = Parameters<typeof automationConnectionFor>[0];

/** A draft without a target applies to all workspace sites. */
async function embedTargetIsLive(
  ctx: AutomationReadCtx,
  workspaceId: Id<'workspaces'>,
  embedId: Id<'embeds'> | undefined,
): Promise<boolean> {
  return embedId === undefined || (await liveWorkspaceEmbed(ctx, workspaceId, embedId)) !== null;
}

/** Reject unknown, removed, and cross-workspace site identifiers uniformly. */
async function requireLiveTargetEmbed(
  ctx: AutomationReadCtx,
  workspaceId: Id<'workspaces'>,
  embedId: Id<'embeds'>,
): Promise<Id<'embeds'>> {
  const embed = await liveWorkspaceEmbed(ctx, workspaceId, embedId);
  if (embed === null) {
    return appError('not_found', 'That site is no longer registered.');
  }
  return embed._id;
}

/**
 * The exact approval basis for one automation revision and its live pins.
 * Preview mints a token from it; enable verifies against the same function.
 */
async function planApprovalInput(
  identity: PlanIdentity,
  plan: WorkflowPlan,
  connections: PlanConnections,
) {
  const approvalConnections: WorkflowPlanApprovalConnection[] = [
    ...(connections.model
      ? [
          {
            id: connections.model.pin.id as string,
            role: 'model' as const,
            scope: connections.model.pin.scope,
            updatedAt: connections.model.pin.updatedAt,
            credentialIv: connections.model.pin.credentialIv,
            ...(connections.model.pin.model !== undefined
              ? { model: connections.model.pin.model }
              : {}),
          },
        ]
      : []),
    ...connections.tools.map((tool) => ({
      id: tool.pin.id as string,
      role: 'tool' as const,
      scope: tool.pin.scope,
      updatedAt: tool.pin.updatedAt,
      credentialIv: tool.pin.credentialIv,
    })),
  ];
  return {
    orgId: identity.orgId,
    workspaceId: identity.workspaceId as string,
    automationId: identity.automationId as string,
    revision: identity.revision,
    planDigest: await workflowPlanDigest(plan),
    embedId: identity.embedId,
    connections: approvalConnections,
  };
}

/**
 * Mint the exact admin preview for a gated plan. A saved plan that is invalid,
 * over budget, or no longer pinned to live connections never yields a token.
 */
async function planPreviewFor(
  identity: PlanIdentity,
  gate: GatedWorkflowPlan,
): Promise<{ revision: number; steps: WorkflowPlanFlowStep[]; approvalToken: string } | null> {
  if (gate.writeIssue || !gate.connections) return null;
  const token = await mintWorkflowPlanApproval(
    await planApprovalInput(identity, gate.plan, gate.connections),
  );
  if (!token) return null;
  return { revision: identity.revision, steps: gate.steps, approvalToken: token };
}

async function visiblePlanConnections(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
) {
  const rows = await ctx.db
    .query('integrations')
    .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspaceId))
    .take(50);
  const result: Array<{
    connectionId: Id<'integrations'>;
    connectionName: string;
    tools: Array<{ name: string; mode: 'read' | 'write' }>;
  }> = [];
  for (const row of rows) {
    if (row.state !== 'connected' || !row.providerId.startsWith('mcp_')) continue;
    const target = isCatalogMcpTarget(row.providerId, row.config);
    if (!target?.tools) continue;
    const tools = target.tools
      .filter((tool) => tool.mode === 'read' || tool.mode === 'automatic')
      .map((tool) => ({
        name: tool.name,
        mode: tool.mode === 'read' ? ('read' as const) : ('write' as const),
      }));
    if (tools.length === 0) continue;
    result.push({ connectionId: row._id, connectionName: row.label, tools });
  }
  return result;
}

/** The pre-multi-automation singleton, resolved only for old API compatibility. */
async function legacyAutomationFor(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
) {
  const rows = await automationRowsFor(ctx, workspaceId);
  return rows.find((row) => row.name === undefined) ?? null;
}

/**
 * Project the saved draft. The plan argument is the gated canonical plan, so a
 * structurally invalid row stored before a contract change is omitted instead
 * of breaking the query's return validator.
 */
function draftFromRow(
  row: NonNullable<Awaited<ReturnType<typeof legacyAutomationFor>>>,
  plan?: WorkflowPlan,
) {
  return {
    revision: row.revision,
    prompt: row.prompt,
    modelId: row.modelId,
    ...(row.model !== undefined ? { model: row.model } : {}),
    ...(row.judgeModelId !== undefined ? { judgeModelId: row.judgeModelId } : {}),
    ...(row.judgeModel !== undefined ? { judgeModel: row.judgeModel } : {}),
    toolIds: row.toolIds,
    ...(row.embedId !== undefined ? { embedId: row.embedId } : {}),
    ...(plan ? { plan } : {}),
  };
}

function runDto(run: Awaited<ReturnType<typeof automationRunsFor>>[number]) {
  return {
    id: run._id,
    sessionId: run.sessionId,
    status: run.status,
    toolCalls: run.toolCalls,
    createdAt: run.createdAt,
    ...(run.outcome ? { outcome: run.outcome } : {}),
    ...(run.trace?.length ? { trace: run.trace } : {}),
  };
}

async function automationSummaryFor(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
  configured: boolean,
  row: NonNullable<Awaited<ReturnType<typeof legacyAutomationFor>>>,
) {
  const [activation, runs] = await Promise.all([
    activationForAutomation(ctx, row),
    automationRunsFor(ctx, row._id),
  ]);
  const ready = activatedReady(ctx, configured, activation);
  return {
    id: row._id,
    name: automationDisplayName(row),
    status: automationLifecycleStatus(row, activation !== null),
    activeRevision: activation?.revision ?? null,
    ready: await ready,
    ...(row.embedId !== undefined ? { embedId: row.embedId } : {}),
    ...(activation?.embedId !== undefined ? { activeEmbedId: activation.embedId } : {}),
    runInProgress: runs.some((run) => run.status === 'queued' || run.status === 'running'),
    lastRunAt: runs[0]?.createdAt ?? null,
    updatedAt: row.updatedAt ?? row.createdAt ?? row._creationTime,
  };
}

async function activatedReady(
  ctx: Parameters<typeof automationConnectionFor>[0],
  configured: boolean,
  activation: Awaited<ReturnType<typeof activationForAutomation>>,
) {
  if (!configured || activation === null) return false;
  if (!(await embedTargetIsLive(ctx, activation.workspaceId, activation.embedId))) return false;
  return !!(await automationConnections(ctx, activation));
}

/**
 * Compatibility view for the pre-multi-automation singleton. New pages use
 * `list` and `detail`; this shape stays for older callers and tests and never
 * merges the histories or statuses of distinct automations.
 */
export const overview = query({
  args: { expectedOrgId: v.string() },
  returns: v.union(v.null(), automationOverview),
  handler: async (ctx, { expectedOrgId }): Promise<Infer<typeof automationOverview> | null> => {
    const tenant = await requireAdminForExpectedOrgOrNull(ctx, expectedOrgId);
    if (!tenant) return null;
    const configured = automationConfigured(tenant.orgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace)
      return {
        configured,
        draft: empty,
        activeRevision: null,
        ready: false,
        rateLimited: false,
        planConnections: [],
        runs: [],
      };
    const [row, planConnections] = await Promise.all([
      legacyAutomationFor(ctx, workspace._id),
      visiblePlanConnections(ctx, workspace._id),
    ]);
    if (!row) {
      return {
        configured,
        draft: empty,
        activeRevision: null,
        ready: false,
        rateLimited: await automationRateLimited(ctx, workspace._id, Date.now()),
        planConnections,
        runs: [],
      };
    }
    const [active, runs] = await Promise.all([
      activationForAutomation(ctx, row),
      automationRunsFor(ctx, row._id),
    ]);
    const now = Date.now();
    const gate = row.plan
      ? await gateWorkflowPlan(ctx, workspace._id, row.plan, row.judgeModel)
      : null;
    const targetLive = await embedTargetIsLive(ctx, workspace._id, row.embedId);
    const planPreview =
      gate?.ok && targetLive
        ? await planPreviewFor(
            {
              orgId: tenant.orgId,
              workspaceId: workspace._id,
              automationId: row._id,
              revision: row.revision,
              embedId: row.embedId ?? null,
            },
            gate.value,
          )
        : null;
    return {
      configured,
      draft: draftFromRow(row, gate?.ok ? gate.value.plan : undefined),
      activeRevision: active?.revision ?? null,
      ready: await activatedReady(ctx, configured, active),
      rateLimited: await automationRateLimited(ctx, workspace._id, now),
      planConnections,
      ...(planPreview ? { planPreview } : {}),
      runs: runs.filter((run) => run.expiresAt > now).map(runDto),
    };
  },
});

/** Bounded named-automation list with isolated status and in-progress state. */
export const list = query({
  args: { expectedOrgId: v.string() },
  returns: v.union(v.null(), sessionAutomationList),
  handler: async (ctx, { expectedOrgId }) => {
    const tenant = await requireAdminForExpectedOrgOrNull(ctx, expectedOrgId);
    if (!tenant) return null;
    const configured = automationConfigured(tenant.orgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return { configured, automations: [] };
    const rows = await automationRowsFor(ctx, workspace._id);
    return {
      configured,
      automations: await Promise.all(
        rows.map((row) => automationSummaryFor(ctx, workspace._id, configured, row)),
      ),
    };
  },
});

/** One automation's draft, active exact canvas, approval, and its own runs. */
export const detail = query({
  args: { expectedOrgId: v.string(), automationId: v.id('sessionAutomations') },
  returns: v.union(v.null(), sessionAutomationDetail),
  handler: async (ctx, { expectedOrgId, automationId }) => {
    const tenant = await requireAdminForExpectedOrgOrNull(ctx, expectedOrgId);
    if (!tenant) return null;
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return null;
    const row = await automationRowFor(ctx, workspace._id, automationId);
    // Unknown and cross-tenant identifiers share the same null result.
    if (!row) return null;
    const now = Date.now();
    const [activation, runs, planConnections] = await Promise.all([
      activationForAutomation(ctx, row),
      automationRunsFor(ctx, row._id),
      visiblePlanConnections(ctx, workspace._id),
    ]);
    const plan = activation?.plan ?? row.plan;
    // Gate the plan the canvas would show, and the saved draft separately so a
    // preview is never minted for a structurally invalid stored plan.
    const canvasRuntimeModel = activation
      ? (activation.model?.model ?? row.judgeModel)
      : row.judgeModel;
    const canvasGate = plan
      ? await gateWorkflowPlan(ctx, workspace._id, plan, canvasRuntimeModel)
      : null;
    const draftGate =
      row.plan === plan
        ? canvasGate
        : row.plan
          ? await gateWorkflowPlan(ctx, workspace._id, row.plan, row.judgeModel)
          : null;
    const draftTargetLive = await embedTargetIsLive(ctx, workspace._id, row.embedId);
    const planPreview =
      draftGate?.ok && draftTargetLive
        ? await planPreviewFor(
            {
              orgId: tenant.orgId,
              workspaceId: workspace._id,
              automationId: row._id,
              revision: row.revision,
              embedId: row.embedId ?? null,
            },
            draftGate.value,
          )
        : null;
    return {
      id: row._id,
      name: automationDisplayName(row),
      status: automationLifecycleStatus(row, activation !== null),
      activeRevision: activation?.revision ?? null,
      ready: await activatedReady(ctx, automationConfigured(tenant.orgId), activation),
      ...(activation?.embedId !== undefined ? { activeEmbedId: activation.embedId } : {}),
      rateLimited: await automationRateLimited(ctx, workspace._id, now),
      runInProgress: runs.some((run) => run.status === 'queued' || run.status === 'running'),
      updatedAt: row.updatedAt ?? row.createdAt ?? row._creationTime,
      draft: draftFromRow(row, draftGate?.ok ? draftGate.value.plan : undefined),
      ...(planPreview ? { planPreview } : {}),
      planConnections,
      ...(canvasGate?.ok
        ? {
            canvas: {
              source: activation?.plan ? ('active' as const) : ('draft' as const),
              plan: canvasGate.value.plan,
              steps: canvasGate.value.steps,
            },
          }
        : {}),
      runs: runs.filter((run) => run.expiresAt > now).map(runDto),
    };
  },
});

/** Build the exact plan and flowchart; side-effect free. */
const authoringActionArgs = {
  expectedOrgId: v.string(),
  prompt: v.string(),
  /** Authoring provider connection. Distinct from any runtime judge step. */
  modelId: v.id('integrations'),
  /** Specific authoring model; defaults to the connection's configured model. */
  model: v.optional(v.string()),
  /** MCP connections the authoring model may choose from. */
  connectionIds: v.array(v.id('integrations')),
  /** Optional model connection for a runtime judge step. */
  judgeModelId: v.optional(v.union(v.id('integrations'), v.null())),
  /** Specific runtime model; defaults to the runtime connection's configured model. */
  judgeModel: v.optional(v.string()),
  /** Optional bounded patch against one saved draft revision. */
  patch: v.optional(
    v.object({
      automationId: v.id('sessionAutomations'),
      revision: v.number(),
      instruction: v.string(),
    }),
  ),
};

const generatedWorkflowValidator = v.object({
  plan: workflowPlanValidator,
  steps: v.array(workflowPlanFlowStepValidator),
  judgeIncluded: v.boolean(),
});

const designWorkflowValidator = v.union(
  v.object({
    kind: v.literal('ready'),
    plan: workflowPlanValidator,
    steps: v.optional(v.array(workflowPlanFlowStepValidator)),
    judgeIncluded: v.optional(v.boolean()),
  }),
  v.object({
    kind: v.literal('question'),
    question: v.string(),
    choices: v.array(v.string()),
    outline: v.array(
      v.object({
        label: v.string(),
        unresolved: v.boolean(),
      }),
    ),
  }),
);

function wrapDesignResult(result: unknown): DesignWorkflowResult {
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    return { kind: 'ready', ...(result as GeneratedWorkflow) };
  }
  return { kind: 'ready', plan: result as WorkflowPlan };
}

/**
 * Shared one-time model authoring. The authoring model sees only the admin
 * prompt, explicit clarification turns, optional current plan, and eligible MCP
 * tool metadata; it never sees a recording or invokes a tool. The returned
 * draft is validated against live connections and the exact discovered schemas
 * before the canonical plan is returned. Interactive design may instead return
 * one bounded, non-executable clarification question.
 */
async function runAuthoring(
  ctx: ActionCtx,
  args: AuthoringRunArgs,
  interactive: boolean,
): Promise<GeneratedWorkflow | DesignWorkflowResult> {
  await ctx.runQuery(internal.integrationStore.requireAdminForAction, {
    expectedOrgId: args.expectedOrgId,
  });

  let turns: Array<{ question: string; answer: string }> | null = null;
  let basePlan: WorkflowPlan | null = null;
  if (interactive) {
    if (args.turns !== undefined) {
      const parsedTurns = parseAuthoringTurns(args.turns);
      if (!parsedTurns.ok) return appError('invalid_workflow', parsedTurns.message);
      turns = parsedTurns.value;
    } else {
      turns = [];
    }
    if (args.patch && args.basePlan !== undefined) {
      return appError('invalid_workflow', 'Choose either a saved patch or a base plan.');
    }
    if (args.basePlan !== undefined) {
      const validatedBase = validateWorkflowPlan(args.basePlan);
      if (!validatedBase.ok) return appError('invalid_workflow', validatedBase.message);
      basePlan = validatedBase.value;
    }
  }
  if (args.connectionIds.length === 0) {
    return appError('workflow_connections_required', 'Select at least one MCP connection.');
  }
  if (new Set(args.connectionIds).size !== args.connectionIds.length) {
    return appError('invalid_workflow', 'Select distinct MCP connections.');
  }
  if (args.connectionIds.length > 5) {
    return appError('invalid_workflow', 'Select up to five MCP connections.');
  }
  if (args.prompt.trim().length === 0 || args.prompt.length > 4_000) {
    return appError('invalid_workflow', 'Enter a prompt of at most 4,000 characters.');
  }
  const requestedAuthoringModel =
    args.model === undefined ? null : normalizeWorkflowModelId(args.model);
  if (args.model !== undefined && requestedAuthoringModel === null) {
    return appError('invalid_workflow', 'Choose a valid generation model.');
  }
  const requestedJudgeModel =
    args.judgeModel === undefined ? null : normalizeWorkflowModelId(args.judgeModel);
  if (args.judgeModel !== undefined && requestedJudgeModel === null) {
    return appError('invalid_workflow', 'Choose a valid runtime model.');
  }

  let patchBase: {
    plan: WorkflowPlan;
    draft: AuthoringDraft;
    instruction: string;
    prompt: string;
    runtimeModel?: string;
  } | null = null;
  if (args.patch) {
    const instruction = parseAuthoringText(
      args.patch.instruction,
      WORKFLOW_AUTHORING_LIMITS.promptChars,
      { allowLineBreaks: true },
    );
    if (!instruction.ok) {
      return appError('invalid_workflow', 'Enter a patch instruction of at most 4,000 characters.');
    }
    const saved = await ctx.runQuery(internal.sessionAutomation.savedPlanForAction, {
      expectedOrgId: args.expectedOrgId,
      automationId: args.patch.automationId,
      revision: args.patch.revision,
    });
    patchBase = {
      plan: saved.plan,
      draft: authoringDraftFromPlan(saved.plan),
      instruction: instruction.value,
      prompt: saved.prompt,
      ...(saved.runtimeModel !== undefined ? { runtimeModel: saved.runtimeModel } : {}),
    };
  }
  const basePlanDraft = basePlan ? authoringDraftFromPlan(basePlan) : null;

  async function loadConnection(id: Id<'integrations'>) {
    return await ctx.runQuery(internal.integrationStore.connectionForAction, {
      id,
      expectedOrgId: args.expectedOrgId,
    });
  }

  const authoring = await loadConnection(args.modelId);
  if (
    authoring.state !== 'connected' ||
    !['openai', 'anthropic'].includes(authoring.providerId) ||
    authoring.secret === null
  ) {
    return appError('workflow_authoring_failed', 'Choose a connected authoring model.');
  }
  const authoringSecret = await automationSecrets(
    {
      id: args.modelId,
      providerId: authoring.providerId,
      config: authoring.config,
      secret: authoring.secret,
    },
    authoring.orgId,
  );
  if (!authoringSecret?.apiKey) {
    return appError('workflow_authoring_failed', 'The authoring credential could not be read.');
  }

  const judgeModelId = args.judgeModelId ?? null;
  if (
    patchBase?.plan.steps.some(
      (step) =>
        (step.type === 'judge' || step.type === 'agent') && step.connectionId !== judgeModelId,
    )
  ) {
    return appError('invalid_workflow', 'A patch must keep the saved runtime model.');
  }
  if (
    basePlan?.steps.some(
      (step) =>
        (step.type === 'judge' || step.type === 'agent') && step.connectionId !== judgeModelId,
    )
  ) {
    return appError('invalid_workflow', 'A base plan must keep the selected runtime model.');
  }
  let runtimeModel: string | null = null;
  if (judgeModelId !== null) {
    const judge = await loadConnection(judgeModelId);
    if (
      judge.state !== 'connected' ||
      !['openai', 'anthropic'].includes(judge.providerId) ||
      judge.secret === null
    ) {
      return appError('workflow_authoring_failed', 'Choose a connected runtime judgment model.');
    }
    const configuredJudgeModel = judge.config.defaultModel?.trim();
    if (configuredJudgeModel && !normalizeWorkflowModelId(configuredJudgeModel)) {
      return appError('invalid_workflow', 'Choose a valid runtime model.');
    }
    runtimeModel =
      requestedJudgeModel ??
      configuredJudgeModel ??
      (judge.providerId === 'anthropic' ? 'claude-sonnet-4-5' : 'gpt-4.1-mini');
    if (patchBase?.runtimeModel && patchBase.runtimeModel !== runtimeModel) {
      return appError('invalid_workflow', 'A patch must keep the saved runtime model.');
    }
  } else if (requestedJudgeModel !== null) {
    return appError(
      'invalid_workflow',
      'Choose a runtime provider before choosing a runtime model.',
    );
  }

  const descriptors: AuthoringToolDescriptor[] = [];
  const officialLinearConnectionIds = new Set<string>();
  let largeToolSchemas = 0;
  let runtimeIncompatibleToolSchemas = 0;
  for (const connectionId of args.connectionIds) {
    const connection = await loadConnection(connectionId);
    if (connection.state !== 'connected' || connection.secret === null) {
      return appError(
        'workflow_connections_required',
        'Every selected MCP connection must be connected.',
      );
    }
    if (mcpTargetFor(connection.providerId, connection.config)?.url === OFFICIAL_LINEAR_MCP_URL) {
      officialLinearConnectionIds.add(connectionId);
    }
    const opened = await withMcpConnection(
      {
        connection: {
          id: connectionId,
          providerId: connection.providerId,
          config: connection.config,
          secret: connection.secret,
        },
        orgId: connection.orgId,
        fetch,
        credentials: { kind: 'ephemeral' },
      },
      async (mcp) => {
        for (const tool of mcp.tools) {
          // Discovery already filters tools by the catalog pins, workspace preset,
          // and the MCP transport schema bound (32 KiB). Keep the exact schema for
          // authoring and validation; only reject a schema the runtime can never
          // accept even after conservative annotation compaction.
          const schema = tool.inputSchema;
          const runtimeSchema = runtimeToolInputSchema(schema);
          if (runtimeSchema === null) {
            runtimeIncompatibleToolSchemas += 1;
            continue;
          }
          if (runtimeSchema.compacted) largeToolSchemas += 1;
          descriptors.push({
            connectionId,
            connectionName: connection.label,
            toolName: tool.name,
            description: tool.description.slice(0, 500),
            inputSchema: schema,
            mode: mcpPlanMode(tool.mode),
          });
          if (descriptors.length > WORKFLOW_AUTHORING_LIMITS.tools) return 'too-many' as const;
        }
        return 'ok' as const;
      },
    );
    if (!opened.ok) {
      return appError(
        'workflow_connections_required',
        opened.code === 'credential_rejected'
          ? 'A selected MCP credential could not be read.'
          : 'A selected MCP connection did not list tools.',
      );
    }
    if (opened.value === 'too-many') {
      console.warn('Workflow authoring tool count exceeded', {
        eligibleToolsSeen: descriptors.length,
        limit: WORKFLOW_AUTHORING_LIMITS.tools,
        largeToolSchemas,
        runtimeIncompatibleToolSchemas,
      });
      return appError(
        'workflow_authoring_failed',
        'Too many eligible tools; select fewer MCP connections.',
      );
    }
  }
  const catalogDiagnostics = {
    eligibleReads: descriptors.filter((tool) => tool.mode === 'read').length,
    eligibleWrites: descriptors.filter((tool) => tool.mode === 'write').length,
    largeToolSchemas,
    runtimeIncompatibleToolSchemas,
    officialLinearSaveIssueEligible: hasOfficialLinearSaveIssue(
      descriptors,
      officialLinearConnectionIds,
    ),
  };
  if (descriptors.length === 0) {
    console.warn('Workflow authoring found no eligible tools', catalogDiagnostics);
    return appError(
      'workflow_connections_required',
      'The selected connections expose no eligible tools.',
    );
  }

  const requiredPatchTools: AuthoringToolDescriptor[] = [];
  const requiredBasePlan = patchBase?.plan ?? basePlan;
  if (requiredBasePlan) {
    const byKey = new Map(
      descriptors.map((tool) => [`${tool.connectionId}\u0000${tool.toolName}`, tool]),
    );
    for (const step of requiredBasePlan.steps) {
      const toolRefs =
        step.type === 'mcp'
          ? [{ connectionId: step.connectionId, toolName: step.toolName, mode: step.mode }]
          : step.type === 'agent'
            ? step.tools
            : [];
      for (const ref of toolRefs) {
        const descriptor = byKey.get(`${ref.connectionId}\u0000${ref.toolName}`);
        if (!descriptor || descriptor.mode !== ref.mode) {
          return appError(
            'workflow_connections_required',
            patchBase
              ? 'The saved plan uses an MCP tool that is no longer eligible.'
              : 'The base plan uses an MCP tool that is no longer eligible.',
          );
        }
        if (!requiredPatchTools.includes(descriptor)) requiredPatchTools.push(descriptor);
      }
    }
  }

  const configuredModel = authoring.config.defaultModel?.trim();
  if (configuredModel && !normalizeWorkflowModelId(configuredModel)) {
    return appError('workflow_authoring_failed', 'Choose a valid generation model.');
  }
  const model =
    requestedAuthoringModel ??
    configuredModel ??
    (authoring.providerId === 'openai' ? 'gpt-6-luna' : 'claude-sonnet-4-5');
  const turnText = (turns ?? []).map((turn) => `${turn.question}\n${turn.answer}`).join('\n');
  const shortlist = patchBase
    ? authoringPatchToolShortlist(descriptors, patchBase.instruction, patchBase.draft)
    : basePlanDraft
      ? authoringPatchToolShortlist(
          descriptors,
          [args.prompt, turnText].filter(Boolean).join('\n'),
          basePlanDraft,
        )
      : authoringToolShortlist(descriptors, turnText ? `${args.prompt}\n${turnText}` : args.prompt);
  const officialLinearSaveIssueShortlisted = hasOfficialLinearSaveIssue(
    shortlist.matches,
    officialLinearConnectionIds,
  );
  const payload = patchBase
    ? authoringPatchPayload({
        provider: authoring.providerId,
        model,
        instruction: patchBase.instruction,
        prompt: patchBase.prompt,
        base: patchBase.draft,
        descriptors,
        judgeAvailable: judgeModelId !== null,
        shortlist,
        ...(interactive ? { clarification: true, turns: turns ?? [] } : {}),
      })
    : authoringPayload({
        provider: authoring.providerId,
        model,
        prompt: args.prompt,
        descriptors,
        judgeAvailable: judgeModelId !== null,
        shortlist,
        ...(interactive ? { clarification: true, turns: turns ?? [] } : {}),
        ...(basePlan ? { basePlan } : {}),
      });
  if (!payload) {
    console.warn('Workflow authoring catalog payload exceeded', {
      ...catalogDiagnostics,
      shortlistedTools: shortlist.matches.length,
      officialLinearSaveIssueShortlisted,
    });
    return appError('workflow_authoring_failed', 'The selected tool metadata is too large.');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authoring.providerId === 'openai') {
    headers.Authorization = `Bearer ${authoringSecret.apiKey}`;
    if (authoring.config.organization) {
      headers['OpenAI-Organization'] = authoring.config.organization;
    }
  } else {
    headers['x-api-key'] = authoringSecret.apiKey;
    headers['anthropic-version'] = '2023-06-01';
  }
  // Keep tenant configuration and upstream content out of production logs.
  const diagnostics = {
    provider: authoring.providerId,
    modelSource: requestedAuthoringModel ? 'selected' : configuredModel ? 'configured' : 'fallback',
  };
  const signal = AbortSignal.timeout(60_000);
  const discovered = new Set<AuthoringToolDescriptor>(shortlist.matches);
  for (const tool of requiredPatchTools) discovered.add(tool);
  let searchCount = 0;
  let repairCount = 0;
  let modelRounds = 0;
  const maxModelRounds =
    1 + WORKFLOW_AUTHORING_LIMITS.searchRounds + WORKFLOW_AUTHORING_LIMITS.repairRounds;

  function rejectionDiagnostics() {
    const offered = [...discovered];
    return {
      ...diagnostics,
      ...catalogDiagnostics,
      shortlistedTools: shortlist.matches.length,
      searchCount,
      offeredReads: offered.filter((tool) => tool.mode === 'read').length,
      offeredWrites: offered.filter((tool) => tool.mode === 'write').length,
      officialLinearSaveIssueShortlisted,
      officialLinearSaveIssueOffered: hasOfficialLinearSaveIssue(
        offered,
        officialLinearConnectionIds,
      ),
      judgeAvailable: judgeModelId !== null,
    };
  }

  type CandidateResult =
    | { ok: true; plan: WorkflowPlan; steps: WorkflowPlanFlowStep[] }
    | {
        ok: false;
        stage: string;
        message: string;
        code?: 'invalid_workflow' | 'workflow_connections_required' | 'workflow_not_configured';
      };

  async function validateCandidate(text: string): Promise<CandidateResult> {
    const offered = [...discovered];
    let draftValue: AuthoringDraft;
    if (patchBase) {
      const parsedPatch = parseAuthoringPatch(text);
      if (!parsedPatch.ok) {
        return { ok: false, stage: 'patch', message: parsedPatch.message };
      }
      const applied = applyAuthoringPatch(patchBase.draft, parsedPatch.value);
      if (!applied.ok) {
        return { ok: false, stage: 'apply', message: applied.message };
      }
      draftValue = applied.value;
    } else if (basePlanDraft) {
      const parsed = parseAuthoringJson(text);
      const isPatch =
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        Object.prototype.hasOwnProperty.call(parsed, 'operations');
      if (isPatch) {
        const parsedPatch = parseAuthoringPatch(text);
        if (!parsedPatch.ok) {
          return { ok: false, stage: 'patch', message: parsedPatch.message };
        }
        const applied = applyAuthoringPatch(basePlanDraft, parsedPatch.value);
        if (!applied.ok) {
          return { ok: false, stage: 'apply', message: applied.message };
        }
        draftValue = applied.value;
      } else {
        const draft = parseAuthoringDraft(text, { judgeAvailable: judgeModelId !== null });
        if (!draft.ok) {
          return { ok: false, stage: 'parse', message: draft.message };
        }
        draftValue = draft.value;
      }
    } else {
      const draft = parseAuthoringDraft(text, { judgeAvailable: judgeModelId !== null });
      if (!draft.ok) {
        return { ok: false, stage: 'parse', message: draft.message };
      }
      draftValue = draft.value;
    }
    const checked = validateAuthoringDraftTools(draftValue, offered);
    if (!checked.ok) {
      return { ok: false, stage: 'tools', message: checked.message };
    }
    const built = buildWorkflowPlanFromDraft(checked.value, offered, judgeModelId);
    if (!built.ok) {
      return { ok: false, stage: 'plan', message: built.message };
    }
    const validated = await ctx.runQuery(internal.sessionAutomation.validatePlan, {
      expectedOrgId: args.expectedOrgId,
      plan: built.value,
      ...(runtimeModel !== null ? { judgeModel: runtimeModel } : {}),
    });
    if (!validated.ok) {
      return {
        ok: false,
        stage: 'gate',
        message: validated.message,
        code: validated.code,
      };
    }
    return { ok: true, plan: validated.plan, steps: validated.steps };
  }

  function repairMessage(message: string): string {
    if (patchBase) {
      return [
        'Your patch failed server validation.',
        `Validation error: ${message}`,
        interactive
          ? 'Return ONLY one corrected JSON patch object with operations and reason that fixes this error and preserves every unchanged step, or one valid clarification question object if a required detail is missing. Do not add prose or markdown.'
          : 'Return ONLY one corrected JSON patch object with operations and reason that fixes this error and preserves every unchanged step. Do not repeat invalid operations or add prose or markdown.',
      ].join('\n');
    }
    if (basePlanDraft) {
      return [
        'Your workflow edit failed server validation.',
        `Validation error: ${message}`,
        'Return ONLY one corrected complete JSON workflow object with version, start, steps, and reason (or one corrected JSON patch object with operations and reason) that fixes this error and preserves unchanged steps where possible. Do not add prose or markdown.',
        ...(interactive
          ? [
              'You may instead return one valid clarification question object if a required detail is missing.',
            ]
          : []),
      ].join('\n');
    }
    return [
      'Your workflow draft failed server validation.',
      `Validation error: ${message}`,
      interactive
        ? 'Return ONLY one corrected JSON workflow object with version, start, steps, and reason that fixes this error, or one valid clarification question object if a required detail is missing. Use only eligible tools from the provided metadata. Do not add prose or markdown.'
        : 'Return ONLY one corrected JSON workflow object with version, start, steps, and reason that fixes this error. Use only eligible tools from the provided metadata. Do not add prose or markdown.',
    ].join('\n');
  }

  for (;;) {
    if (modelRounds >= maxModelRounds) {
      return appError(
        'workflow_authoring_failed',
        'The authoring model exceeded its response limit.',
      );
    }
    modelRounds += 1;
    let response: Response;
    try {
      response = await fetch(
        authoring.providerId === 'openai'
          ? 'https://api.openai.com/v1/chat/completions'
          : 'https://api.anthropic.com/v1/messages',
        {
          method: 'POST',
          redirect: 'error',
          signal,
          headers,
          body: JSON.stringify(payload),
        },
      );
    } catch {
      console.warn('Workflow authoring provider request failed', {
        ...diagnostics,
        failure: signal.aborted ? 'timeout' : 'transport',
      });
      return appError('workflow_authoring_failed', 'The authoring model was unavailable.');
    }
    if (!response.ok) {
      console.warn('Workflow authoring provider request failed', {
        ...diagnostics,
        failure: 'http',
        status: response.status,
      });
      await response.body?.cancel();
      return appError('workflow_authoring_failed', 'The authoring model was unavailable.');
    }
    const upstream = await automationJson(response, 64 * 1_024);
    const text = parseAuthoringProviderResponse(authoring.providerId, upstream);
    if (!text)
      return appError('workflow_authoring_failed', 'The authoring model returned no plan.');

    let failure: Extract<CandidateResult, { ok: false }> | null = null;
    const search = readAuthoringSearch(text);
    if (search === null) {
      failure = {
        ok: false,
        stage: 'search',
        message:
          'The tool catalog search was invalid. Return either a valid search_tools object or a complete workflow JSON object.',
      };
    } else if (search !== undefined) {
      if (searchCount >= WORKFLOW_AUTHORING_LIMITS.searchRounds) {
        return appError(
          'workflow_authoring_failed',
          'Tool catalog search was invalid or exceeded its limit.',
        );
      }
      searchCount += 1;
      const results = searchAuthoringTools(descriptors, search);
      for (const tool of results.matches) discovered.add(tool);
      payload.messages.push(
        { role: 'assistant', content: JSON.stringify({ action: 'search_tools', ...search }) },
        { role: 'user', content: JSON.stringify({ searchResults: results }) },
      );
      continue;
    } else {
      if (interactive) {
        const question = readAuthoringQuestion(text);
        if (question !== undefined) {
          if (question.ok) {
            return { kind: 'question', ...question.value };
          }
          failure = { ok: false, stage: 'question', message: question.message };
        }
      }
      if (!failure) {
        const candidate = await validateCandidate(text);
        if (candidate.ok) {
          const generated: GeneratedWorkflow = {
            plan: candidate.plan,
            steps: candidate.steps,
            judgeIncluded: candidate.plan.steps.some(
              (step) => step.type === 'judge' || step.type === 'agent',
            ),
          };
          return interactive ? wrapDesignResult(generated) : generated;
        }
        failure = candidate;
      }
    }

    const noRunnablePlan =
      !patchBase &&
      !basePlanDraft &&
      failure.stage === 'parse' &&
      readAuthoringNoPlan(text) !== null;
    console.warn(
      patchBase
        ? 'Workflow authoring rejected the model patch'
        : 'Workflow authoring rejected the model draft',
      {
        ...rejectionDiagnostics(),
        stage: noRunnablePlan ? 'no_plan' : failure.stage,
        repairAttempt: repairCount,
      },
    );
    if (noRunnablePlan) {
      return appError(
        'workflow_no_runnable_plan',
        'The authoring model found no runnable plan with the selected tools and runtime model.',
      );
    }
    if (failure.code && failure.code !== 'invalid_workflow') {
      return appError(failure.code, failure.message);
    }
    if (repairCount >= WORKFLOW_AUTHORING_LIMITS.repairRounds) {
      return appError('invalid_workflow', failure.message);
    }
    repairCount += 1;
    payload.messages.push(
      { role: 'assistant', content: text },
      { role: 'user', content: repairMessage(failure.message) },
    );
  }
}

export const generate = action({
  args: authoringActionArgs,
  returns: generatedWorkflowValidator,
  handler: async (ctx, args): Promise<GeneratedWorkflow> => {
    return (await runAuthoring(ctx, args, false)) as GeneratedWorkflow;
  },
});

/**
 * Interactive authoring: same inputs as generate plus bounded clarification
 * turns and an optional current plan for iterative edits. Returns either a
 * ready generated workflow or one non-executable clarification question. It
 * never persists turns or plans and never invokes a tool.
 */
export const design = action({
  args: {
    ...authoringActionArgs,
    turns: v.optional(
      v.array(
        v.object({
          question: v.string(),
          answer: v.string(),
        }),
      ),
    ),
    basePlan: v.optional(workflowPlanValidator),
  },
  returns: designWorkflowValidator,
  handler: async (ctx, args): Promise<DesignWorkflowResult> => {
    return (await runAuthoring(ctx, args, true)) as DesignWorkflowResult;
  },
});

/** Load one saved normalized plan for a patch action, checking tenant and revision. */
export const savedPlanForAction = internalQuery({
  args: {
    expectedOrgId: v.string(),
    automationId: v.id('sessionAutomations'),
    revision: v.number(),
  },
  returns: v.object({
    plan: workflowPlanValidator,
    prompt: v.string(),
    runtimeModel: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{ plan: WorkflowPlan; prompt: string; runtimeModel?: string }> => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return appError('workflow_not_configured', 'Workspace setup is incomplete.');
    const row = await automationRowFor(ctx, workspace._id, args.automationId);
    if (!row) return appError('automation_not_found', 'That automation no longer exists.');
    if (row.revision !== args.revision) return conflict();
    if (!row.plan)
      return appError('invalid_workflow', 'The saved automation has no workflow plan.');
    const validated = validateWorkflowPlan(row.plan);
    if (!validated.ok) return appError('invalid_workflow', validated.message);
    const modelStep = validated.value.steps.find(
      (step) => step.type === 'judge' || step.type === 'agent',
    );
    let runtimeModel = row.judgeModel;
    if (modelStep && runtimeModel === undefined) {
      const connection = await ctx.db.get(
        'integrations',
        modelStep.connectionId as Id<'integrations'>,
      );
      runtimeModel =
        connection?.config.defaultModel?.trim() ||
        (connection?.providerId === 'anthropic' ? 'claude-sonnet-4-5' : 'gpt-4.1-mini');
    }
    return {
      plan: validated.value,
      prompt: row.prompt,
      ...(runtimeModel !== undefined ? { runtimeModel } : {}),
    };
  },
});

/** Revalidate a generated plan against live connections for the action. */
export const validatePlan = internalQuery({
  args: {
    expectedOrgId: v.string(),
    plan: workflowPlanValidator,
    judgeModel: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      plan: workflowPlanValidator,
      steps: v.array(workflowPlanFlowStepValidator),
    }),
    v.object({
      ok: v.literal(false),
      code: v.union(
        v.literal('invalid_workflow'),
        v.literal('workflow_connections_required'),
        v.literal('workflow_not_configured'),
      ),
      message: v.string(),
    }),
  ),
  handler: async (
    ctx,
    args,
  ): Promise<
    | { ok: true; plan: WorkflowPlan; steps: WorkflowPlanFlowStep[] }
    | {
        ok: false;
        code: 'invalid_workflow' | 'workflow_connections_required' | 'workflow_not_configured';
        message: string;
      }
  > => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) {
      return {
        ok: false,
        code: 'workflow_not_configured',
        message: 'Workspace setup is incomplete.',
      };
    }
    if (args.judgeModel !== undefined && !normalizeWorkflowModelId(args.judgeModel)) {
      return { ok: false, code: 'invalid_workflow', message: 'Choose a valid runtime model.' };
    }
    const gate = await gateWorkflowPlan(ctx, workspace._id, args.plan, args.judgeModel);
    if (!gate.ok) return { ok: false, code: 'invalid_workflow', message: gate.message };
    if (gate.value.writeIssue) {
      return { ok: false, code: 'invalid_workflow', message: gate.value.writeIssue };
    }
    if (!gate.value.connections) {
      return {
        ok: false,
        code: 'workflow_connections_required',
        message: 'The generated plan used a connection or tool that is no longer eligible.',
      };
    }
    return { ok: true, plan: gate.value.plan, steps: gate.value.steps };
  },
});

function checkedPrompt(prompt: string | undefined, plan: WorkflowPlan): string {
  const modelStep = plan.steps.find((step) => step.type === 'judge' || step.type === 'agent');
  const supplied = prompt?.trim();
  const value =
    supplied && supplied.length > 0
      ? supplied
      : modelStep && (modelStep.type === 'judge' || modelStep.type === 'agent')
        ? modelStep.instruction
        : '';
  if (value.length > 4_000) {
    return appError('invalid_workflow', 'Enter a prompt of at most 4,000 characters.');
  }
  return value;
}

function checkedDraftModel(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  const normalized = normalizeWorkflowModelId(value);
  if (!normalized) return appError('invalid_workflow', `Choose a valid ${label} model.`);
  return normalized;
}

async function requireModelConnection(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
  id: Id<'integrations'>,
): Promise<Id<'integrations'>> {
  const connection = await ctx.db.get('integrations', id);
  if (
    connection?.workspaceId !== workspaceId ||
    connection.state !== 'connected' ||
    (connection.providerId !== 'openai' && connection.providerId !== 'anthropic')
  ) {
    return appError('workflow_connections_required', 'Choose a connected model provider.');
  }
  return connection._id;
}

type DraftCurrent = {
  modelId: Id<'integrations'> | null;
  model?: string;
  judgeModelId?: Id<'integrations'> | null;
  judgeModel?: string;
};

async function resolveDraftModels(
  ctx: Parameters<typeof automationConnectionFor>[0],
  workspaceId: Id<'workspaces'>,
  plan: WorkflowPlan,
  args: {
    modelId?: Id<'integrations'>;
    model?: string;
    judgeModelId?: Id<'integrations'> | null;
    judgeModel?: string;
  },
  current?: DraftCurrent,
) {
  const modelStep = plan.steps.find((step) => step.type === 'judge' || step.type === 'agent');
  const planModelConnectionId = modelStep ? (modelStep.connectionId as Id<'integrations'>) : null;
  const modelId =
    args.modelId !== undefined
      ? await requireModelConnection(ctx, workspaceId, args.modelId)
      : (planModelConnectionId ?? current?.modelId ?? null);
  let model = checkedDraftModel(args.model, 'generation');
  if (model === undefined && args.modelId === undefined) model = current?.model;
  if (model !== undefined && modelId === null) {
    return appError('invalid_workflow', 'Choose a generation provider before choosing a model.');
  }

  const judgeModelId =
    args.judgeModelId !== undefined
      ? args.judgeModelId
      : (planModelConnectionId ?? current?.judgeModelId ?? null);
  if (planModelConnectionId !== null && judgeModelId !== planModelConnectionId) {
    return appError(
      'invalid_workflow',
      'The plan runtime connection must match the selected runtime provider.',
    );
  }
  if (args.judgeModelId !== undefined && judgeModelId !== null) {
    await requireModelConnection(ctx, workspaceId, judgeModelId);
  }
  let judgeModel = checkedDraftModel(args.judgeModel, 'runtime');
  if (judgeModel === undefined && args.judgeModelId === undefined) judgeModel = current?.judgeModel;
  if (judgeModel !== undefined && judgeModelId === null) {
    return appError(
      'invalid_workflow',
      'Choose a runtime provider before choosing a runtime model.',
    );
  }
  return { modelId, model, judgeModelId, judgeModel };
}

function draftFieldsFor(
  plan: WorkflowPlan,
  prompt: string,
  connections: PlanConnections,
  embedId: Id<'embeds'> | null,
  selection: {
    modelId: Id<'integrations'> | null;
    model?: string;
    judgeModelId: Id<'integrations'> | null;
    judgeModel?: string;
  },
) {
  return {
    prompt,
    modelId: selection.modelId,
    ...(selection.model !== undefined ? { model: selection.model } : {}),
    judgeModelId: selection.judgeModelId,
    ...(selection.judgeModel !== undefined ? { judgeModel: selection.judgeModel } : {}),
    toolIds: connections.tools.map((tool) => tool.connectionId),
    plan,
    reviewedIssue: false,
    // `undefined` in a patch clears the optional; inserts strip it below.
    embedId: embedId ?? undefined,
  };
}

/** Create a named draft. The editor enables the returned revision using its fresh preview. */
export const createDraft = mutation({
  args: {
    expectedOrgId: v.string(),
    name: v.string(),
    prompt: v.optional(v.string()),
    modelId: v.optional(v.id('integrations')),
    model: v.optional(v.string()),
    judgeModelId: v.optional(v.union(v.id('integrations'), v.null())),
    judgeModel: v.optional(v.string()),
    plan: workflowPlanValidator,
    planDigest: v.optional(v.string()),
    embedId: v.optional(v.union(v.id('embeds'), v.null())),
  },
  returns: sessionAutomationSaved,
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return appError('workflow_not_configured', 'Workspace setup is incomplete.');
    const name = normalizeAutomationName(args.name);
    if (!name) {
      return appError('invalid_automation_name', 'Enter a name of 1 to 80 characters.');
    }
    const existing = await automationRowsFor(ctx, workspace._id);
    if (existing.length >= MAX_AUTOMATIONS_PER_WORKSPACE) {
      return appError(
        'automation_limit_reached',
        `This workspace already has ${MAX_AUTOMATIONS_PER_WORKSPACE} automations.`,
      );
    }
    const targetEmbedId =
      args.embedId === undefined || args.embedId === null
        ? null
        : await requireLiveTargetEmbed(ctx, workspace._id, args.embedId);
    const selection = await resolveDraftModels(ctx, workspace._id, args.plan, args);
    const gate = await gateWorkflowPlan(ctx, workspace._id, args.plan, selection.judgeModel);
    if (!gate.ok) return appError('invalid_workflow', gate.message);
    if (gate.value.writeIssue) return appError('invalid_workflow', gate.value.writeIssue);
    if (
      args.planDigest !== undefined &&
      args.planDigest !== (await workflowPlanDigest(gate.value.plan))
    ) {
      return appError('workflow_conflict', 'Regenerate the plan before saving.');
    }
    const gated = requireGatedPlan(gate, 'Regenerate the plan with live workspace connections.');
    const now = Date.now();
    const prompt = checkedPrompt(args.prompt, gated.plan);
    const draftFields = draftFieldsFor(
      gated.plan,
      prompt,
      gated.connections,
      targetEmbedId,
      selection,
    );
    const { embedId: draftEmbedId, ...insertFields } = draftFields;
    const id = await ctx.db.insert('sessionAutomations', {
      workspaceId: workspace._id,
      name,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      revision: 1,
      ...insertFields,
      ...(draftEmbedId !== undefined ? { embedId: draftEmbedId } : {}),
    });
    const targetLive = await embedTargetIsLive(ctx, workspace._id, targetEmbedId ?? undefined);
    const planPreview = targetLive
      ? await planPreviewFor(
          {
            orgId: tenant.orgId,
            workspaceId: workspace._id,
            automationId: id,
            revision: 1,
            embedId: targetEmbedId,
          },
          gated,
        )
      : null;
    return {
      id,
      name,
      status: 'draft' as const,
      revision: 1,
      ...(targetEmbedId !== null ? { embedId: targetEmbedId } : {}),
      plan: gated.plan,
      ...(planPreview ? { planPreview } : {}),
    };
  },
});

export const save = mutation({
  args: {
    expectedOrgId: v.string(),
    /** Optional only for the legacy unnamed singleton compatibility path. */
    automationId: v.optional(v.id('sessionAutomations')),
    name: v.optional(v.string()),
    prompt: v.optional(v.string()),
    modelId: v.optional(v.id('integrations')),
    model: v.optional(v.string()),
    judgeModelId: v.optional(v.union(v.id('integrations'), v.null())),
    judgeModel: v.optional(v.string()),
    revision: v.number(),
    plan: workflowPlanValidator,
    planDigest: v.optional(v.string()),
    embedId: v.optional(v.union(v.id('embeds'), v.null())),
  },
  returns: sessionAutomationSaved,
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return appError('workflow_not_configured', 'Workspace setup is incomplete.');
    const current = args.automationId
      ? await automationRowFor(ctx, workspace._id, args.automationId)
      : await legacyAutomationFor(ctx, workspace._id);
    if (args.automationId && !current) {
      return appError('automation_not_found', 'That automation no longer exists.');
    }
    if ((current?.revision ?? 0) !== args.revision) return conflict();
    const nextName =
      args.name === undefined
        ? automationDisplayName(current ?? { name: undefined })
        : normalizeAutomationName(args.name);
    if (args.name !== undefined && !nextName) {
      return appError('invalid_automation_name', 'Enter a name of 1 to 80 characters.');
    }
    if (!current) {
      const existing = await automationRowsFor(ctx, workspace._id);
      if (existing.length >= MAX_AUTOMATIONS_PER_WORKSPACE) {
        return appError(
          'automation_limit_reached',
          `This workspace already has ${MAX_AUTOMATIONS_PER_WORKSPACE} automations.`,
        );
      }
    }
    let targetEmbedId: Id<'embeds'> | null;
    if (args.embedId === undefined) {
      targetEmbedId = current?.embedId ?? null;
    } else if (args.embedId === null) {
      targetEmbedId = null;
    } else {
      targetEmbedId = await requireLiveTargetEmbed(ctx, workspace._id, args.embedId);
    }
    const selection = await resolveDraftModels(
      ctx,
      workspace._id,
      args.plan,
      args,
      current ?? undefined,
    );
    const gate = await gateWorkflowPlan(ctx, workspace._id, args.plan, selection.judgeModel);
    if (!gate.ok) return appError('invalid_workflow', gate.message);
    if (gate.value.writeIssue) return appError('invalid_workflow', gate.value.writeIssue);
    if (
      args.planDigest !== undefined &&
      args.planDigest !== (await workflowPlanDigest(gate.value.plan))
    ) {
      return appError('workflow_conflict', 'Regenerate the plan before saving.');
    }
    const gated = requireGatedPlan(gate, 'Regenerate the plan with live workspace connections.');
    const now = Date.now();
    const prompt = checkedPrompt(args.prompt, gated.plan);
    const draftFields = draftFieldsFor(
      gated.plan,
      prompt,
      gated.connections,
      targetEmbedId,
      selection,
    );
    let id: Id<'sessionAutomations'>;
    if (current) {
      id = current._id;
      await ctx.db.patch('sessionAutomations', current._id, {
        ...(args.name === undefined ? {} : { name: nextName as string }),
        updatedAt: now,
        revision: args.revision + 1,
        ...draftFields,
      });
    } else {
      // Legacy compatibility: an old caller with no automation id creates the
      // one unnamed singleton, never a named automation or an activation.
      const { embedId: draftEmbedId, ...insertFields } = draftFields;
      id = await ctx.db.insert('sessionAutomations', {
        workspaceId: workspace._id,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        revision: args.revision + 1,
        ...insertFields,
        ...(draftEmbedId !== undefined ? { embedId: draftEmbedId } : {}),
      });
    }
    const revision = args.revision + 1;
    const savedName =
      args.name === undefined
        ? automationDisplayName(current ?? { name: undefined })
        : (nextName as string);
    const targetLive = await embedTargetIsLive(ctx, workspace._id, targetEmbedId ?? undefined);
    const planPreview = targetLive
      ? await planPreviewFor(
          {
            orgId: tenant.orgId,
            workspaceId: workspace._id,
            automationId: id,
            revision,
            embedId: targetEmbedId,
          },
          gated,
        )
      : null;
    return {
      id,
      name: savedName,
      status: automationLifecycleStatus(
        { status: current?.status },
        current ? (await activationForAutomation(ctx, current)) !== null : false,
      ),
      revision,
      ...(targetEmbedId !== null ? { embedId: targetEmbedId } : {}),
      plan: gated.plan,
      ...(planPreview ? { planPreview } : {}),
    };
  },
});

export const enable = mutation({
  args: {
    expectedOrgId: v.string(),
    /** Optional only for the legacy unnamed singleton compatibility path. */
    automationId: v.optional(v.id('sessionAutomations')),
    revision: v.number(),
    expectedActiveRevision: v.union(v.number(), v.null()),
    approvalToken: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return conflict();
    const row = args.automationId
      ? await automationRowFor(ctx, workspace._id, args.automationId)
      : await legacyAutomationFor(ctx, workspace._id);
    if (!row || !row.plan || row.revision !== args.revision) return conflict();
    if (row.embedId !== undefined) {
      await requireLiveTargetEmbed(ctx, workspace._id, row.embedId);
    }
    const active = await activationForAutomation(ctx, row);
    if ((active?.revision ?? null) !== args.expectedActiveRevision) return conflict();
    if (!automationConfigured(tenant.orgId))
      return appError(
        'workflow_not_configured',
        'The isolated executor and processor must be configured.',
      );
    if (!active) {
      const activations = await ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', workspace._id))
        .take(MAX_ENABLED_AUTOMATIONS + 1);
      if (activations.length >= MAX_ENABLED_AUTOMATIONS) {
        return appError(
          'automation_limit_reached',
          `This workspace already has ${MAX_ENABLED_AUTOMATIONS} enabled automations.`,
        );
      }
    }
    const gated = requireGatedPlan(
      await gateWorkflowPlan(ctx, workspace._id, row.plan, row.judgeModel),
      'A selected connection changed. Regenerate and save the plan.',
    );
    if (!args.approvalToken)
      return appError(
        'workflow_conflict',
        'Reload and save the exact plan again before enabling it.',
      );
    const approval = await planApprovalInput(
      {
        orgId: tenant.orgId,
        workspaceId: workspace._id,
        automationId: row._id,
        revision: row.revision,
        embedId: row.embedId ?? null,
      },
      gated.plan,
      gated.connections,
    );
    if (!(await verifyWorkflowPlanApproval(args.approvalToken, approval))) return conflict();
    const modelStep = gated.plan.steps.find(
      (step) => step.type === 'judge' || step.type === 'agent',
    );
    if (active) await ctx.db.delete('sessionAutomationActivations', active._id);
    await ctx.db.insert('sessionAutomationActivations', {
      workspaceId: workspace._id,
      automationId: row._id,
      revision: row.revision,
      prompt:
        modelStep && (modelStep.type === 'judge' || modelStep.type === 'agent')
          ? modelStep.instruction
          : '',
      ...(row.embedId !== undefined ? { embedId: row.embedId } : {}),
      plan: gated.plan,
      planConnections: gated.connections.tools.map((tool) => ({
        connectionId: tool.connectionId,
        pin: tool.pin,
      })),
      ...(gated.connections.model ? { model: gated.connections.model.pin } : {}),
      tools: [],
      enabledAt: Date.now(),
    });
    await ctx.db.patch('sessionAutomations', row._id, { status: 'enabled', updatedAt: Date.now() });
    return null;
  },
});

export const pause = mutation({
  args: {
    expectedOrgId: v.string(),
    /** Optional only for the legacy unnamed singleton compatibility path. */
    automationId: v.optional(v.id('sessionAutomations')),
    expectedActiveRevision: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) return conflict();
    const row = args.automationId
      ? await automationRowFor(ctx, workspace._id, args.automationId)
      : await legacyAutomationFor(ctx, workspace._id);
    if (!row) {
      if (args.automationId) {
        return appError('automation_not_found', 'That automation no longer exists.');
      }
      return conflict();
    }
    const active = await activationForAutomation(ctx, row);
    if (!active || active.revision !== args.expectedActiveRevision) return conflict();
    await ctx.db.delete('sessionAutomationActivations', active._id);
    await ctx.db.patch('sessionAutomations', row._id, {
      status: 'paused',
      updatedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Permanently remove one automation, its active activation, and its run
 * history. Deleting the activation makes any queued or running execution
 * inactive, so the broker refuses further model or tool calls.
 */
export const remove = mutation({
  args: {
    expectedOrgId: v.string(),
    automationId: v.id('sessionAutomations'),
  },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (!workspace) {
      return appError('automation_not_found', 'That automation no longer exists.');
    }
    const row = await automationRowFor(ctx, workspace._id, args.automationId);
    if (!row) {
      return appError('automation_not_found', 'That automation no longer exists.');
    }

    const activations = await ctx.db
      .query('sessionAutomationActivations')
      .withIndex('by_automation', (q) => q.eq('automationId', row._id))
      .collect();
    if (row.name === undefined) {
      const legacy = await activationForAutomation(ctx, row);
      if (legacy && !activations.some((activation) => activation._id === legacy._id)) {
        activations.push(legacy);
      }
    }
    const activationIds = new Set(activations.map((activation) => activation._id as string));

    const runs = await ctx.db
      .query('sessionAutomationRuns')
      .withIndex('by_automation_created', (q) => q.eq('automationId', row._id))
      .collect();
    if (activationIds.size > 0 && row.name === undefined) {
      const workspaceRuns = await ctx.db
        .query('sessionAutomationRuns')
        .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspace._id))
        .collect();
      for (const run of workspaceRuns) {
        if (
          activationIds.has(run.activationId as string) &&
          !runs.some((candidate) => candidate._id === run._id)
        ) {
          runs.push(run);
        }
      }
    }

    for (const run of runs) await ctx.db.delete('sessionAutomationRuns', run._id);
    for (const activation of activations) {
      await ctx.db.delete('sessionAutomationActivations', activation._id);
    }
    await ctx.db.delete('sessionAutomations', row._id);
    return { removed: true };
  },
});

export const start = internalMutation({
  args: permitArgs,
  returns: v.union(
    v.null(),
    v.object({
      orgId: v.string(),
      sessionId: v.string(),
      plan: workflowPlanValidator,
      model: v.optional(automationConnection),
      tools: v.array(planConnectionArgs),
    }),
  ),
  handler: async (ctx, { runId, permitHash }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status !== 'queued') return null;
    const live = await liveAutomation(ctx, run);
    if (!live) {
      await ctx.db.patch('sessionAutomationRuns', runId, {
        status: 'stopped',
        outcome: { code: 'inactive' },
      });
      return null;
    }
    await ctx.db.patch('sessionAutomationRuns', runId, {
      status: 'running',
      permitHash,
      outcome: undefined,
      trace: undefined,
      pendingStepId: undefined,
    });
    return {
      orgId: live.orgId,
      sessionId: run.sessionId,
      plan: live.plan,
      ...(live.model ? { model: live.model } : {}),
      tools: live.tools,
    };
  },
});

export const grant = internalMutation({
  args: {
    ...permitArgs,
    tools: v.array(v.string()),
    modes: v.record(v.string(), automationToolAccess),
  },
  returns: v.boolean(),
  handler: async (ctx, { runId, permitHash, tools, modes }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (
      run?.status !== 'running' ||
      run.permitHash !== permitHash ||
      run.allowedTools !== undefined ||
      tools.length > 64
    )
      return false;
    const live = await liveAutomation(ctx, run);
    if (!live) return false;
    const expectedTools: Array<{ name: string; mode: 'read' | 'write' }> = [];
    for (const step of live.plan.steps) {
      if (step.type === 'mcp') {
        expectedTools.push({ name: workflowPlanToolName(step.id), mode: step.mode });
      } else if (step.type === 'agent') {
        step.tools.forEach((tool, index) => {
          expectedTools.push({ name: workflowAgentToolName(step.id, index), mode: tool.mode });
        });
      }
    }
    if (
      tools.length !== expectedTools.length ||
      new Set(tools).size !== tools.length ||
      expectedTools.some(
        (step) =>
          !tools.includes(step.name) ||
          modes[step.name] !== (step.mode === 'write' ? 'write' : 'read'),
      )
    )
      return false;
    await ctx.db.patch('sessionAutomationRuns', runId, { allowedTools: tools, toolModes: modes });
    return true;
  },
});

export const storeOAuthToken = internalMutation({
  args: { ...permitArgs, token: automationOAuthToken },
  returns: v.null(),
  handler: async (ctx, { runId, permitHash, token }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (
      run?.status !== 'running' ||
      run.permitHash !== permitHash ||
      !(await liveAutomation(ctx, run))
    )
      return null;
    const tokens = (run.oauthTokens ?? []).filter(
      (entry) => entry.connectionId !== token.connectionId,
    );
    tokens.push(token);
    await ctx.db.patch('sessionAutomationRuns', runId, { oauthTokens: tokens });
    return null;
  },
});

function expectedArgumentType(source: WorkflowArgumentSource): string {
  if (source.kind === 'literal') return typeof source.value;
  return 'string';
}

function agentToolReference(name: string): { stepId: string; index: number } | null {
  if (!name.startsWith('agent.')) return null;
  const parts = name.split('.');
  if (parts.length !== 3) return null;
  const [, stepId, rawIndex] = parts;
  if (!stepId || !rawIndex || !/^(?:0|[1-9][0-9]{0,2})$/.test(rawIndex)) return null;
  return { stepId, index: Number(rawIndex) };
}

export const brokerClaim = internalMutation({
  args: {
    ...permitArgs,
    op: v.union(
      v.literal('live'),
      v.literal('judge'),
      v.literal('agent'),
      v.literal('model'),
      v.literal('tool'),
    ),
    name: v.optional(v.string()),
    argKeys: v.optional(v.array(v.string())),
    argTypes: v.optional(v.array(v.object({ key: v.string(), type: v.string() }))),
  },
  returns: v.union(
    v.null(),
    v.object({
      orgId: v.string(),
      sessionId: v.string(),
      connection: v.optional(automationConnection),
      name: v.optional(v.string()),
      mode: v.optional(automationToolAccess),
      oauthToken: v.optional(automationOAuthToken),
      allowedTools: v.array(v.string()),
      agent: v.optional(
        v.object({
          stepId: v.string(),
          instruction: v.string(),
          tools: v.array(
            v.object({
              name: v.string(),
              toolName: v.string(),
              mode: v.union(v.literal('read'), v.literal('write')),
              connection: automationConnection,
              oauthToken: v.optional(automationOAuthToken),
            }),
          ),
        }),
      ),
      frameBindings: v.optional(
        v.array(
          v.object({
            name: v.string(),
            index: v.number(),
            part: v.union(v.literal('base64'), v.literal('sha256')),
          }),
        ),
      ),
    }),
  ),
  handler: async (ctx, { runId, permitHash, op, name, argKeys, argTypes }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (
      run?.status !== 'running' ||
      run.permitHash !== permitHash ||
      run.pendingTool ||
      !run.allowedTools
    )
      return null;
    const live = await liveAutomation(ctx, run);
    if (!live) return null;
    const { orgId } = live;
    const allowedTools = run.allowedTools;
    if (op === 'live') return { orgId, sessionId: run.sessionId, allowedTools };
    if (op === 'model') return null;
    if (op === 'judge') {
      if (!live.model || name || run.modelCalls >= MAX_AUTOMATION_MODEL_CALLS) return null;
      await ctx.db.patch('sessionAutomationRuns', runId, { modelCalls: run.modelCalls + 1 });
      return { orgId, sessionId: run.sessionId, allowedTools, connection: live.model };
    }
    if (op === 'agent') {
      const step = live.plan.steps.find(
        (entry): entry is WorkflowAgentStep => entry.type === 'agent' && entry.id === name,
      );
      if (!step || !live.model || run.modelCalls >= MAX_AUTOMATION_MODEL_CALLS) return null;
      const tools: Array<{
        name: string;
        toolName: string;
        mode: 'read' | 'write';
        connection: NonNullable<(typeof live.tools)[number]['connection']>;
        oauthToken?: NonNullable<typeof run.oauthTokens>[number];
      }> = [];
      for (const [index, binding] of step.tools.entries()) {
        const connection = live.tools.find(
          (entry) => (entry.connectionId as string) === binding.connectionId,
        );
        if (!connection) return null;
        const oauthToken = run.oauthTokens?.find(
          (entry) => entry.connectionId === connection.connectionId,
        );
        tools.push({
          name: workflowAgentToolName(step.id, index),
          toolName: binding.toolName,
          mode: binding.mode,
          connection: connection.connection,
          ...(oauthToken ? { oauthToken } : {}),
        });
      }
      await ctx.db.patch('sessionAutomationRuns', runId, { modelCalls: run.modelCalls + 1 });
      return {
        orgId,
        sessionId: run.sessionId,
        allowedTools,
        connection: live.model,
        agent: { stepId: step.id, instruction: step.instruction, tools },
      };
    }
    if (!name || !allowedTools.includes(name) || run.toolCalls >= MAX_AUTOMATION_CALLS) return null;
    const mode =
      run.toolModes && Object.hasOwn(run.toolModes, name) ? run.toolModes[name] : undefined;
    if (!mode) return null;

    let stepId: string;
    let actualToolName: string;
    let connectionId: string;
    let frameBindings: Array<{
      name: string;
      index: number;
      part: 'base64' | 'sha256';
    }> = [];
    const agentRef = agentToolReference(name);
    if (agentRef) {
      const step = live.plan.steps.find(
        (entry): entry is WorkflowAgentStep =>
          entry.type === 'agent' && entry.id === agentRef.stepId,
      );
      const binding = step?.tools[agentRef.index];
      if (!step || !binding || binding.mode !== mode) return null;
      if (!Array.isArray(argKeys)) return null;
      stepId = step.id;
      actualToolName = binding.toolName;
      connectionId = binding.connectionId;
    } else {
      stepId = name.startsWith('step.') ? name.slice('step.'.length) : '';
      const step = live.plan.steps.find((entry) => entry.id === stepId);
      if (!step || step.type !== 'mcp') return null;
      if ((step.mode === 'write' ? 'write' : 'read') !== mode) return null;
      if (
        !Array.isArray(argKeys) ||
        argKeys.length !== step.arguments.length ||
        new Set(argKeys).size !== argKeys.length ||
        !step.arguments.every((binding) => argKeys.includes(binding.name))
      )
        return null;
      if (argTypes) {
        const types = new Map(argTypes.map((entry) => [entry.key, entry.type]));
        if (
          types.size !== step.arguments.length ||
          !step.arguments.every(
            (binding) => types.get(binding.name) === expectedArgumentType(binding.source),
          )
        )
          return null;
      }
      actualToolName = step.toolName;
      connectionId = step.connectionId;
      frameBindings = step.arguments.flatMap((binding) =>
        binding.source.kind === 'session_frame' && binding.source.part !== 'filename'
          ? [{ name: binding.name, index: binding.source.index, part: binding.source.part }]
          : [],
      );
    }

    const tool = live.tools.find((entry) => (entry.connectionId as string) === connectionId);
    if (!tool) return null;
    if (mode === 'write') {
      const target = mcpTargetFor(tool.connection.providerId, tool.connection.config);
      if (!target || (target.tools === null && !mcpPermissionAllows(target.permission, 'write')))
        return null;
      if (run.claimedWriteNodes?.includes(name)) return null;
      const written =
        run.writeCounts?.find((entry) => entry.connectionId === tool.connectionId)?.count ?? 0;
      if (target.tools !== null && written >= CATALOG_WRITES_PER_CONNECTION_PER_RUN) return null;
    }
    await ctx.db.patch('sessionAutomationRuns', runId, {
      toolCalls: run.toolCalls + 1,
      pendingTool: pendingWrite(mode) ? 'write' : 'read',
      pendingConnectionId: pendingWrite(mode) ? tool.connectionId : undefined,
      pendingStepId: stepId,
      ...(mode === 'write' ? { claimedWriteNodes: [...(run.claimedWriteNodes ?? []), name] } : {}),
    });
    return {
      orgId,
      sessionId: run.sessionId,
      allowedTools,
      connection: tool.connection,
      name: actualToolName,
      mode,
      oauthToken: run.oauthTokens?.find((entry) => entry.connectionId === tool.connectionId),
      ...(frameBindings.length > 0 ? { frameBindings } : {}),
    };
  },
});

export const brokerToolFinished = internalMutation({
  args: { ...permitArgs, uncertain: v.boolean(), succeeded: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { runId, permitHash, uncertain, succeeded }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status !== 'running' || run.permitHash !== permitHash || !run.pendingTool) return null;
    if (!pendingWrite(run.pendingTool)) {
      await ctx.db.patch('sessionAutomationRuns', runId, {
        pendingTool: undefined,
        pendingConnectionId: undefined,
        pendingStepId: undefined,
      });
      return null;
    }
    if (uncertain || !succeeded || !run.pendingConnectionId) {
      const toolUncertain = uncertain || !run.pendingConnectionId;
      await ctx.db.patch('sessionAutomationRuns', runId, {
        status: toolUncertain ? 'uncertain' : 'failed',
        outcome: {
          code: toolUncertain ? 'tool_uncertain' : 'tool_failed',
          ...(run.pendingStepId ? { stepId: run.pendingStepId } : {}),
        },
        permitHash: undefined,
        allowedTools: undefined,
        toolModes: undefined,
        oauthTokens: undefined,
        pendingTool: undefined,
        pendingConnectionId: undefined,
        pendingStepId: undefined,
      });
      return null;
    }
    const counts = [...(run.writeCounts ?? [])];
    const index = counts.findIndex((entry) => entry.connectionId === run.pendingConnectionId);
    if (index >= 0) {
      const current = counts[index]!;
      counts[index] = { ...current, count: current.count + 1 };
    } else {
      counts.push({ connectionId: run.pendingConnectionId, count: 1 });
    }
    await ctx.db.patch('sessionAutomationRuns', runId, {
      writeCounts: counts,
      pendingTool: undefined,
      pendingConnectionId: undefined,
      pendingStepId: undefined,
    });
    return null;
  },
});

/** Discovery can involve several requests; verify the claim again before sending the operation. */
export const brokerMaySendTool = internalMutation({
  args: permitArgs,
  returns: v.boolean(),
  handler: async (ctx, { runId, permitHash }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    return (
      !!run?.pendingTool &&
      run.status === 'running' &&
      run.permitHash === permitHash &&
      !!(await liveAutomation(ctx, run))
    );
  },
});

export const recordTrace = internalMutation({
  args: { ...permitArgs, entry: automationRunTraceEntry },
  returns: v.null(),
  handler: async (ctx, { runId, permitHash, entry }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status !== 'running' || run.permitHash !== permitHash) return null;
    const normalized = normalizeAutomationRunTraceEntry(entry);
    if (!normalized) return null;
    const trace = [...(run.trace ?? []), normalized].slice(-AUTOMATION_RUN_TRACE_MAX);
    await ctx.db.patch('sessionAutomationRuns', runId, { trace });
    return null;
  },
});

export const finish = internalMutation({
  args: {
    ...permitArgs,
    status: v.union(
      v.literal('completed'),
      v.literal('failed'),
      v.literal('uncertain'),
      v.literal('stopped'),
      v.literal('skipped'),
    ),
    outcome: v.optional(automationRunOutcome),
  },
  returns: v.null(),
  handler: async (ctx, { runId, permitHash, status, outcome }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status !== 'running' || run.permitHash !== permitHash) return null;
    const pending = pendingWrite(run.pendingTool);
    const normalized = normalizeAutomationRunOutcome(outcome);
    const finalOutcome =
      normalized && pending && normalized.code === 'tool_failed'
        ? { ...normalized, code: 'tool_uncertain' as const }
        : normalized;
    await ctx.db.patch('sessionAutomationRuns', runId, {
      status: pending ? 'uncertain' : status,
      ...(finalOutcome ? { outcome: finalOutcome } : {}),
      permitHash: undefined,
      allowedTools: undefined,
      toolModes: undefined,
      oauthTokens: undefined,
      pendingTool: undefined,
      pendingConnectionId: undefined,
      pendingStepId: undefined,
    });
    return null;
  },
});

export const interrupt = internalMutation({
  args: runArgs,
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status === 'queued' || run?.status === 'running') {
      const pending = pendingWrite(run.pendingTool);
      await ctx.db.patch('sessionAutomationRuns', runId, {
        status: pending ? 'uncertain' : 'failed',
        outcome: {
          code: pending ? 'tool_uncertain' : 'interrupted',
          ...(pending && run.pendingStepId ? { stepId: run.pendingStepId } : {}),
        },
        permitHash: undefined,
        allowedTools: undefined,
        toolModes: undefined,
        oauthTokens: undefined,
        pendingTool: undefined,
        pendingConnectionId: undefined,
        pendingStepId: undefined,
      });
    }
    return null;
  },
});

export const cleanupExpired = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    for (const table of ['workflowRuns', 'sessionAutomationRuns'] as const) {
      const expired = await ctx.db
        .query(table)
        .withIndex('by_expires', (q) => q.lte('expiresAt', now))
        .take(100);
      for (const run of expired) await ctx.db.delete(run._id);
    }
    return null;
  },
});
