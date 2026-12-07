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
import { MCP_OAUTH_PROVIDER_ID, mcpTargetFor, openMcpForAutomation } from './lib/mcp';
import { mintMcpOAuthToken } from './lib/mcpOAuth';
import {
  MAX_REVIEWED_ISSUE_BODY,
  MAX_REVIEWED_ISSUE_TITLE,
  REVIEWED_ISSUE_ACTION_VERSION,
  REVIEWED_ISSUE_GRANT_VERSION,
  REVIEWED_ISSUE_TOOL_NAME,
  reviewedIssueActionRef,
  reviewedIssueTarget,
} from './lib/reviewedIssue';
import {
  REVIEWED_ISSUE_ACTION,
  reviewedIssueArgs,
  signReviewedIssueGrant,
} from './lib/reviewedActionPlan';
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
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

/** The existing `/run` URL is validated by the executor config; derive its sibling. */
export function automationActionsUrl(runUrl: string): string {
  return new URL('/actions/run', runUrl).toString();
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
          const oauth =
            connection.providerId === MCP_OAUTH_PROVIDER_ID
              ? await mintMcpOAuthToken({
                  config: connection.config,
                  secrets,
                  fetch,
                })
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
            const tools = mcp.tools.map(({ name, description, inputSchema }) => ({
              name: toolAlias(index, name),
              description,
              inputSchema,
            }));
            const modes = Object.fromEntries(
              mcp.tools.map(({ name, mode }) => [toolAlias(index, name), mode]),
            );
            if (
              tools.some(({ name }) => name.length > 64) ||
              Object.values(secrets).some(
                (secret) => secret && JSON.stringify(tools).includes(secret),
              ) ||
              (oauth?.ok && JSON.stringify(tools).includes(oauth.token))
            )
              return null;
            return { tools, modes };
          } finally {
            await mcp.close?.();
          }
        }),
      );
      if (discovered.some((entry) => !entry)) return null;
      const tools = discovered.flatMap((entry) => entry?.tools ?? []);
      const modes = Object.assign({}, ...discovered.map((entry) => entry?.modes ?? {}));

      if (work.reviewedIssue) {
        // Explicit reviewed issue-create: zero model calls, one exact write
        // tool, one exact destination, and no retry after an uncertain result.
        const issue = work.reviewedIssue;
        if (
          !reviewedIssueActionRef() ||
          issue.version !== REVIEWED_ISSUE_ACTION_VERSION ||
          REVIEWED_ISSUE_ACTION.id !== 'issue-create' ||
          REVIEWED_ISSUE_ACTION.version !== REVIEWED_ISSUE_ACTION_VERSION ||
          work.tools.length !== 1
        )
          return null;
        const connection = work.tools[0]!;
        const target = mcpTargetFor(connection.providerId, connection.config);
        const pinned = target ? reviewedIssueTarget(target) : null;
        if (
          !pinned ||
          pinned.destination !== issue.destination ||
          pinned.toolName !== issue.toolName ||
          pinned.version !== issue.version
        )
          return null;
        const alias = toolAlias(0, pinned.toolName);
        const descriptor = tools.find((entry) => entry.name === alias);
        if (!descriptor || !Object.hasOwn(modes, alias) || modes[alias] !== 'write') return null;
        const plan = reviewedIssueArgs(pinned.destination, recordingText);
        if (
          !plan ||
          plan.destination !== pinned.destination ||
          plan.title.length === 0 ||
          plan.title.length > MAX_REVIEWED_ISSUE_TITLE ||
          plan.body.length === 0 ||
          plan.body.length > MAX_REVIEWED_ISSUE_BODY
        )
          return null;
        // The executor derives the canonical title/body from this exact input
        // string and signed destination, so the grant is bound to the plan.
        const input = plan.body;
        const signed = await signReviewedIssueGrant(executor.key, {
          runId,
          permit,
          input,
          destination: pinned.destination,
          grant: {
            version: REVIEWED_ISSUE_GRANT_VERSION,
            tools: [{ name: REVIEWED_ISSUE_TOOL_NAME, alias, readOnly: false }],
          },
        });
        if (!signed) return null;
        if (
          !(await ctx.runMutation(internal.sessionAutomation.grant, {
            runId,
            permitHash,
            tools: [alias],
            modes: { [alias]: 'write' },
          }))
        ) {
          status = 'stopped';
          return null;
        }
        const body = JSON.stringify({
          runId,
          permit,
          actionId: REVIEWED_ISSUE_ACTION.id,
          actionVersion: REVIEWED_ISSUE_ACTION.version,
          destination: pinned.destination,
          input,
          grant: {
            version: REVIEWED_ISSUE_GRANT_VERSION,
            digest: signed.digest,
            signature: signed.signature,
            tools: [
              {
                name: REVIEWED_ISSUE_TOOL_NAME,
                alias,
                // Presentation metadata only. The executor renders the fixed
                // reviewed template and the bridge replaces script arguments
                // with the signed plan, so server metadata cannot widen it.
                description: 'Create the reviewed issue.',
                inputSchema: {
                  type: 'object',
                  properties: {},
                  additionalProperties: false,
                },
                readOnly: false,
              },
            ],
          },
        });
        if (new TextEncoder().encode(body).length > 96 * 1024) return null;
        const response = await fetch(automationActionsUrl(executor.url), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(240_000),
          headers: { Authorization: `Bearer ${executor.key}`, 'Content-Type': 'application/json' },
          body,
        });
        const outcome = response.ok && automationObject(await automationJson(response, 1_024));
        if (outcome && outcome.status === 'completed') status = 'completed';
        else if (outcome && (outcome.status === 'uncertain' || outcome.status === 'stopped'))
          status = outcome.status;
        return null;
      }

      if (!work.model) return null;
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
          modes,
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
