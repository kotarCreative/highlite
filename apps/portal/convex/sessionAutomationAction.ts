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
import {
  WORKFLOW_PLAN_ACTION,
  signWorkflowPlanGrant,
  workflowPlanToolName,
} from './automations/workflowPlan';

/** The existing `/run` URL is validated by the executor config; derive its sibling. */
export function automationActionsUrl(runUrl: string): string {
  return new URL('/actions/run', runUrl).toString();
}

function actionStatus(
  value: unknown,
): 'completed' | 'failed' | 'uncertain' | 'stopped' | 'skipped' {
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

export const run = internalAction({
  args: { runId: v.id('sessionAutomationRuns') },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const permit = crypto.randomUUID();
    const permitHash = await automationDigest(permit);
    const work = await ctx.runMutation(internal.sessionAutomation.start, { runId, permitHash });
    if (!work) return null;
    let status: 'completed' | 'failed' | 'uncertain' | 'stopped' | 'skipped' = 'failed';
    try {
      const executor = automationExecutorConfig();
      if (!executor) return null;
      const recordingText = await readWorkflowRecording(
        work.orgId,
        work.sessionId,
        undefined,
        undefined,
        true,
      );
      if (recordingText === null) return null;
      // Empty input is a deterministic guard: no model turn, no tool call.
      if (recordingText.trim().length === 0) {
        status = 'skipped';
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
      if (discovered.some((entry) => !entry)) return null;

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
        if (!entry) return null;
        const tool = entry.tools.find((candidate) => candidate.name === step.toolName);
        if (!tool) return null;
        const runtimeSchema = runtimeToolInputSchema(tool.inputSchema);
        if (runtimeSchema === null) return null;
        if (step.mode !== mcpPlanMode(tool.mode)) return null;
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

      if (
        !(await ctx.runMutation(internal.sessionAutomation.grant, {
          runId,
          permitHash,
          tools: grantTools.map((tool) => tool.name),
          modes,
        }))
      ) {
        status = 'stopped';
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
      if (new TextEncoder().encode(body).length > 524_288) return null;
      const response = await fetch(automationActionsUrl(executor.url), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(240_000),
        headers: { Authorization: `Bearer ${executor.key}`, 'Content-Type': 'application/json' },
        body,
      });
      const outcome = response.ok && automationObject(await automationJson(response, 1_024));
      status = actionStatus(outcome);
    } catch {
      // Never log an envelope, upstream body, or credential, and never retry dispatch.
    } finally {
      await ctx.runMutation(internal.sessionAutomation.finish, { runId, permitHash, status });
    }
    return null;
  },
});
