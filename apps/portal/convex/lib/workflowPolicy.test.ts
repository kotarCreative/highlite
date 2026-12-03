import type { GenericId as Id } from 'convex/values';
import { describe, expect, test } from 'vitest';

import { WORKFLOW_LIMITS, validateWorkflowGraph, workflowConnectionIds } from './workflowPolicy';
import type { WorkflowConnectionSummary, WorkflowGraph, WorkflowNode } from './workflowPolicy';

const AI_CONNECTION = 'integrations:ai' as Id<'integrations'>;
const JIRA_CONNECTION = 'integrations:jira' as Id<'integrations'>;
const OTHER_CONNECTION = 'integrations:other' as Id<'integrations'>;

const CONNECTIONS = new Map<string, WorkflowConnectionSummary>([
  [AI_CONNECTION, { providerId: 'openai', capabilities: ['text.generate'] }],
  [JIRA_CONNECTION, { providerId: 'jira', capabilities: [] }],
  [OTHER_CONNECTION, { providerId: 'anthropic', capabilities: ['text.generate'] }],
]);

function resolveConnection(id: Id<'integrations'>): WorkflowConnectionSummary | null {
  return CONNECTIONS.get(id) ?? null;
}

const POSITION = { x: 120, y: -40 };

function sessionNode(): WorkflowNode {
  return { id: 'session', position: POSITION };
}

function aiNode(connectionId: Id<'integrations'> | null = AI_CONNECTION): WorkflowNode {
  return {
    id: 'ai',
    position: { x: 240, y: 0 },
    connectionId,
    prompt: 'Summarize the problem.\nInclude reproduction steps.',
    outputSchema: '{"type":"object","properties":{"summary":{"type":"string"}}}',
  };
}

function jiraNode(connectionId: Id<'integrations'> | null = JIRA_CONNECTION): WorkflowNode {
  return {
    id: 'jira',
    position: { x: 360, y: 0 },
    connectionId,
    action: 'create_ticket',
    projectKey: 'EXAMPLE',
    issueType: 'Bug',
    summaryField: 'summary',
    descriptionField: 'description',
    issueKeyField: 'issueKey',
    transitionId: '',
  };
}

function completeGraph(): WorkflowGraph {
  return {
    name: 'Session to Jira',
    nodes: [sessionNode(), aiNode(), jiraNode()],
    edges: [
      { source: 'session', target: 'ai' },
      { source: 'ai', target: 'jira' },
    ],
  };
}

function expectInvalid(graph: unknown): string {
  const result = validateWorkflowGraph(graph, resolveConnection);
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.message;
}

describe('workflow graph policy', () => {
  test('accepts and normalizes a complete draft', () => {
    const graph = completeGraph();
    graph.name = `  ${graph.name}  `;
    const jira = graph.nodes.find((node) => node.id === 'jira');
    if (jira?.id !== 'jira') {
      throw new Error('Expected a Jira node');
    }
    jira.projectKey = '  EXAMPLE  ';
    jira.issueType = ' Bug ';

    const result = validateWorkflowGraph(graph, resolveConnection);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.name).toBe('Session to Jira');
    expect(result.value.nodes.find((node) => node.id === 'jira')).toMatchObject({
      projectKey: 'EXAMPLE',
      issueType: 'Bug',
    });
    const ai = result.value.nodes.find((node) => node.id === 'ai');
    expect(ai).toMatchObject({
      prompt: 'Summarize the problem.\nInclude reproduction steps.',
    });
  });

  test('allows an empty and an incomplete draft', () => {
    for (const graph of [
      { name: 'Untitled workflow', nodes: [], edges: [] },
      {
        name: 'Draft',
        nodes: [
          sessionNode(),
          aiNode(null),
          { ...jiraNode(null), action: 'change_status', projectKey: '' },
        ],
        edges: [],
      },
    ]) {
      const result = validateWorkflowGraph(graph, resolveConnection);
      expect(result.ok).toBe(true);
    }
  });

  test('rejects an invalid name', () => {
    expectInvalid({ ...completeGraph(), name: '' });
    expectInvalid({ ...completeGraph(), name: '   ' });
    expectInvalid({ ...completeGraph(), name: 'a'.repeat(WORKFLOW_LIMITS.name + 1) });
    expectInvalid({ ...completeGraph(), name: 'Bad\nname' });
  });

  test('rejects out-of-range prompt, schema, and field text', () => {
    const longPrompt = completeGraph();
    const promptNode = longPrompt.nodes.find((node) => node.id === 'ai');
    if (promptNode?.id === 'ai') {
      promptNode.prompt = 'a'.repeat(WORKFLOW_LIMITS.prompt + 1);
    }
    expectInvalid(longPrompt);

    const longSchema = completeGraph();
    const schemaNode = longSchema.nodes.find((node) => node.id === 'ai');
    if (schemaNode?.id === 'ai') {
      schemaNode.outputSchema = 'a'.repeat(WORKFLOW_LIMITS.schema + 1);
    }
    expectInvalid(longSchema);

    const longField = completeGraph();
    const fieldNode = longField.nodes.find((node) => node.id === 'jira');
    if (fieldNode?.id === 'jira') {
      fieldNode.projectKey = 'A'.repeat(WORKFLOW_LIMITS.field + 1);
    }
    expectInvalid(longField);

    const controlField = completeGraph();
    const controlNode = controlField.nodes.find((node) => node.id === 'jira');
    if (controlNode?.id === 'jira') {
      controlNode.issueType = 'Bug\nPriority';
    }
    expectInvalid(controlField);
  });

  test('rejects a position outside the canvas or a non-finite coordinate', () => {
    for (const position of [
      { x: WORKFLOW_LIMITS.position + 1, y: 0 },
      { x: 0, y: -WORKFLOW_LIMITS.position - 1 },
      { x: Number.POSITIVE_INFINITY, y: 0 },
      { x: 0, y: Number.NaN },
    ]) {
      expectInvalid({ name: 'Draft', nodes: [{ id: 'session', position }], edges: [] });
    }
  });

  test('rejects duplicate steps, duplicate links, and dangling links', () => {
    expectInvalid({
      name: 'Draft',
      nodes: [sessionNode(), sessionNode()],
      edges: [],
    });
    expectInvalid({
      name: 'Draft',
      nodes: [sessionNode(), aiNode()],
      edges: [
        { source: 'session', target: 'ai' },
        { source: 'session', target: 'ai' },
      ],
    });
    expectInvalid({
      name: 'Draft',
      nodes: [aiNode()],
      edges: [{ source: 'session', target: 'ai' }],
    });
  });

  test('rejects unsupported steps, links, actions, and extra fields', () => {
    expectInvalid({
      name: 'Draft',
      nodes: [{ id: 'email', position: POSITION }],
      edges: [],
    });
    expectInvalid({
      name: 'Draft',
      nodes: [sessionNode()],
      edges: [{ source: 'session', target: 'jira' }],
    });
    expectInvalid({
      name: 'Draft',
      nodes: [{ ...jiraNode(), action: 'delete_ticket' }],
      edges: [],
    });
    expectInvalid({
      name: 'Draft',
      nodes: [{ ...sessionNode(), prompt: 'not part of a session step' }],
      edges: [],
    });
    expectInvalid({
      name: 'Draft',
      nodes: [sessionNode()],
      edges: [],
      extra: true,
    });
  });

  test('requires a live connection of the right kind', () => {
    expect(
      validateWorkflowGraph({ name: 'Draft', nodes: [aiNode()], edges: [] }, () => null).ok,
    ).toBe(false);

    expectInvalid({ name: 'Draft', nodes: [aiNode(JIRA_CONNECTION)], edges: [] });
    expectInvalid({ name: 'Draft', nodes: [jiraNode(AI_CONNECTION)], edges: [] });
    expectInvalid({
      name: 'Draft',
      nodes: [aiNode('integrations:missing' as Id<'integrations'>)],
      edges: [],
    });
  });

  test('accepts either AI provider with text generation and a Jira connection', () => {
    expect(
      validateWorkflowGraph(
        { name: 'Draft', nodes: [aiNode(OTHER_CONNECTION)], edges: [] },
        resolveConnection,
      ).ok,
    ).toBe(true);
    expect(
      validateWorkflowGraph({ name: 'Draft', nodes: [jiraNode()], edges: [] }, resolveConnection)
        .ok,
    ).toBe(true);
  });

  test('collects unique connection ids in first-seen order', () => {
    const graph = completeGraph();
    const ai = graph.nodes.find((node) => node.id === 'ai');
    const jira = graph.nodes.find((node) => node.id === 'jira');
    if (ai?.id === 'ai') {
      ai.connectionId = OTHER_CONNECTION;
    }
    if (jira?.id === 'jira') {
      jira.connectionId = OTHER_CONNECTION;
    }
    expect(workflowConnectionIds(graph)).toEqual([OTHER_CONNECTION]);
  });
});
