import { components, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { isIntegrationSecretStorageConfigured } from '../integrations/integrationSecrets';
import { automationExecutorConfig } from './automationExecutor';
import { mcpTargetFor } from '../integrations/mcp';
import { workflowRecordingConfig } from './workflowRecording';
import { normalizeWorkflowModelId } from './workflowAuthoring';
import { findWorkspaceByOrgId } from '../lib/workspaces';
import {
  MODEL_AUTOMATION_DISCLOSURE_VERSION,
  REVIEWED_ISSUE_DISCLOSURE_VERSION,
  SESSION_CONTEXT_DISCLOSURE_VERSION,
  workflowDisclosureAllows,
} from './workflowDisclosure';
import type { WorkflowDisclosureVersion } from './workflowDisclosure';

type ReadCtx = QueryCtx | MutationCtx;
type Activation = Doc<'sessionAutomationActivations'>;
type Automation = Doc<'sessionAutomations'>;
type Pin = Activation['model'];

export const MAX_AUTOMATION_PROMPT = 4_000;
export const MAX_MCP_CONNECTIONS = 5;
export const MAX_AUTOMATION_CALLS = 20;
export const MAX_AUTOMATION_MODEL_CALLS = 8;
export const AUTOMATION_RUN_LIMIT = 20;
export const AUTOMATION_DEADLINE_MS = 5 * 60 * 1_000;
const AUTOMATION_WINDOW_MS = 60 * 60 * 1_000;

/** Hard caps for the named-automation model. */
export const MAX_AUTOMATION_NAME = 80;
export const MAX_AUTOMATIONS_PER_WORKSPACE = 20;
/** Enabled automations that may fan out for one processed capture. */
export const MAX_ENABLED_AUTOMATIONS = 5;
/** One processed capture dispatches to at most this many automations. */
export const MAX_AUTOMATION_FANOUT = 5;
/** Clear display name for the pre-multi-automation singleton row. */
export const DEFAULT_AUTOMATION_NAME = 'Untitled automation';

export type AutomationLifecycle = 'draft' | 'enabled' | 'paused';

/** Trim, bound, and reject control characters without rewriting admin text. */
export function normalizeAutomationName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_AUTOMATION_NAME) return null;
  for (const character of trimmed) {
    const code = character.codePointAt(0)!;
    if (code <= 0x1f || code === 0x7f) return null;
  }
  return trimmed;
}

/** A legacy unnamed singleton keeps a stable, clear display name. */
export function automationDisplayName(row: Pick<Automation, 'name'>): string {
  return (row.name && normalizeAutomationName(row.name)) || DEFAULT_AUTOMATION_NAME;
}

/** Status is enabled by a live activation; paused is a persisted past activation. */
export function automationLifecycleStatus(
  row: Pick<Automation, 'status'>,
  hasActivation: boolean,
): AutomationLifecycle {
  if (hasActivation) return 'enabled';
  return row.status === 'paused' || row.status === 'enabled' ? 'paused' : 'draft';
}

/** Legacy activations are model-driven; only the explicit flag changes mode. */
export function isReviewedIssueActivation(activation: Pick<Activation, 'reviewedIssue'>): boolean {
  return activation.reviewedIssue === true;
}

/** A generic plan activation always carries its canonical plan. */
export function isWorkflowPlanActivation(
  activation: Pick<Activation, 'plan'>,
): activation is Pick<Activation, 'plan'> & { plan: NonNullable<Activation['plan']> } {
  return activation.plan !== undefined;
}

export function automationDisclosureRequirement(
  activation: Pick<Activation, 'reviewedIssue' | 'plan'>,
): WorkflowDisclosureVersion {
  if (activation.plan) {
    const modelSteps = activation.plan.steps.some(
      (step) => step.type === 'judge' || step.type === 'agent',
    );
    if (modelSteps) return SESSION_CONTEXT_DISCLOSURE_VERSION;
    const writes = activation.plan.steps.some(
      (step) => step.type === 'mcp' && step.mode === 'write',
    );
    return writes ? REVIEWED_ISSUE_DISCLOSURE_VERSION : MODEL_AUTOMATION_DISCLOSURE_VERSION;
  }
  return isReviewedIssueActivation(activation)
    ? REVIEWED_ISSUE_DISCLOSURE_VERSION
    : MODEL_AUTOMATION_DISCLOSURE_VERSION;
}

export function automationDisclosureAllows(
  marker: Doc<'captureUploads'>['workflowDisclosure'],
  activation: Pick<Activation, 'reviewedIssue' | 'plan'>,
): boolean {
  return workflowDisclosureAllows(marker, automationDisclosureRequirement(activation));
}

export function automationConfigured(orgId: string) {
  return (
    !!automationExecutorConfig() &&
    !!workflowRecordingConfig(orgId) &&
    isIntegrationSecretStorageConfigured()
  );
}

/** Bounded list of this workspace's automations. */
export function automationRowsFor(ctx: ReadCtx, workspaceId: Id<'workspaces'>) {
  return ctx.db
    .query('sessionAutomations')
    .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspaceId))
    .order('desc')
    .take(MAX_AUTOMATIONS_PER_WORKSPACE);
}

export async function automationRowFor(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  automationId: Id<'sessionAutomations'>,
) {
  const row = await ctx.db.get('sessionAutomations', automationId);
  return row?.workspaceId === workspaceId ? row : null;
}

/**
 * Resolve the single activation for one automation.
 *
 * New activations carry `automationId`. A pre-multi-automation activation has
 * none; it is accepted only for the workspace's one unnamed legacy row, so an
 * unnamed singleton keeps working without converting, replaying, or activating
 * anything implicitly. Named automations never inherit a workspace-wide row.
 */
export async function activationForAutomation(
  ctx: ReadCtx,
  automation: Pick<Automation, '_id' | 'workspaceId' | 'name'>,
): Promise<Activation | null> {
  const direct = await ctx.db
    .query('sessionAutomationActivations')
    .withIndex('by_automation', (q) => q.eq('automationId', automation._id))
    .first();
  if (direct) return direct.workspaceId === automation.workspaceId ? direct : null;
  if (automation.name !== undefined) return null;
  const rows = await ctx.db
    .query('sessionAutomations')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', automation.workspaceId))
    .take(2);
  if (rows.length !== 1) return null;
  const activations = await ctx.db
    .query('sessionAutomationActivations')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', automation.workspaceId))
    .take(2);
  return activations.length === 1 ? activations[0] : null;
}

/**
 * Resolve the named automation that owns one activation. Legacy activations
 * are bound only to the one unnamed singleton row for the same workspace.
 */
export async function automationForActivation(
  ctx: ReadCtx,
  activation: Pick<Activation, 'workspaceId' | 'automationId'>,
): Promise<Automation | null> {
  if (activation.automationId) {
    const row = await ctx.db.get('sessionAutomations', activation.automationId);
    return row?.workspaceId === activation.workspaceId ? row : null;
  }
  const rows = await ctx.db
    .query('sessionAutomations')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', activation.workspaceId))
    .take(2);
  if (rows.length !== 1) return null;
  return rows[0].name === undefined ? rows[0] : null;
}

export async function automationActivationsFor(ctx: ReadCtx, workspaceId: Id<'workspaces'>) {
  return await ctx.db
    .query('sessionAutomationActivations')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
    .take(MAX_AUTOMATIONS_PER_WORKSPACE);
}

/** Most recent runs for one automation only; never a workspace-wide history. */
export function automationRunsFor(ctx: ReadCtx, automationId: Id<'sessionAutomations'>) {
  return ctx.db
    .query('sessionAutomationRuns')
    .withIndex('by_automation_created', (q) => q.eq('automationId', automationId))
    .order('desc')
    .take(AUTOMATION_RUN_LIMIT);
}

function connectionScope(
  providerId: string,
  config: Record<string, string>,
  kind: 'model' | 'tool',
) {
  if (kind === 'model')
    return providerId === 'openai' || providerId === 'anthropic' ? providerId : null;
  const target = mcpTargetFor(providerId, config);
  if (!target) return null;
  if (target.tools === null) {
    // Preserve existing approvals. This slot is historical pin data, not a write budget.
    const oldLimit = Number.parseInt(config.maxWrites ?? '', 10);
    const legacyPinValue = [1, 3, 5, 10].includes(oldLimit) ? oldLimit : 1;
    return JSON.stringify(['custom', target.url, target.permission, legacyPinValue]);
  }
  const tools = target.tools.map(({ name, mode }) => `${mode}:${name}`).sort();
  const issue = target.issueAction
    ? ['issue', target.issueAction.destination, target.issueAction.tool]
    : [];
  return JSON.stringify([target.url, tools, ...issue]);
}

export async function automationConnectionFor(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  id: Id<'integrations'>,
  kind: 'model' | 'tool',
  pin?: Pin,
  runtimeModel?: string,
) {
  const integration = await ctx.db.get('integrations', id);
  if (integration?.workspaceId !== workspaceId) return null;
  const scope = connectionScope(integration.providerId, integration.config, kind);
  if (
    !scope ||
    integration.state !== 'connected' ||
    (pin && (pin.scope !== scope || pin.updatedAt !== integration.updatedAt))
  )
    return null;
  const secret = await ctx.db
    .query('integrationSecrets')
    .withIndex('by_integration', (q) => q.eq('integrationId', id))
    .unique();
  if (
    secret?.workspaceId !== workspaceId ||
    secret.providerId !== integration.providerId ||
    (pin && pin.credentialIv !== secret.iv)
  )
    return null;

  let model: string | undefined;
  if (kind === 'model') {
    const fallback = integration.providerId === 'openai' ? 'gpt-4.1-mini' : 'claude-sonnet-4-5';
    const configured = integration.config.defaultModel?.trim();
    if (configured && !normalizeWorkflowModelId(configured)) return null;
    const requested =
      pin?.model !== undefined ? pin.model : runtimeModel !== undefined ? runtimeModel : configured;
    if (requested !== undefined) {
      const normalized = normalizeWorkflowModelId(requested);
      if (!normalized) return null;
      model = normalized;
    } else {
      model = fallback;
    }
  }

  return {
    pin: {
      id,
      scope,
      updatedAt: integration.updatedAt,
      credentialIv: secret.iv,
      ...(model !== undefined ? { model } : {}),
    },
    connection: {
      id,
      providerId: integration.providerId,
      config:
        model === undefined ? integration.config : { ...integration.config, defaultModel: model },
      secret: { keyVersion: secret.keyVersion, iv: secret.iv, ciphertext: secret.ciphertext },
    },
  };
}

export type ResolvedAutomationTool = {
  connectionId: Id<'integrations'>;
  connection: NonNullable<Awaited<ReturnType<typeof automationConnectionFor>>>['connection'];
};

export async function automationConnections(ctx: ReadCtx, activation: Activation) {
  if (activation.plan) {
    const plan = activation.plan;
    const pins = activation.planConnections ?? [];
    const [modelConnection, ...toolConnections] = await Promise.all([
      activation.model
        ? automationConnectionFor(
            ctx,
            activation.workspaceId,
            activation.model.id,
            'model',
            activation.model,
          )
        : Promise.resolve(null),
      ...pins.map(({ connectionId, pin }) =>
        automationConnectionFor(ctx, activation.workspaceId, connectionId, 'tool', pin),
      ),
    ]);
    if (toolConnections.some((tool) => !tool)) return null;
    const hasModel = plan.steps.some((step) => step.type === 'judge' || step.type === 'agent');
    if (hasModel && !modelConnection) return null;
    const tools: ResolvedAutomationTool[] = [];
    for (const [index, pin] of pins.entries()) {
      const resolved = toolConnections[index];
      if (resolved) tools.push({ connectionId: pin.connectionId, connection: resolved.connection });
    }
    const byId = new Map(tools.map((tool) => [tool.connectionId as string, tool]));
    for (const step of plan.steps) {
      if (step.type === 'mcp' && !byId.has(step.connectionId)) return null;
      if (step.type === 'agent' && step.tools.some((tool) => !byId.has(tool.connectionId))) {
        return null;
      }
    }
    return {
      plan,
      ...(modelConnection ? { model: modelConnection.connection } : {}),
      tools,
    };
  }
  // Retired legacy activations do not dispatch.
  return null;
}

export async function liveWorkspaceEmbed(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  embedId: Id<'embeds'>,
): Promise<Doc<'embeds'> | null> {
  const embed = await ctx.db.get('embeds', embedId);
  return embed !== null && embed.workspaceId === workspaceId ? embed : null;
}

/**
 * Match one activation target against a capture in the same live workspace.
 *
 * Legacy activations without a target stay workspace-wide. A targeted
 * activation only matches a capture carrying the exact same site id while that
 * site still exists in the workspace, and never matches a legacy capture.
 */
export async function automationTargetMatches(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  activation: Pick<Activation, 'embedId'>,
  capture: Pick<Doc<'captureUploads'>, 'embedId'>,
): Promise<boolean> {
  if (activation.embedId === undefined) return true;
  if (capture.embedId === undefined || capture.embedId !== activation.embedId) return false;
  return (await liveWorkspaceEmbed(ctx, workspaceId, activation.embedId)) !== null;
}

export async function liveAutomation(ctx: ReadCtx, run: Doc<'sessionAutomationRuns'>) {
  if (Date.now() >= run.expiresAt || Date.now() - run.createdAt >= AUTOMATION_DEADLINE_MS)
    return null;
  const [activation, workspace, capture] = await Promise.all([
    ctx.db.get('sessionAutomationActivations', run.activationId),
    ctx.db.get('workspaces', run.workspaceId),
    ctx.db.get('captureUploads', run.captureId),
  ]);
  if (
    !activation?.plan ||
    activation.workspaceId !== run.workspaceId ||
    !workspace ||
    !capture ||
    run.automationId === undefined ||
    capture.orgId !== workspace.orgId ||
    capture.sessionId !== run.sessionId ||
    capture.status !== 'processed' ||
    !automationDisclosureAllows(capture.workflowDisclosure, activation) ||
    capture.createdAt <= activation.enabledAt ||
    capture.expiresAt <= Date.now() ||
    !automationConfigured(workspace.orgId) ||
    !(await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
      organizationId: workspace.orgId,
    }))
  )
    return null;
  if (!(await automationTargetMatches(ctx, run.workspaceId, activation, capture))) return null;
  // The run, activation, and named automation must all identify the same owner.
  const automation = await automationForActivation(ctx, activation);
  if (!automation || automation._id !== run.automationId) return null;
  const connections = await automationConnections(ctx, activation);
  return connections ? { activation, automation, orgId: workspace.orgId, ...connections } : null;
}

/** Recent workspace-wide runs, bounded for the per-hour execution cap. */
export async function automationRecentRuns(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  now: number,
) {
  return await ctx.db
    .query('sessionAutomationRuns')
    .withIndex('by_workspace_created', (q) =>
      q.eq('workspaceId', workspaceId).gt('createdAt', now - AUTOMATION_WINDOW_MS),
    )
    .take(AUTOMATION_RUN_LIMIT);
}

export async function automationRateLimited(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  now: number,
) {
  return (await automationRecentRuns(ctx, workspaceId, now)).length >= AUTOMATION_RUN_LIMIT;
}

/**
 * The authenticated processor's first terminal success is the only producer.
 *
 * Every eligible enabled automation gets at most one run for this capture. The
 * workspace-wide hourly cap and a fixed per-capture fan-out bound the batch;
 * when capacity is exhausted the remaining automations are skipped, never
 * dispatched beyond the limit and never retried implicitly.
 */
export async function enqueueSessionAutomation(ctx: MutationCtx, capture: Doc<'captureUploads'>) {
  if (!automationConfigured(capture.orgId)) return;
  const workspace = await findWorkspaceByOrgId(ctx, capture.orgId);
  if (!workspace) return;
  const activations = await automationActivationsFor(ctx, workspace._id);
  const now = Date.now();
  const candidates: Array<{
    activation: Activation;
    automation: Automation;
    order: number;
  }> = [];
  for (const activation of activations) {
    if (
      !activation.plan ||
      !automationDisclosureAllows(capture.workflowDisclosure, activation) ||
      capture.createdAt <= activation.enabledAt
    )
      continue;
    if (!(await automationTargetMatches(ctx, workspace._id, activation, capture))) continue;
    const automation = await automationForActivation(ctx, activation);
    if (!automation) continue;
    const existing = await ctx.db
      .query('sessionAutomationRuns')
      .withIndex('by_capture_automation', (q) =>
        q.eq('captureId', capture._id).eq('automationId', automation._id),
      )
      .first();
    if (existing) continue;
    candidates.push({
      activation,
      automation,
      order: automation.createdAt ?? automation._creationTime,
    });
  }
  if (candidates.length === 0) return;
  const recent = await automationRecentRuns(ctx, workspace._id, now);
  const capacity = AUTOMATION_RUN_LIMIT - recent.length;
  if (capacity <= 0) return;
  candidates.sort((left, right) => left.order - right.order);
  const selected = candidates.slice(
    0,
    Math.min(capacity, MAX_AUTOMATION_FANOUT, MAX_ENABLED_AUTOMATIONS),
  );
  for (const { activation, automation } of selected) {
    const runId = await ctx.db.insert('sessionAutomationRuns', {
      workspaceId: workspace._id,
      automationId: automation._id,
      activationId: activation._id,
      captureId: capture._id,
      sessionId: capture.sessionId,
      status: 'queued',
      modelCalls: 0,
      toolCalls: 0,
      automaticAttempted: false,
      createdAt: now,
      expiresAt: capture.expiresAt,
    });
    await ctx.scheduler.runAfter(0, internal.sessionAutomationAction.run, { runId });
    await ctx.scheduler.runAfter(AUTOMATION_DEADLINE_MS, internal.sessionAutomation.interrupt, {
      runId,
    });
  }
}
