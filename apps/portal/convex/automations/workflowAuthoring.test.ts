import { describe, expect, it } from 'vitest';

import {
  authoringPayload,
  buildWorkflowPlanFromDraft,
  parseAuthoringDraft,
  readAuthoringSearch,
  searchAuthoringTools,
  validateAuthoringDraftTools,
} from './workflowAuthoring';
import { compileWorkflowPlanSource } from './workflowPlan';

const descriptors = [
  {
    connectionId: 'search-conn',
    connectionName: 'Search',
    toolName: 'search_records',
    description: 'Search records.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    },
    mode: 'read' as const,
  },
  {
    connectionId: 'docs-conn',
    connectionName: 'Docs',
    toolName: 'read_doc',
    description: 'Read a document.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
    mode: 'read' as const,
  },
  {
    connectionId: 'write-conn',
    connectionName: 'Tracker',
    toolName: 'create_record',
    description: 'Create a record.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' }, body: { type: 'string' } },
      required: ['title', 'body'],
      additionalProperties: false,
    },
    mode: 'write' as const,
  },
  {
    connectionId: 'write-conn',
    connectionName: 'Tracker',
    toolName: 'append_note',
    description: 'Append a note.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    mode: 'write' as const,
  },
  {
    connectionId: 'write-conn-2',
    connectionName: 'Second tracker',
    toolName: 'append_note',
    description: 'Append a note.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    mode: 'write' as const,
  },
];

describe('workflow authoring prompt', () => {
  it.each(['openai', 'anthropic'])(
    'grounds %s plans in eligible tools and outcomes',
    (provider) => {
      const prompt = 'Look up the recording reference in Search.';
      const payload = authoringPayload({
        provider,
        model: 'test-model',
        prompt,
        descriptors: descriptors.slice(0, 1),
        judgeAvailable: false,
      });
      const messages = payload?.messages as { role: string; content: string }[];
      const system = provider === 'anthropic' ? payload?.system : messages[0]?.content;
      expect(system).toContain('at least one relevant MCP step');
      expect(system).toContain('Every path must end at a stop');
      expect(system).toContain('A completed stop means the requested outcome was achieved');
      expect(system).toContain(
        'Do not invent tools, guess required values, add an unrelated MCP step',
      );
      expect(JSON.parse(messages.at(-1)!.content)).toEqual({
        prompt,
        judgeAvailable: false,
        connections: [
          {
            connectionId: 'search-conn',
            connectionName: 'Search',
          },
        ],
      });
    },
  );

  it('returns schemas only for matching eligible metadata', () => {
    const search = readAuthoringSearch('{"action":"search_tools","query":"search_records"}');
    expect(search).toBeTruthy();
    expect(searchAuthoringTools(descriptors, search!).matches).toEqual([descriptors[0]]);
    expect(readAuthoringSearch('{"action":"search_tools","query":"x","mode":"admin"}')).toBeNull();
  });
});

function draftWithJudge() {
  return {
    version: 1,
    start: 's0',
    reason: 'Two reads and two judgments with separate branches.',
    steps: [
      {
        id: 's0',
        type: 'mcp',
        connectionId: 'search-conn',
        toolName: 'search_records',
        arguments: [{ name: 'query', source: { kind: 'input' } }],
        next: 's1',
      },
      {
        id: 's1',
        type: 'mcp',
        connectionId: 'docs-conn',
        toolName: 'read_doc',
        arguments: [{ name: 'id', source: { kind: 'literal', value: 'doc-1' } }],
        next: 's2',
      },
      {
        id: 's2',
        type: 'judge',
        instruction: 'Is the search result reproducible?',
        contextStepId: 's0',
        next: 's3',
      },
      {
        id: 's3',
        type: 'condition',
        sourceStepId: 's2',
        path: 'decision',
        equals: true,
        trueNext: 's4',
        falseNext: 's6',
      },
      {
        id: 's4',
        type: 'judge',
        instruction: 'Does the document confirm the issue?',
        contextStepId: 's1',
        next: 's5',
      },
      {
        id: 's5',
        type: 'condition',
        sourceStepId: 's4',
        path: 'decision',
        equals: true,
        trueNext: 's7',
        falseNext: 's6',
      },
      {
        id: 's6',
        type: 'stop',
        outcome: 'skipped',
        reason: 'Not reproducible.',
      },
      {
        id: 's7',
        type: 'mcp',
        connectionId: 'write-conn',
        toolName: 'create_record',
        arguments: [
          { name: 'title', source: { kind: 'input' } },
          { name: 'body', source: { kind: 'read_result', stepId: 's1' } },
        ],
        next: 's8',
      },
      {
        id: 's8',
        type: 'mcp',
        connectionId: 'write-conn-2',
        toolName: 'append_note',
        arguments: [{ name: 'text', source: { kind: 'judge_reason', stepId: 's4' } }],
        next: 's9',
      },
      {
        id: 's9',
        type: 'stop',
        outcome: 'completed',
        reason: 'Filed and annotated.',
      },
    ],
  };
}

describe('workflow authoring draft graph', () => {
  it('supports multiple reads, judgments, conditions, and separately granted writes', () => {
    const parsed = parseAuthoringDraft(JSON.stringify(draftWithJudge()), {
      judgeAvailable: true,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(validateAuthoringDraftTools(parsed.value, descriptors).ok).toBe(true);
    const built = buildWorkflowPlanFromDraft(parsed.value, descriptors, 'judge-model');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const types = built.value.steps.map((step) => step.type);
    expect(types.filter((type) => type === 'judge')).toHaveLength(2);
    expect(types.filter((type) => type === 'condition')).toHaveLength(2);
    expect(types.filter((type) => type === 'mcp')).toHaveLength(4);
    const source = compileWorkflowPlanSource(built.value);
    expect(source).toContain('while (visits');
    expect(source).toContain('tools.step["s0"]');
    expect(source).toContain('tools.step["s1"]');
    expect(source).toContain('tools.step["s7"]');
    expect(source).toContain('tools.step["s8"]');
    expect(source).toContain('tools.agent.judge');
  });

  it('supports a deterministic graph with no runtime judgment', () => {
    const draft = {
      version: 1,
      start: 's0',
      reason: 'Two reads, no model.',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'search-conn',
          toolName: 'search_records',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: 'docs-conn',
          toolName: 'read_doc',
          arguments: [{ name: 'id', source: { kind: 'literal', value: 'doc-2' } }],
          next: 's2',
        },
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Read done.' },
      ],
    };
    const parsed = parseAuthoringDraft(JSON.stringify(draft), { judgeAvailable: false });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(validateAuthoringDraftTools(parsed.value, descriptors).ok).toBe(true);
    const built = buildWorkflowPlanFromDraft(parsed.value, descriptors, null);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.steps.some((step) => step.type === 'judge')).toBe(false);
    const source = compileWorkflowPlanSource(built.value);
    expect(source).not.toContain('tools.agent.judge');
    expect(source).toContain('tools.step["s0"]');
    expect(source).toContain('tools.step["s1"]');
  });

  it('rejects malformed, off-scope, and unsafe dependencies', () => {
    const base = draftWithJudge();
    const cases: unknown[] = [
      { ...base, extra: true },
      { ...base, version: 2 },
      {
        ...base,
        steps: base.steps.map((step) =>
          step.id === 's7' ? { ...step, toolName: 'unknown_tool' } : step,
        ),
      },
      {
        ...base,
        steps: base.steps.map((step) =>
          step.id === 's8'
            ? {
                ...step,
                arguments: [{ name: 'text', source: { kind: 'read_result', stepId: 's4' } }],
              }
            : step,
        ),
      },
      {
        ...base,
        steps: base.steps.map((step) =>
          step.id === 's8'
            ? {
                ...step,
                arguments: [{ name: 'text', source: { kind: 'judge_reason', stepId: 's7' } }],
              }
            : step,
        ),
      },
      {
        ...base,
        steps: base.steps.map((step) => (step.id === 's1' ? { ...step, next: 's0' } : step)),
      },
    ];
    for (const value of cases) {
      const parsed = parseAuthoringDraft(JSON.stringify(value), { judgeAvailable: true });
      if (parsed.ok) {
        const checked = validateAuthoringDraftTools(parsed.value, descriptors);
        if (checked.ok) {
          expect(buildWorkflowPlanFromDraft(checked.value, descriptors, 'judge-model').ok).toBe(
            false,
          );
        } else {
          expect(checked.ok).toBe(false);
        }
      } else {
        expect(parsed.ok).toBe(false);
      }
    }

    const judgeMissing = {
      ...base,
      steps: base.steps.map((step) => (step.type === 'judge' ? step : step)),
    };
    expect(parseAuthoringDraft(JSON.stringify(judgeMissing), { judgeAvailable: false }).ok).toBe(
      false,
    );

    const dominance = {
      version: 1,
      start: 's0',
      reason: 'A read is only on one branch.',
      steps: [
        {
          id: 's0',
          type: 'judge',
          instruction: 'Continue?',
          contextStepId: null,
          next: 's1',
        },
        {
          id: 's1',
          type: 'condition',
          sourceStepId: 's0',
          path: 'decision',
          equals: true,
          trueNext: 's2',
          falseNext: 's4',
        },
        {
          id: 's2',
          type: 'mcp',
          connectionId: 'search-conn',
          toolName: 'search_records',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's3',
        },
        { id: 's3', type: 'stop', outcome: 'completed', reason: 'True path.' },
        {
          id: 's4',
          type: 'mcp',
          connectionId: 'write-conn',
          toolName: 'create_record',
          arguments: [
            { name: 'title', source: { kind: 'input' } },
            { name: 'body', source: { kind: 'read_result', stepId: 's2' } },
          ],
          next: 's5',
        },
        { id: 's5', type: 'stop', outcome: 'completed', reason: 'False path.' },
      ],
    };
    const parsedDominance = parseAuthoringDraft(JSON.stringify(dominance), {
      judgeAvailable: true,
    });
    expect(parsedDominance.ok).toBe(true);
    if (!parsedDominance.ok) return;
    const checkedDominance = validateAuthoringDraftTools(parsedDominance.value, descriptors);
    expect(checkedDominance.ok).toBe(true);
    if (!checkedDominance.ok) return;
    expect(buildWorkflowPlanFromDraft(checkedDominance.value, descriptors, 'judge-model').ok).toBe(
      false,
    );
  });
});
