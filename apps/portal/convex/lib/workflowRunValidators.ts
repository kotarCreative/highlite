import { v } from 'convex/values';

export const outcomeStatus = v.union(
  v.literal('awaiting_approval'),
  v.literal('succeeded'),
  v.literal('failed'),
  v.literal('uncertain'),
  v.literal('cancelled'),
);

const runStatus = v.union(
  v.literal('queued'),
  v.literal('running'),
  v.literal('writing'),
  outcomeStatus,
);

export const connectionForExecutionValidator = v.object({
  providerId: v.string(),
  config: v.record(v.string(), v.string()),
  secret: v.object({ keyVersion: v.string(), iv: v.string(), ciphertext: v.string() }),
});

export const workflowFailure = v.union(
  v.literal('recording_unavailable'),
  v.literal('connection_unavailable'),
  v.literal('ai_failed'),
  v.literal('output_invalid'),
  v.literal('jira_rejected'),
  v.literal('interrupted'),
);

export const workflowRunFields = {
  sessionId: v.string(),
  revision: v.number(),
  action: v.union(v.literal('create_ticket'), v.literal('change_status')),
  status: runStatus,
  issueKey: v.optional(v.string()),
  transitionId: v.optional(v.string()),
  failure: v.optional(workflowFailure),
  createdAt: v.number(),
  updatedAt: v.number(),
  expiresAt: v.number(),
};

export const workflowRunsOverviewValidator = v.object({
  configured: v.boolean(),
  activation: v.union(
    v.null(),
    v.object({
      id: v.id('workflowActivations'),
      revision: v.number(),
      ready: v.boolean(),
      jiraSite: v.union(v.null(), v.string()),
    }),
  ),
  rateLimited: v.boolean(),
  runs: v.array(v.object({ id: v.id('workflowRuns'), ...workflowRunFields })),
});
