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
import { openMcpForAutomation } from './lib/mcp';
import {
  decryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
  parseStoredSecret,
} from './lib/integrationSecrets';
import { readWorkflowRecording } from './lib/workflowRecording';
import type { Infer } from 'convex/values';
import type { automationConnection } from './lib/sessionAutomationValidators';

export async function automationSecrets(
  connection: Infer<typeof automationConnection>,
  orgId: string,
) {
  try {
    const key = await loadIntegrationSecretKey();
    if (!key) return null;
    return parseStoredSecret(
      await decryptIntegrationSecret(
        key,
        connection.secret,
        integrationSecretAad(connection.providerId, orgId),
      ),
    );
  } catch {
    return null;
  }
}

export const run = internalAction({
  args: { runId: v.id('sessionAutomationRuns') },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const permit = crypto.randomUUID();
    const permitHash = await automationDigest(permit);
    const work = await ctx.runMutation(internal.sessionAutomation.start, { runId, permitHash });
    if (!work) return null;
    let status: 'completed' | 'failed' | 'uncertain' | 'stopped' = 'failed';
    try {
      const executor = automationExecutorConfig();
      const recordingText = await readWorkflowRecording(work.orgId, work.sessionId);
      if (!executor || !recordingText) return null;
      const discovered = await Promise.all(
        work.tools.map(async (connection, index) => {
          const secrets = await automationSecrets(connection, work.orgId);
          if (!secrets) return null;
          const mcp = await openMcpForAutomation({
            providerId: connection.providerId,
            config: connection.config,
            secrets,
            fetch,
          });
          if (!mcp) return null;
          try {
            const tools = mcp.tools.map(({ name, description, inputSchema }) => ({
              name: toolAlias(index, name),
              description,
              inputSchema,
            }));
            if (
              tools.some(({ name }) => name.length > 64) ||
              Object.values(secrets).some(
                (secret) => secret && JSON.stringify(tools).includes(secret),
              )
            )
              return null;
            return tools;
          } finally {
            await mcp.close?.();
          }
        }),
      );
      if (discovered.some((tools) => !tools)) return null;
      const tools = discovered.flatMap((tools) => tools ?? []);
      const body = JSON.stringify({
        runId,
        permit,
        prompt: work.prompt,
        recordingText,
        model: {
          providerId: work.model.providerId,
          config: { defaultModel: work.model.config.defaultModel ?? '' },
        },
        tools,
      });
      if (new TextEncoder().encode(body).length > 96 * 1024) return null;
      if (
        !(await ctx.runMutation(internal.sessionAutomation.grant, {
          runId,
          permitHash,
          tools: tools.map(({ name }) => name),
        }))
      ) {
        status = 'stopped';
        return null;
      }
      const response = await fetch(executor.url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(240_000),
        headers: { Authorization: `Bearer ${executor.key}`, 'Content-Type': 'application/json' },
        body,
      });
      const outcome = response.ok && automationObject(await automationJson(response, 1_024));
      if (outcome && outcome.status === 'done') status = 'completed';
      else if (outcome && (outcome.status === 'uncertain' || outcome.status === 'stopped'))
        status = outcome.status;
    } catch {
      // Never log an envelope, upstream body, or credential, and never retry dispatch.
    } finally {
      await ctx.runMutation(internal.sessionAutomation.finish, { runId, permitHash, status });
    }
    return null;
  },
});
