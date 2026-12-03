import { v } from 'convex/values';
import type { Infer } from 'convex/values';

import type {
  WorkflowAiNode,
  WorkflowDraft,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowJiraNode,
  WorkflowNode,
  WorkflowPosition,
  WorkflowSessionNode,
} from './workflowPolicy';

/**
 * Runtime validators and the explicit DTO shape for the draft-only Workflow
 * Builder. `workflowPolicy.ts` owns the TypeScript contract and the semantic
 * rules; these validators are the Convex argument/return boundary and the
 * stored document shape.
 */

export const workflowPositionValidator = v.object({
  x: v.number(),
  y: v.number(),
});

export const workflowSessionNodeValidator = v.object({
  id: v.literal('session'),
  position: workflowPositionValidator,
});

export const workflowAiNodeValidator = v.object({
  id: v.literal('ai'),
  position: workflowPositionValidator,
  connectionId: v.union(v.id('integrations'), v.null()),
  prompt: v.string(),
  outputSchema: v.string(),
});

export const workflowJiraNodeValidator = v.object({
  id: v.literal('jira'),
  position: workflowPositionValidator,
  connectionId: v.union(v.id('integrations'), v.null()),
  action: v.union(v.literal('create_ticket'), v.literal('change_status')),
  projectKey: v.string(),
  issueType: v.string(),
  summaryField: v.string(),
  descriptionField: v.string(),
  issueKeyField: v.string(),
  transitionId: v.string(),
});

export const workflowNodeValidator = v.union(
  workflowSessionNodeValidator,
  workflowAiNodeValidator,
  workflowJiraNodeValidator,
);

export const workflowEdgeValidator = v.union(
  v.object({ source: v.literal('session'), target: v.literal('ai') }),
  v.object({ source: v.literal('ai'), target: v.literal('jira') }),
);

export const workflowGraphValidator = v.object({
  name: v.string(),
  nodes: v.array(workflowNodeValidator),
  edges: v.array(workflowEdgeValidator),
});

export const workflowDraftValidator = v.object({
  graph: v.union(workflowGraphValidator, v.null()),
  revision: v.number(),
});

// These compile-time checks fail if the runtime validators and the shared
// policy types drift apart. They have no runtime cost.
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
type _PositionContract = Assert<Equal<WorkflowPosition, Infer<typeof workflowPositionValidator>>>;
type _SessionNodeContract = Assert<
  Equal<WorkflowSessionNode, Infer<typeof workflowSessionNodeValidator>>
>;
type _AiNodeContract = Assert<Equal<WorkflowAiNode, Infer<typeof workflowAiNodeValidator>>>;
type _JiraNodeContract = Assert<Equal<WorkflowJiraNode, Infer<typeof workflowJiraNodeValidator>>>;
type _NodeContract = Assert<Equal<WorkflowNode, Infer<typeof workflowNodeValidator>>>;
type _EdgeContract = Assert<Equal<WorkflowEdge, Infer<typeof workflowEdgeValidator>>>;
type _GraphContract = Assert<Equal<WorkflowGraph, Infer<typeof workflowGraphValidator>>>;
type _DraftContract = Assert<Equal<WorkflowDraft, Infer<typeof workflowDraftValidator>>>;
