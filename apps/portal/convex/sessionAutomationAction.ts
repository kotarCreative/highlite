import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction } from './_generated/server';
import {
  automationDigest,
  automationExecutorConfig,
  automationJson,
  automationObject,
  toolAlias,
} from './automations/automationExecutor';
import { mcpPlanMode } from './integrations/mcp';
import { withMcpConnection } from './integrations/mcpConnection';
import { readWorkflowRecording } from './automations/workflowRecording';
import { runtimeToolInputSchema } from './automations/toolInputSchema';
import { normalizeAutomationRunOutcome } from './automations/runOutcome';
import type { AutomationRunOutcome } from './automations/runOutcome';
import {
  WORKFLOW_PLAN_ACTION,
  signWorkflowPlanGrant,
  workflowAgentToolName,
  workflowPlanToolName,
} from './automations/workflowPlan';

/** The existing `/run` URL is validated by the executor config; derive its sibling. */
export function automationActionsUrl(runUrl: string): string {
  return new URL('/actions/run', runUrl).toString();
}

type RunStatus = 'completed' | 'failed' | 'uncertain' | 'stopped' | 'skipped';

function actionStatus(value: unknown): RunStatus {
  const status = automationObject(value)?.status;
  if (
    status === 'completed' ||
    status === 'failed' ||
    status === 'uncertain' ||
    status === 'stopped' ||
    status === 'skipped'
  )
    return status;
  return 'failed';
}

function fallbackOutcome(status: RunStatus): AutomationRunOutcome {
  switch (status) {
    case 'completed':
    case 'skipped':
      return { code: 'stop' };
    case 'stopped':
      return { code: 'inactive' };
    case 'uncertain':
      return { code: 'invalid_outcome' };
    case 'failed':
      return { code: 'execution_failed' };
  }
}

function parsedOutcome(value: unknown, status: RunStatus): AutomationRunOutcome {
  const body = automationObject(value);
  if (!body || body.outcome === undefined) return fallbackOutcome(status);
  return normalizeAutomationRunOutcome(body.outcome) ?? { code: 'invalid_outcome' };
}

export const run = internalAction({
  args: { runId: v.id('sessionAutomationRuns') },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const permit = crypto.randomUUID();
    const permitHash = await automationDigest(permit);
    const work = await ctx.runMutation(internal.sessionAutomation.start, { runId, permitHash });
    if (!work) return null;
    let status: RunStatus = 'failed';
    let outcome: AutomationRunOutcome = { code: 'execution_failed' };
    try {
      const executor = automationExecutorConfig();
      if (!executor) {
        outcome = { code: 'executor_unavailable' };
        return null;
      }
      const recordingText = await readWorkflowRecording(
        work.orgId,
        work.sessionId,
        undefined,
        undefined,
        true,
      );
      if (recordingText === null) {
        outcome = { code: 'recording_unavailable' };
        return null;
      }
      // Empty input is a deterministic guard: no model turn, no tool call.
      if (recordingText.trim().length === 0) {
        status = 'skipped';
        outcome = { code: 'empty_input' };
        return null;
      }

      const discovered = await Promise.all(
        work.tools.map(async ({ connection }, index) => {
          const opened = await withMcpConnection(
            {
              connection,
              orgId: work.orgId,
              fetch,
              credentials: {
                kind: 'run',
                store: async (token) => {
                  await ctx.runMutation(internal.sessionAutomation.storeOAuthToken, {
                    runId,
                    permitHash,
                    token,
                  });
                },
              },
            },
            async (mcp) => {
              if (mcp.tools.some(({ name }) => name.length > 64) || mcp.leaksValue(mcp.tools)) {
                return null;
              }
              return { index, connectionId: connection.id as string, tools: mcp.tools };
            },
          );
          return opened.ok ? opened.value : null;
        }),
      );
      if (discovered.some((entry) => !entry)) {
        outcome = { code: 'connection_unavailable' };
        return null;
      }

      const grantTools: Array<{
        name: string;
        alias: string;
        description: string;
        inputSchema: Record<string, unknown>;
        readOnly: boolean;
      }> = [];
      const modes: Record<string, 'read' | 'write'> = {};
      for (const step of work.plan.steps) {
        if (step.type !== 'mcp') continue;
        const entry = discovered.find((candidate) => candidate?.connectionId === step.connectionId);
        if (!entry) {
          outcome = { code: 'connection_unavailable' };
          return null;
        }
        const tool = entry.tools.find((candidate) => candidate.name === step.toolName);
        if (!tool) {
          outcome = { code: 'connection_unavailable' };
          return null;
        }
        const runtimeSchema = runtimeToolInputSchema(tool.inputSchema);
        if (runtimeSchema === null) {
          outcome = { code: 'plan_unavailable' };
          return null;
        }
        if (step.mode !== mcpPlanMode(tool.mode)) {
          outcome = { code: 'plan_unavailable' };
          return null;
        }
        const logical = workflowPlanToolName(step.id);
        grantTools.push({
          name: logical,
          alias: toolAlias(entry.index, tool.name),
          description: tool.description.slice(0, 500),
          inputSchema: runtimeSchema.schema,
          readOnly: step.mode === 'read',
        });
        modes[logical] = step.mode === 'read' ? 'read' : 'write';
      }

      for (const step of work.plan.steps) {
        if (step.type !== 'agent') continue;
        for (const [index, binding] of step.tools.entries()) {
          const entry = discovered.find(
            (candidate) => candidate?.connectionId === binding.connectionId,
          );
          if (!entry) {
            outcome = { code: 'connection_unavailable' };
            return null;
          }
          const tool = entry.tools.find((candidate) => candidate.name === binding.toolName);
          if (!tool) {
            outcome = { code: 'connection_unavailable' };
            return null;
          }
          if (mcpPlanMode(tool.mode) !== binding.mode) {
            outcome = { code: 'plan_unavailable' };
            return null;
          }
          if (runtimeToolInputSchema(tool.inputSchema) === null) {
            outcome = { code: 'plan_unavailable' };
            return null;
          }
          const logical = workflowAgentToolName(step.id, index);
          modes[logical] = binding.mode === 'read' ? 'read' : 'write';
        }
      }

      if (
        !(await ctx.runMutation(internal.sessionAutomation.grant, {
          runId,
          permitHash,
          tools: [
            ...grantTools.map((tool) => tool.name),
            ...Object.keys(modes).filter((name) => !grantTools.some((tool) => tool.name === name)),
          ],
          modes,
        }))
      ) {
        status = 'stopped';
        outcome = { code: 'inactive' };
        return null;
      }

      const signed = await signWorkflowPlanGrant(executor.key, {
        runId,
        permit,
        input: recordingText,
        plan: work.plan,
        grant: { version: 1, tools: grantTools },
      });
      const body = JSON.stringify({
        runId,
        permit,
        mode: 'plan',
        actionId: WORKFLOW_PLAN_ACTION.id,
        actionVersion: WORKFLOW_PLAN_ACTION.version,
        input: recordingText,
        plan: work.plan,
        grant: { version: 1, tools: grantTools, ...signed },
      });
      if (new TextEncoder().encode(body).length > 524_288) {
        outcome = { code: 'plan_unavailable' };
        return null;
      }
      const response = await fetch(automationActionsUrl(executor.url), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(240_000),
        headers: { Authorization: `Bearer ${executor.key}`, 'Content-Type': 'application/json' },
        body,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        outcome = { code: 'executor_unavailable' };
        return null;
      }
      const parsed = automationObject(await automationJson(response, 1_024));
      if (!parsed) {
        outcome = { code: 'invalid_outcome' };
        return null;
      }
      status = actionStatus(parsed);
      outcome = parsedOutcome(parsed, status);
    } catch (error) {
      status = 'failed';
      outcome =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
          ? { code: 'executor_timeout' }
          : { code: 'executor_unavailable' };
      // Never log an envelope, upstream body, or credential, and never retry dispatch.
    } finally {
      await ctx.runMutation(internal.sessionAutomation.finish, {
        runId,
        permitHash,
        status,
        outcome,
      });
    }
    return null;
  },
});
