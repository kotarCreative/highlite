/**
 * Framework-free policy for the draft-only Workflow Builder canvas.
 *
 * The builder is a single, non-executing draft per workspace: it names a
 * pipeline of Session → AI → Jira steps and records which integration
 * connections those steps would use. Nothing here reads capture content,
 * decrypts a credential, calls a provider, or runs a workflow.
 *
 * This module owns the graph shape, the bounds, and the connection-kind rules
 * so the Convex handlers, the shared validators, and the tests agree. It has no
 * Convex, DOM, framework, or Node runtime imports; `Id` is a type-only import
 * that the browser also uses. Every function returns a typed result instead of
 * throwing, and no message echoes submitted text.
 */

import type { GenericId as Id } from 'convex/values';

/** Single owner of every Workflow Builder bound. */
export const WORKFLOW_LIMITS = {
  /** Canvas name length. */
  name: 80,
  /** AI prompt length. */
  prompt: 8_000,
  /** AI output JSON Schema length. */
  schema: 8_000,
  /** Single-line Jira mapping/identifier field length. */
  field: 80,
  /** Absolute canvas coordinate. */
  position: 10_000,
  /** The pipeline has at most three fixed steps. */
  nodes: 3,
  /** The pipeline has at most two fixed links. */
  edges: 2,
} as const;

/** The AI step requires a connection whose registry entry advertises this. */
export const WORKFLOW_AI_CAPABILITY = 'text.generate';
/** The Jira step requires the registry's Jira Cloud provider. */
export const WORKFLOW_JIRA_PROVIDER_ID = 'jira';

export type WorkflowNodeId = 'session' | 'ai' | 'jira';
export type WorkflowAction = 'create_ticket' | 'change_status';

export type WorkflowPosition = {
  x: number;
  y: number;
};

export type WorkflowSessionNode = {
  id: 'session';
  position: WorkflowPosition;
};

export type WorkflowAiNode = {
  id: 'ai';
  position: WorkflowPosition;
  /** A live workspace connection with `text.generate`, or null while incomplete. */
  connectionId: Id<'integrations'> | null;
  prompt: string;
  outputSchema: string;
};

export type WorkflowJiraNode = {
  id: 'jira';
  position: WorkflowPosition;
  /** A live workspace Jira connection, or null while incomplete. */
  connectionId: Id<'integrations'> | null;
  action: WorkflowAction;
  projectKey: string;
  issueType: string;
  summaryField: string;
  descriptionField: string;
  issueKeyField: string;
  transitionId: string;
};

export type WorkflowNode = WorkflowSessionNode | WorkflowAiNode | WorkflowJiraNode;

export type WorkflowSessionToAiEdge = { source: 'session'; target: 'ai' };
export type WorkflowAiToJiraEdge = { source: 'ai'; target: 'jira' };
export type WorkflowEdge = WorkflowSessionToAiEdge | WorkflowAiToJiraEdge;

export const WORKFLOW_LINKS: readonly WorkflowEdge[] = [
  { source: 'session', target: 'ai' },
  { source: 'ai', target: 'jira' },
];

export type WorkflowGraph = {
  name: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
};

/** The one draft DTO. `revision` 0 with a null graph means no saved draft. */
export type WorkflowDraft = {
  graph: WorkflowGraph | null;
  revision: number;
};

/**
 * What the graph policy needs to know about one selected connection.
 *
 * The handler resolves the id through the caller's workspace and the provider
 * registry; the policy never loads a document or a credential itself.
 */
export type WorkflowConnectionSummary = {
  providerId: string;
  capabilities: readonly string[];
};

export type WorkflowConnectionResolver = (
  id: Id<'integrations'>,
) => WorkflowConnectionSummary | null;

export type WorkflowPolicyErrorCode = 'invalid_workflow';

export type WorkflowPolicyResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkflowPolicyErrorCode; message: string };

type Failure = { ok: false; code: WorkflowPolicyErrorCode; message: string };

const ACTIONS = new Set<WorkflowAction>(['create_ticket', 'change_status']);

function failure(message: string): Failure {
  return { ok: false, code: 'invalid_workflow', message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

function hasDisallowedControlCharacters(value: string, multiline: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (multiline && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

type StringOptions = {
  label: string;
  max: number;
  required?: boolean;
  multiline?: boolean;
};

function readString(value: unknown, options: StringOptions): WorkflowPolicyResult<string> {
  if (typeof value !== 'string') {
    return failure(`${options.label} must be text.`);
  }
  const normalized = options.multiline ? value : value.trim();
  if (options.required === true && normalized.length === 0) {
    return failure(`Enter ${options.label}.`);
  }
  if (normalized.length > options.max) {
    return failure(`${options.label} must be at most ${options.max} characters.`);
  }
  if (hasDisallowedControlCharacters(normalized, options.multiline === true)) {
    return failure(`${options.label} contains unsupported characters.`);
  }
  return { ok: true, value: normalized };
}

function readPosition(value: unknown): WorkflowPolicyResult<WorkflowPosition> {
  if (!isRecord(value) || !hasOnlyKeys(value, ['x', 'y'])) {
    return failure('Each workflow step needs a canvas position.');
  }
  const { x, y } = value;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > WORKFLOW_LIMITS.position ||
    Math.abs(y) > WORKFLOW_LIMITS.position
  ) {
    return failure('Each workflow step needs a valid canvas position.');
  }
  return { ok: true, value: { x, y } };
}

function readConnectionId(value: unknown): WorkflowPolicyResult<Id<'integrations'> | null> {
  if (value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    return failure('Choose a current connection for each step.');
  }
  return { ok: true, value: value as Id<'integrations'> };
}

function readNode(value: unknown): WorkflowPolicyResult<WorkflowNode> {
  if (!isRecord(value)) {
    return failure('Each workflow step must be an object.');
  }

  if (value.id === 'session') {
    if (!hasOnlyKeys(value, ['id', 'position'])) {
      return failure('The Session step has an unsupported field.');
    }
    const position = readPosition(value.position);
    if (!position.ok) {
      return position;
    }
    return { ok: true, value: { id: 'session', position: position.value } };
  }

  if (value.id === 'ai') {
    if (!hasOnlyKeys(value, ['id', 'position', 'connectionId', 'prompt', 'outputSchema'])) {
      return failure('The AI step has an unsupported field.');
    }
    const position = readPosition(value.position);
    if (!position.ok) {
      return position;
    }
    const connectionId = readConnectionId(value.connectionId);
    if (!connectionId.ok) {
      return connectionId;
    }
    const prompt = readString(value.prompt, {
      label: 'the AI prompt',
      max: WORKFLOW_LIMITS.prompt,
      multiline: true,
    });
    if (!prompt.ok) {
      return prompt;
    }
    const outputSchema = readString(value.outputSchema, {
      label: 'the output schema',
      max: WORKFLOW_LIMITS.schema,
      multiline: true,
    });
    if (!outputSchema.ok) {
      return outputSchema;
    }
    return {
      ok: true,
      value: {
        id: 'ai',
        position: position.value,
        connectionId: connectionId.value,
        prompt: prompt.value,
        outputSchema: outputSchema.value,
      },
    };
  }

  if (value.id === 'jira') {
    if (
      !hasOnlyKeys(value, [
        'id',
        'position',
        'connectionId',
        'action',
        'projectKey',
        'issueType',
        'summaryField',
        'descriptionField',
        'issueKeyField',
        'transitionId',
      ])
    ) {
      return failure('The Jira step has an unsupported field.');
    }
    const position = readPosition(value.position);
    if (!position.ok) {
      return position;
    }
    const connectionId = readConnectionId(value.connectionId);
    if (!connectionId.ok) {
      return connectionId;
    }
    if (typeof value.action !== 'string' || !ACTIONS.has(value.action as WorkflowAction)) {
      return failure('Choose a supported Jira action.');
    }
    const projectKey = readString(value.projectKey, {
      label: 'the Jira project key',
      max: WORKFLOW_LIMITS.field,
    });
    if (!projectKey.ok) {
      return projectKey;
    }
    const issueType = readString(value.issueType, {
      label: 'the Jira issue type',
      max: WORKFLOW_LIMITS.field,
    });
    if (!issueType.ok) {
      return issueType;
    }
    const summaryField = readString(value.summaryField, {
      label: 'the Jira summary mapping',
      max: WORKFLOW_LIMITS.field,
    });
    if (!summaryField.ok) {
      return summaryField;
    }
    const descriptionField = readString(value.descriptionField, {
      label: 'the Jira description mapping',
      max: WORKFLOW_LIMITS.field,
    });
    if (!descriptionField.ok) {
      return descriptionField;
    }
    const issueKeyField = readString(value.issueKeyField, {
      label: 'the Jira issue key mapping',
      max: WORKFLOW_LIMITS.field,
    });
    if (!issueKeyField.ok) {
      return issueKeyField;
    }
    const transitionId = readString(value.transitionId, {
      label: 'the Jira transition ID',
      max: WORKFLOW_LIMITS.field,
    });
    if (!transitionId.ok) {
      return transitionId;
    }
    return {
      ok: true,
      value: {
        id: 'jira',
        position: position.value,
        connectionId: connectionId.value,
        action: value.action as WorkflowAction,
        projectKey: projectKey.value,
        issueType: issueType.value,
        summaryField: summaryField.value,
        descriptionField: descriptionField.value,
        issueKeyField: issueKeyField.value,
        transitionId: transitionId.value,
      },
    };
  }

  return failure('Each workflow step must be Session, AI, or Jira.');
}

function readEdge(value: unknown): WorkflowPolicyResult<WorkflowEdge> {
  if (!isRecord(value) || !hasOnlyKeys(value, ['source', 'target'])) {
    return failure('Each workflow link must connect two steps.');
  }
  const { source, target } = value;
  if (typeof source !== 'string' || typeof target !== 'string') {
    return failure('Each workflow link must connect two steps.');
  }
  const edge = WORKFLOW_LINKS.find((entry) => entry.source === source && entry.target === target);
  if (!edge) {
    return failure('Workflow links may only connect Session to AI or AI to Jira.');
  }
  return { ok: true, value: edge };
}

function readGraphConnections(
  nodes: WorkflowNode[],
  resolveConnection: WorkflowConnectionResolver,
): Failure | null {
  for (const node of nodes) {
    if (node.id === 'session' || node.connectionId === null) {
      continue;
    }
    const connection = resolveConnection(node.connectionId);
    // A missing, deleted, or foreign connection is deliberately the same
    // opaque validation failure: the draft can be repaired by clearing or
    // replacing the selection, and a mismatched tenant learns nothing.
    if (connection === null) {
      return failure('Choose a current connection for each step.');
    }
    if (node.id === 'ai') {
      if (!connection.capabilities.includes(WORKFLOW_AI_CAPABILITY)) {
        return failure('Choose an AI connection that supports text generation.');
      }
      continue;
    }
    if (connection.providerId !== WORKFLOW_JIRA_PROVIDER_ID) {
      return failure('Choose a Jira connection for the Jira step.');
    }
  }
  return null;
}

/**
 * Validate and normalize a draft graph.
 *
 * Incomplete drafts are allowed: steps and links may be absent, and a
 * connection, prompt, schema, or Jira field may be empty. A selected
 * connection must still be a live, workspace-owned connection of the right
 * kind, which the caller resolves before validation.
 */
export function validateWorkflowGraph(
  input: unknown,
  resolveConnection: WorkflowConnectionResolver,
): WorkflowPolicyResult<WorkflowGraph> {
  if (!isRecord(input) || !hasOnlyKeys(input, ['name', 'nodes', 'edges'])) {
    return failure('The workflow draft has an unsupported shape.');
  }

  const name = readString(input.name, {
    label: 'a workflow name',
    max: WORKFLOW_LIMITS.name,
    required: true,
  });
  if (!name.ok) {
    return name;
  }

  if (!Array.isArray(input.nodes)) {
    return failure('The workflow steps must be a list.');
  }
  if (input.nodes.length > WORKFLOW_LIMITS.nodes) {
    return failure(`A workflow draft can have at most ${WORKFLOW_LIMITS.nodes} steps.`);
  }

  const nodes: WorkflowNode[] = [];
  const nodeIds = new Set<WorkflowNodeId>();
  for (const rawNode of input.nodes) {
    const node = readNode(rawNode);
    if (!node.ok) {
      return node;
    }
    if (nodeIds.has(node.value.id)) {
      return failure('Each workflow step can only appear once.');
    }
    nodeIds.add(node.value.id);
    nodes.push(node.value);
  }

  if (!Array.isArray(input.edges)) {
    return failure('The workflow links must be a list.');
  }
  if (input.edges.length > WORKFLOW_LIMITS.edges) {
    return failure(`A workflow draft can have at most ${WORKFLOW_LIMITS.edges} links.`);
  }

  const edges: WorkflowEdge[] = [];
  const edgePairs = new Set<string>();
  for (const rawEdge of input.edges) {
    const edge = readEdge(rawEdge);
    if (!edge.ok) {
      return edge;
    }
    const pair = `${edge.value.source}>${edge.value.target}`;
    if (edgePairs.has(pair)) {
      return failure('Each workflow link can only appear once.');
    }
    if (!nodeIds.has(edge.value.source) || !nodeIds.has(edge.value.target)) {
      return failure('Each workflow link must reference steps in the draft.');
    }
    edgePairs.add(pair);
    edges.push(edge.value);
  }

  const connectionFailure = readGraphConnections(nodes, resolveConnection);
  if (connectionFailure !== null) {
    return connectionFailure;
  }

  return { ok: true, value: { name: name.value, nodes, edges } };
}

/** Unique non-null connection ids a graph would resolve, in first-seen order. */
export function workflowConnectionIds(graph: WorkflowGraph): Id<'integrations'>[] {
  // An oversized graph will fail policy validation; do not resolve any of its IDs first.
  if (graph.nodes.length > WORKFLOW_LIMITS.nodes) return [];
  const ids = new Set<Id<'integrations'>>();
  for (const node of graph.nodes) {
    if (node.id !== 'session' && node.connectionId !== null) {
      ids.add(node.connectionId);
    }
  }
  return [...ids];
}
