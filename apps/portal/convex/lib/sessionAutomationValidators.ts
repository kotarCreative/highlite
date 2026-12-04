import { v } from 'convex/values';

export const automationDraftFields = {
  revision: v.number(),
  prompt: v.string(),
  modelId: v.union(v.id('integrations'), v.null()),
  toolIds: v.array(v.id('integrations')),
};
export const automationDraft = v.object(automationDraftFields);

export const automationConnectionPin = v.object({
  id: v.id('integrations'),
  updatedAt: v.number(),
  credentialIv: v.string(),
  // Exact reviewed MCP endpoint and reviewed tools/modes (never credentials).
  scope: v.string(),
});

export const automationConnection = v.object({
  id: v.id('integrations'),
  providerId: v.string(),
  config: v.record(v.string(), v.string()),
  secret: v.object({ keyVersion: v.string(), iv: v.string(), ciphertext: v.string() }),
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
export const automationRunResult = v.union(
  v.literal('completed'),
  v.literal('failed'),
  v.literal('uncertain'),
  v.literal('stopped'),
);
export const automationRunStatus = v.union(
  v.literal('queued'),
  v.literal('running'),
  automationRunResult,
);

export const automationOverview = v.object({
  configured: v.boolean(),
  draft: automationDraft,
  activeRevision: v.union(v.number(), v.null()),
  ready: v.boolean(),
  rateLimited: v.boolean(),
  runs: v.array(
    v.object({
      id: v.id('sessionAutomationRuns'),
      sessionId: v.string(),
      status: automationRunStatus,
      toolCalls: v.number(),
      createdAt: v.number(),
    }),
  ),
});
