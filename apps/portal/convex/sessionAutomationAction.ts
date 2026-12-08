import { v } from 'convex/values';
import { internal } from './_generated/api';
import { internalAction } from './_generated/server';
import {
  automationDigest,
  automationExecutorConfig,
  automationJson,
  automationObject,
  toolAlias,
} from './lib/automationExecutor';
import { MCP_OAUTH_PROVIDER_ID, openMcpForAutomation } from './lib/mcp';
import { mintMcpOAuthToken } from './lib/mcpOAuth';
import {
  encryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
} from './lib/integrationSecrets';
import { automationSecrets } from './lib/automationSecrets';
import { readWorkflowRecording } from './lib/workflowRecording';
import {
  WORKFLOW_PLAN_ACTION,
  signWorkflowPlanGrant,
  workflowPlanToolName,
} from './lib/workflowPlan';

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
          const secrets = await automationSecrets(connection, work.orgId);
          if (!secrets) return null;
          const oauth =
            connection.providerId === MCP_OAUTH_PROVIDER_ID
              ? await mintMcpOAuthToken({ config: connection.config, secrets, fetch })
              : null;
          if (oauth !== null && !oauth.ok) return null;
          if (oauth?.ok) {
            const key = await loadIntegrationSecretKey();
            if (!key) return null;
            const encrypted = await encryptIntegrationSecret(
              key,
              oauth.token,
              integrationSecretAad(connection.providerId, work.orgId),
            );
            await ctx.runMutation(internal.sessionAutomation.storeOAuthToken, {
              runId,
              permitHash,
              token: {
                connectionId: connection.id,
                keyVersion: encrypted.keyVersion,
                iv: encrypted.iv,
                ciphertext: encrypted.ciphertext,
                expiresAt: oauth.expiresAt,
              },
            });
          }
          const mcp = await openMcpForAutomation({
            providerId: connection.providerId,
            config: connection.config,
            secrets,
            fetch,
            ...(oauth?.ok ? { accessToken: oauth.token } : {}),
          });
          if (!mcp) return null;
          try {
            if (
              mcp.tools.some(({ name }) => name.length > 64) ||
              Object.values(secrets).some(
                (secret) => secret && JSON.stringify(mcp.tools).includes(secret),
              ) ||
              (oauth?.ok && JSON.stringify(mcp.tools).includes(oauth.token))
            )
              return null;
            return { index, connectionId: connection.id as string, tools: mcp.tools };
          } finally {
            await mcp.close?.();
          }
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
        if (new TextEncoder().encode(JSON.stringify(tool.inputSchema)).byteLength > 8_192)
          return null;
        if (step.mode === 'read' && tool.mode !== 'read') return null;
        if (step.mode === 'write' && tool.mode !== 'write') return null;
        const logical = workflowPlanToolName(step.id);
        grantTools.push({
          name: logical,
          alias: toolAlias(entry.index, tool.name),
          description: tool.description.slice(0, 500),
          inputSchema: tool.inputSchema,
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
