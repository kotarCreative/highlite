import { describe, expect, test } from 'vitest';
import type { GenericId as Id } from 'convex/values';

import type { WorkflowGraph } from './workflowPolicy';
import { JIRA_LIMITS, previewJira, readSchema, validateRunnableWorkflow } from './workflowOutput';

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    summary: { type: 'string' },
    description: { type: 'string' },
    issueKey: { type: 'string' },
    severity: { type: 'integer' },
  },
  required: ['summary', 'description'],
  additionalProperties: false,
});

const connection = (id: string) => id as Id<'integrations'>;

function runnableGraph(): WorkflowGraph {
  return {
    name: 'Session to Jira',
    nodes: [
      { id: 'session', position: { x: 0, y: 0 } },
      {
        id: 'ai',
        position: { x: 1, y: 0 },
        connectionId: connection('ai-connection'),
        prompt: 'Summarize the recorded problem.',
        outputSchema: SCHEMA,
      },
      {
        id: 'jira',
        position: { x: 2, y: 0 },
        connectionId: connection('jira-connection'),
        action: 'create_ticket',
        projectKey: 'EXAMPLE',
        issueType: 'Bug',
        summaryField: 'summary',
        descriptionField: 'description',
        issueKeyField: 'issueKey',
        transitionId: '31',
      },
    ],
    edges: [
      { source: 'session', target: 'ai' },
      { source: 'ai', target: 'jira' },
    ],
  };
}

function withJira(
  graph: WorkflowGraph,
  patch: Partial<Extract<WorkflowGraph['nodes'][number], { id: 'jira' }>>,
): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => (node.id === 'jira' ? { ...node, ...patch } : node)),
  };
}

describe('workflow runnability', () => {
  test('accepts a complete graph with non-null connection ids', () => {
    const result = validateRunnableWorkflow(runnableGraph());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.ai.prompt).toBe('Summarize the recorded problem.');
      expect(result.value.schema.fields.get('summary')).toBe('string');
    }
  });

  test('requires the complete connected pipeline', () => {
    const disconnected = { ...runnableGraph(), edges: [] };
    expect(validateRunnableWorkflow(disconnected)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Connect'),
    });
    const missingJira = runnableGraph();
    missingJira.nodes = missingJira.nodes.filter(({ id }) => id !== 'jira');
    expect(validateRunnableWorkflow(missingJira)).toMatchObject({ ok: false });
  });

  test('requires both connection ids but does not resolve them', () => {
    const graph = runnableGraph();
    graph.nodes = graph.nodes.map((node) =>
      node.id === 'ai' ? { ...node, connectionId: null } : node,
    );
    expect(validateRunnableWorkflow(graph)).toMatchObject({
      ok: false,
      message: expect.stringContaining('AI connection'),
    });

    const jiraMissing = runnableGraph();
    jiraMissing.nodes = jiraMissing.nodes.map((node) =>
      node.id === 'jira' ? { ...node, connectionId: null } : node,
    );
    expect(validateRunnableWorkflow(jiraMissing)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Jira connection'),
    });
  });

  test('requires a prompt and the supported flat schema', () => {
    const noPrompt = runnableGraph();
    noPrompt.nodes = noPrompt.nodes.map((node) =>
      node.id === 'ai' ? { ...node, prompt: '   ' } : node,
    );
    expect(validateRunnableWorkflow(noPrompt)).toMatchObject({
      ok: false,
      message: expect.stringContaining('prompt'),
    });

    const badSchema = runnableGraph();
    badSchema.nodes = badSchema.nodes.map((node) =>
      node.id === 'ai'
        ? {
            ...node,
            outputSchema:
              '{"type":"object","properties":{"summary":{"type":"string","minLength":2}}}',
          }
        : node,
    );
    expect(validateRunnableWorkflow(badSchema)).toMatchObject({ ok: false });
  });

  test('requires every Jira mapping to name a string property', () => {
    expect(
      validateRunnableWorkflow(withJira(runnableGraph(), { summaryField: 'severity' })),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Summary') });
    expect(validateRunnableWorkflow(withJira(runnableGraph(), { summaryField: '' }))).toMatchObject(
      {
        ok: false,
        message: expect.stringContaining('Summary'),
      },
    );
    expect(
      validateRunnableWorkflow(withJira(runnableGraph(), { descriptionField: 'severity' })),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Description') });

    expect(
      validateRunnableWorkflow(withJira(runnableGraph(), { descriptionField: '' })),
    ).toMatchObject({ ok: true });
  });

  test('validates the static change-status configuration', () => {
    const transition = withJira(runnableGraph(), {
      action: 'change_status',
      transitionId: '31',
    });
    expect(validateRunnableWorkflow(transition)).toMatchObject({ ok: true });

    expect(
      validateRunnableWorkflow(withJira(transition, { issueKeyField: 'severity' })),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Issue key') });
    expect(validateRunnableWorkflow(withJira(transition, { transitionId: 'x' }))).toMatchObject({
      ok: false,
      message: expect.stringContaining('transition'),
    });
    expect(
      validateRunnableWorkflow(
        withJira(transition, { transitionId: '1'.repeat(JIRA_LIMITS.transitionDigits + 1) }),
      ),
    ).toMatchObject({ ok: false });
  });
});

describe('bounded Jira output', () => {
  test('bounds the mapped description', () => {
    expect(
      previewJira(
        runnableGraph(),
        JSON.stringify({
          summary: 'Settings are not saved',
          description: 'x'.repeat(JIRA_LIMITS.description + 1),
        }),
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Description') });
  });

  test('bounds the issue key and transition identifier', () => {
    const transition = withJira(runnableGraph(), { action: 'change_status' });
    expect(
      previewJira(
        transition,
        JSON.stringify({
          summary: 'Settings are not saved',
          description: 'Reload.',
          issueKey: `${'A'.repeat(JIRA_LIMITS.issueKey)}-1`,
        }),
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Issue key') });
    expect(
      previewJira(
        withJira(transition, {
          transitionId: '1'.repeat(JIRA_LIMITS.transitionDigits + 1),
        }),
        JSON.stringify({
          summary: 'Settings are not saved',
          description: 'Reload.',
          issueKey: 'EXAMPLE-42',
        }),
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining('transition') });
    expect(
      previewJira(
        transition,
        JSON.stringify({
          summary: 'Settings are not saved',
          description: 'Reload.',
          issueKey: 'EXAMPLE-42',
        }),
      ),
    ).toEqual({
      ok: true,
      value: { action: 'Change status', issueKey: 'EXAMPLE-42', transitionId: '31' },
    });
  });

  test('keeps the existing ticket preview shape', () => {
    expect(
      previewJira(
        runnableGraph(),
        JSON.stringify({ summary: 'Settings are not saved', description: 'Reload.' }),
      ),
    ).toEqual({
      ok: true,
      value: {
        action: 'Create a new ticket',
        projectKey: 'EXAMPLE',
        issueType: 'Bug',
        summary: 'Settings are not saved',
        description: 'Reload.',
      },
    });
  });

  test('only accepts the supported schema subset', () => {
    expect(readSchema(SCHEMA)).toMatchObject({ ok: true });
    expect(
      readSchema(
        '{"type":"object","properties":{"summary":{"type":"string"}},"required":["other"]}',
      ),
    ).toMatchObject({ ok: false });
  });
});
