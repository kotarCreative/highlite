import { components, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { isIntegrationSecretStorageConfigured } from './integrationSecrets';
import { automationExecutorConfig } from './automationExecutor';
import { mcpTargetFor } from './mcp';
import { workflowRecordingConfig } from './workflowRecording';
import { findWorkspaceByOrgId } from './workspaces';
import { WORKFLOW_DISCLOSURE_VERSION } from './workflowDisclosure';

type ReadCtx = QueryCtx | MutationCtx;
type Activation = Doc<'sessionAutomationActivations'>;
type Pin = Activation['model'];

const AUTOMATION_DISCLOSURE = WORKFLOW_DISCLOSURE_VERSION;
export const MAX_AUTOMATION_PROMPT = 4_000;
export const MAX_MCP_CONNECTIONS = 5;
export const MAX_AUTOMATION_CALLS = 10;
export const AUTOMATION_RUN_LIMIT = 20;
export const AUTOMATION_DEADLINE_MS = 5 * 60 * 1_000;
const AUTOMATION_WINDOW_MS = 60 * 60 * 1_000;

export function automationConfigured(orgId: string) {
  return (
    !!automationExecutorConfig() &&
    !!workflowRecordingConfig(orgId) &&
    isIntegrationSecretStorageConfigured()
  );
}

export function automationDraftFor(ctx: ReadCtx, workspaceId: Id<'workspaces'>) {
  return ctx.db
    .query('sessionAutomations')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
    .unique();
}

export function automationActivationFor(ctx: ReadCtx, workspaceId: Id<'workspaces'>) {
  return ctx.db
    .query('sessionAutomationActivations')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
    .unique();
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
  if (target.tools === null)
    return JSON.stringify(['custom', target.url, target.permission, target.maxWrites]);
  const tools = target.tools.map(({ name, mode }) => `${mode}:${name}`).sort();
  return JSON.stringify([target.url, tools]);
}

export async function automationConnectionFor(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  id: Id<'integrations'>,
  kind: 'model' | 'tool',
  pin?: Pin,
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
  return {
    pin: { id, scope, updatedAt: integration.updatedAt, credentialIv: secret.iv },
    connection: {
      id,
      providerId: integration.providerId,
      config: integration.config,
      secret: { keyVersion: secret.keyVersion, iv: secret.iv, ciphertext: secret.ciphertext },
    },
  };
}

export async function automationConnections(ctx: ReadCtx, activation: Activation) {
  const { workspaceId, model, tools } = activation;
  const [modelConnection, ...toolConnections] = await Promise.all([
    automationConnectionFor(ctx, workspaceId, model.id, 'model', model),
    ...tools.map((tool) => automationConnectionFor(ctx, workspaceId, tool.id, 'tool', tool)),
  ]);
  if (!modelConnection || toolConnections.some((tool) => !tool)) return null;
  return {
    model: modelConnection.connection,
    tools: toolConnections.flatMap((tool) => (tool ? [tool.connection] : [])),
  };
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
    activation?.workspaceId !== run.workspaceId ||
    !workspace ||
    !capture ||
    capture.orgId !== workspace.orgId ||
    capture.sessionId !== run.sessionId ||
    capture.status !== 'processed' ||
    capture.workflowDisclosure !== AUTOMATION_DISCLOSURE ||
    capture.createdAt <= activation.enabledAt ||
    capture.expiresAt <= Date.now() ||
    !automationConfigured(workspace.orgId) ||
    !(await ctx.runQuery(components.betterAuth.tenant.organizationExists, {
      organizationId: workspace.orgId,
    }))
  )
    return null;
  const connections = await automationConnections(ctx, activation);
  return connections ? { activation, orgId: workspace.orgId, ...connections } : null;
}

export async function automationRateLimited(
  ctx: ReadCtx,
  workspaceId: Id<'workspaces'>,
  now: number,
) {
  const recent = await ctx.db
    .query('sessionAutomationRuns')
    .withIndex('by_workspace_created', (q) =>
      q.eq('workspaceId', workspaceId).gt('createdAt', now - AUTOMATION_WINDOW_MS),
    )
    .take(AUTOMATION_RUN_LIMIT);
  return recent.length >= AUTOMATION_RUN_LIMIT;
}

/** The authenticated processor's first terminal success is the only producer. */
export async function enqueueSessionAutomation(ctx: MutationCtx, capture: Doc<'captureUploads'>) {
  if (capture.workflowDisclosure !== AUTOMATION_DISCLOSURE || !automationConfigured(capture.orgId))
    return;
  const workspace = await findWorkspaceByOrgId(ctx, capture.orgId);
  if (!workspace) return;
  const activation = await automationActivationFor(ctx, workspace._id);
  const now = Date.now();
  if (
    !activation ||
    capture.createdAt <= activation.enabledAt ||
    (await automationRateLimited(ctx, workspace._id, now))
  )
    return;
  if (
    await ctx.db
      .query('sessionAutomationRuns')
      .withIndex('by_capture', (q) => q.eq('captureId', capture._id))
      .first()
  )
    return;
  const runId = await ctx.db.insert('sessionAutomationRuns', {
    workspaceId: workspace._id,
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
