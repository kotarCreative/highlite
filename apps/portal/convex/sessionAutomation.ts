import { v } from 'convex/values';
import { internalMutation, mutation, query } from './_generated/server';
import { appError } from './lib/errors';
import { toolAlias } from './lib/automationExecutor';
import { mcpTargetAllows, mcpTargetFor } from './lib/mcp';
import {
  AUTOMATION_RUN_LIMIT,
  MAX_AUTOMATION_CALLS,
  MAX_AUTOMATION_PROMPT,
  MAX_MCP_CONNECTIONS,
  automationActivationFor,
  automationConfigured,
  automationConnectionFor,
  automationConnections,
  automationDraftFor,
  automationRateLimited,
  liveAutomation,
} from './lib/sessionAutomation';
import {
  automationConnection,
  automationDraft,
  automationOAuthToken,
  automationOverview,
  automationRunResult,
  automationToolAccess,
} from './lib/sessionAutomationValidators';
import { requireAdminForExpectedOrg, requireAdminForExpectedOrgOrNull } from './lib/tenant';
import { ensureWorkspace, findWorkspaceByOrgId } from './lib/workspaces';

const empty = { revision: 0, prompt: '', modelId: null, toolIds: [] };
const runArgs = { runId: v.id('sessionAutomationRuns') };
const permitArgs = { ...runArgs, permitHash: v.string() };

function pendingWrite(mode: string | undefined): boolean {
  return mode === 'write' || mode === 'automatic';
}
const conflict = () => appError('workflow_conflict', 'Reload the saved automation and try again.');

export const overview = query({
  args: { expectedOrgId: v.string() },
  returns: v.union(v.null(), automationOverview),
  handler: async (ctx, { expectedOrgId }) => {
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
        runs: [],
      };
    const [row, active] = await Promise.all([
      automationDraftFor(ctx, workspace._id),
      automationActivationFor(ctx, workspace._id),
    ]);
    const draft = row
      ? { revision: row.revision, prompt: row.prompt, modelId: row.modelId, toolIds: row.toolIds }
      : empty;
    const ready = configured && active !== null && !!(await automationConnections(ctx, active));
    const now = Date.now();
    const runs = await ctx.db
      .query('sessionAutomationRuns')
      .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspace._id))
      .order('desc')
      .take(AUTOMATION_RUN_LIMIT);
    return {
      configured,
      draft,
      activeRevision: active?.revision ?? null,
      ready,
      rateLimited: await automationRateLimited(ctx, workspace._id, now),
      runs: runs
        .filter((run) => run.expiresAt > now)
        .map((run) => ({
          id: run._id,
          sessionId: run.sessionId,
          status: run.status,
          toolCalls: run.toolCalls,
          createdAt: run.createdAt,
        })),
    };
  },
});

export const save = mutation({
  args: {
    expectedOrgId: v.string(),
    revision: v.number(),
    prompt: v.string(),
    modelId: v.union(v.id('integrations'), v.null()),
    toolIds: v.array(v.id('integrations')),
  },
  returns: automationDraft,
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    const current = workspace && (await automationDraftFor(ctx, workspace._id));
    if (args.revision !== (current?.revision ?? 0)) return conflict();
    if (
      args.prompt.length > MAX_AUTOMATION_PROMPT ||
      args.toolIds.length > MAX_MCP_CONNECTIONS ||
      new Set(args.toolIds).size !== args.toolIds.length
    ) {
      return appError(
        'invalid_workflow',
        'Enter a shorter prompt and select at most five distinct MCP connections.',
      );
    }
    for (const [id, kind] of [
      ...args.toolIds.map((id) => [id, 'tool'] as const),
      ...(args.modelId ? [[args.modelId, 'model'] as const] : []),
    ]) {
      const connection = workspace ? await ctx.db.get('integrations', id) : null;
      if (
        !connection ||
        connection.workspaceId !== workspace?._id ||
        (kind === 'model'
          ? !['openai', 'anthropic'].includes(connection.providerId)
          : !mcpTargetFor(connection.providerId, connection.config))
      ) {
        return appError(
          'workflow_connections_required',
          'Select available connections from this workspace.',
        );
      }
    }
    const next = {
      revision: args.revision + 1,
      prompt: args.prompt.trim(),
      modelId: args.modelId,
      toolIds: args.toolIds,
    };
    if (current) await ctx.db.patch('sessionAutomations', current._id, next);
    else
      await ctx.db.insert('sessionAutomations', {
        workspaceId: workspace?._id ?? (await ensureWorkspace(ctx, tenant)),
        ...next,
      });
    return next;
  },
});

export const enable = mutation({
  args: {
    expectedOrgId: v.string(),
    revision: v.number(),
    expectedActiveRevision: v.union(v.number(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    const draft = workspace && (await automationDraftFor(ctx, workspace._id));
    if (!workspace || !draft || draft.revision !== args.revision) return conflict();
    const active = await automationActivationFor(ctx, workspace._id);
    if ((active?.revision ?? null) !== args.expectedActiveRevision) return conflict();
    if (!automationConfigured(tenant.orgId))
      return appError(
        'workflow_not_configured',
        'The isolated executor and processor must be configured.',
      );
    if (!draft.modelId || !draft.prompt.trim())
      return appError('invalid_workflow', 'Enter a prompt and choose a model connection.');
    const [model, ...tools] = await Promise.all([
      automationConnectionFor(ctx, workspace._id, draft.modelId, 'model'),
      ...draft.toolIds.map((id) => automationConnectionFor(ctx, workspace._id, id, 'tool')),
    ]);
    if (!model || tools.some((tool) => !tool))
      return appError('workflow_connections_required', 'Test all selected connections first.');
    if (active) await ctx.db.delete('sessionAutomationActivations', active._id);
    await ctx.db.insert('sessionAutomationActivations', {
      workspaceId: workspace._id,
      revision: draft.revision,
      prompt: draft.prompt,
      enabledAt: Date.now(),
      model: model.pin,
      tools: tools.flatMap((tool) => (tool ? [tool.pin] : [])),
    });
    return null;
  },
});

export const pause = mutation({
  args: { expectedOrgId: v.string(), expectedActiveRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    const active = workspace && (await automationActivationFor(ctx, workspace._id));
    if (!active || active.revision !== args.expectedActiveRevision) return conflict();
    await ctx.db.delete('sessionAutomationActivations', active._id);
    return null;
  },
});

export const start = internalMutation({
  args: permitArgs,
  returns: v.union(
    v.null(),
    v.object({
      orgId: v.string(),
      sessionId: v.string(),
      prompt: v.string(),
      model: automationConnection,
      tools: v.array(automationConnection),
    }),
  ),
  handler: async (ctx, { runId, permitHash }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status !== 'queued') return null;
    const live = await liveAutomation(ctx, run);
    if (!live) {
      await ctx.db.patch('sessionAutomationRuns', runId, { status: 'stopped' });
      return null;
    }
    await ctx.db.patch('sessionAutomationRuns', runId, { status: 'running', permitHash });
    return {
      orgId: live.orgId,
      sessionId: run.sessionId,
      prompt: live.activation.prompt,
      model: live.model,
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
      tools.length > 20 ||
      tools.some((name) => !Object.hasOwn(modes, name)) ||
      Object.keys(modes).length !== tools.length ||
      !(await liveAutomation(ctx, run))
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

export const brokerClaim = internalMutation({
  args: {
    ...permitArgs,
    op: v.union(v.literal('live'), v.literal('model'), v.literal('tool')),
    name: v.optional(v.string()),
  },
  returns: v.union(
    v.null(),
    v.object({
      orgId: v.string(),
      connection: v.optional(automationConnection),
      name: v.optional(v.string()),
      mode: v.optional(automationToolAccess),
      oauthToken: v.optional(automationOAuthToken),
      allowedTools: v.array(v.string()),
    }),
  ),
  handler: async (ctx, { runId, permitHash, op, name }) => {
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
    if (op === 'live') return { orgId, allowedTools };
    if (op === 'model') {
      if (run.modelCalls >= MAX_AUTOMATION_CALLS + 1) return null;
      await ctx.db.patch('sessionAutomationRuns', runId, { modelCalls: run.modelCalls + 1 });
      return { orgId, allowedTools, connection: live.model };
    }
    if (!name || !allowedTools.includes(name) || run.toolCalls >= MAX_AUTOMATION_CALLS) return null;
    const mode =
      run.toolModes && Object.hasOwn(run.toolModes, name) ? run.toolModes[name] : undefined;
    if (!mode) return null;
    const write = mode !== 'read';
    for (const [index, connection] of live.tools.entries()) {
      const target = mcpTargetFor(connection.providerId, connection.config);
      if (!target || !mcpTargetAllows(target, mode)) continue;
      let toolName: string;
      if (target.tools === null) {
        // Custom endpoint: decode the alias back to the listed tool name.
        const prefix = `mcp_${index}_`;
        if (!name.startsWith(prefix)) continue;
        toolName = name.slice(prefix.length);
        if (!toolName) continue;
      } else {
        const tool = target.tools.find((entry) => toolAlias(index, entry.name) === name);
        if (!tool) continue;
        toolName = tool.name;
        const toolMode = tool.mode === 'automatic' ? 'write' : 'read';
        if (toolMode !== mode) continue;
      }
      if (write) {
        const written =
          run.writeCounts?.find((entry) => entry.connectionId === connection.id)?.count ?? 0;
        if (written >= target.maxWrites) return null;
      }
      await ctx.db.patch('sessionAutomationRuns', runId, {
        toolCalls: run.toolCalls + 1,
        pendingTool: write ? 'write' : 'read',
        pendingConnectionId: write ? connection.id : undefined,
      });
      return {
        orgId,
        allowedTools,
        connection,
        name: toolName,
        mode,
        oauthToken: run.oauthTokens?.find((entry) => entry.connectionId === connection.id),
      };
    }
    return null;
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
      });
      return null;
    }
    if (uncertain || !succeeded || !run.pendingConnectionId) {
      await ctx.db.patch('sessionAutomationRuns', runId, {
        status: uncertain || !run.pendingConnectionId ? 'uncertain' : 'failed',
        permitHash: undefined,
        allowedTools: undefined,
        toolModes: undefined,
        oauthTokens: undefined,
        pendingTool: undefined,
        pendingConnectionId: undefined,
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

export const finish = internalMutation({
  args: { ...permitArgs, status: automationRunResult },
  returns: v.null(),
  handler: async (ctx, { runId, permitHash, status }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status === 'running' && run.permitHash === permitHash)
      await ctx.db.patch('sessionAutomationRuns', runId, {
        status: pendingWrite(run.pendingTool) ? 'uncertain' : status,
        permitHash: undefined,
        allowedTools: undefined,
        toolModes: undefined,
        oauthTokens: undefined,
        pendingTool: undefined,
        pendingConnectionId: undefined,
      });
    return null;
  },
});

export const interrupt = internalMutation({
  args: runArgs,
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get('sessionAutomationRuns', runId);
    if (run?.status === 'queued' || run?.status === 'running')
      await ctx.db.patch('sessionAutomationRuns', runId, {
        status: pendingWrite(run.pendingTool) ? 'uncertain' : 'failed',
        permitHash: undefined,
        allowedTools: undefined,
        toolModes: undefined,
        oauthTokens: undefined,
        pendingTool: undefined,
        pendingConnectionId: undefined,
      });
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
