import { describe, expect, it } from 'vitest';

import {
  authoringPayload,
  authoringToolShortlist,
  normalizeWorkflowModelId,
  buildWorkflowPlanFromDraft,
  parseAuthoringDraft,
  parseAuthoringTurns,
  readAuthoringNoPlan,
  readAuthoringQuestion,
  readAuthoringSearch,
  searchAuthoringTools,
  validateAuthoringDraftTools,
  WORKFLOW_AUTHORING_LIMITS,
} from './workflowAuthoring';
import { RUNTIME_TOOL_SCHEMA_BYTES } from './toolInputSchema';
import { compileWorkflowPlanSource } from './workflowPlan';

const LINEAR_ANNOTATION = 'Detailed Linear field guidance. '.repeat(80);

function largeLinearSchema() {
  return {
    type: 'object',
    description: LINEAR_ANNOTATION,
    examples: [{ team: 'Engineering', title: 'Bug from recording' }],
    properties: {
      id: { type: 'string', description: LINEAR_ANNOTATION },
      team: { type: 'string', description: LINEAR_ANNOTATION },
      title: { type: 'string', description: LINEAR_ANNOTATION },
      description: { type: 'string', description: LINEAR_ANNOTATION },
      priority: { type: 'integer', enum: [0, 1, 2, 3, 4], description: LINEAR_ANNOTATION },
    },
    required: ['team', 'title'],
    additionalProperties: false,
  };
}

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
      const prompt = 'Look up the recording reference.\r\n\tUse Search.';
      const shortlist = authoringToolShortlist(descriptors.slice(0, 1), prompt);
      const payload = authoringPayload({
        provider,
        model: 'test-model',
        prompt,
        descriptors: descriptors.slice(0, 1),
        judgeAvailable: false,
      });
      const messages = payload?.messages as { role: string; content: string }[];
      const system = provider === 'anthropic' ? payload?.system : messages[0]?.content;
      expect(system).toContain('at least one relevant MCP or agent step');
      expect(system).toContain('Every path must end at a stop');
      expect(system).toContain('A completed stop means the requested outcome was achieved');
      expect(system).toContain(
        'Do not invent tools, guess required values, add an unrelated MCP step',
      );
      expect(system).toContain('Complete valid JSON example');
      expect(system).toContain('frame captions and narration/transcript segments');
      expect(system).toContain('built-in empty-input guard');
      expect(system).toContain('first 4,000 characters of `input`');
      expect(system).toContain('`session_context`');
      expect(system).toContain('frame indexes 1–24');
      expect(system).toContain('"type":"agent"');
      expect(system).toContain('An agent step is a bounded runtime-model tool loop');
      const example = system
        ?.split('\n')
        .find((line) => line.startsWith('{"version":1,"start":"s0"'));
      expect(example).toBeTruthy();
      expect(() => JSON.parse(example!)).not.toThrow();
      expect(JSON.parse(messages.at(-1)!.content)).toEqual({
        prompt,
        judgeAvailable: false,
        connections: [
          {
            connectionId: 'search-conn',
            connectionName: 'Search',
          },
        ],
        tools: shortlist.matches,
        remainingTools: shortlist.remaining,
      });
      expect(shortlist.matches).toEqual([descriptors[0]]);
      if (provider === 'openai') {
        expect(payload).toMatchObject({ response_format: { type: 'json_object' } });
      } else {
        expect(payload).not.toHaveProperty('response_format');
      }
    },
  );

  it('accepts nullable scalar schema properties such as Linear project', () => {
    const descriptor = {
      connectionId: 'linear-conn',
      connectionName: 'Linear',
      toolName: 'save_issue',
      description: 'Create an issue.',
      inputSchema: {
        type: 'object',
        properties: {
          team: { type: 'string' },
          title: { type: 'string' },
          project: { type: ['string', 'null'] },
          labels: { type: 'array', items: { type: 'string' } },
        },
        required: ['team', 'title'],
        additionalProperties: false,
      },
      mode: 'write' as const,
    };
    const draft = {
      version: 1,
      start: 's0',
      reason: 'Target a specific Linear project.',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'linear-conn',
          toolName: 'save_issue',
          arguments: [
            { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
            { name: 'title', source: { kind: 'input' } },
            { name: 'project', source: { kind: 'literal', value: 'New project' } },
          ],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    };
    const parsed = parseAuthoringDraft(JSON.stringify(draft), { judgeAvailable: false });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(validateAuthoringDraftTools(parsed.value, [descriptor]).ok).toBe(true);
    const built = buildWorkflowPlanFromDraft(parsed.value, [descriptor], null);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.steps[0]).toMatchObject({
      type: 'mcp',
      arguments: expect.arrayContaining([
        { name: 'project', source: { kind: 'literal', value: 'New project' } },
      ]),
    });

    const objectProject = {
      ...descriptor,
      inputSchema: {
        ...descriptor.inputSchema,
        properties: { ...descriptor.inputSchema.properties, project: { type: 'object' } },
      },
    };
    expect(validateAuthoringDraftTools(parsed.value, [objectProject])).toEqual({
      ok: false,
      message: 'Argument project has a type this workflow cannot supply safely.',
    });
  });

  it('returns schemas only for matching eligible metadata', () => {
    const search = readAuthoringSearch('{"action":"search_tools","query":"search_records"}');
    expect(search).toBeTruthy();
    expect(searchAuthoringTools(descriptors, search!).matches).toEqual([descriptors[0]]);
    expect(readAuthoringSearch('{"action":"search_tools","query":"x","mode":"admin"}')).toBeNull();
  });

  it('includes a named integration even when only another app matches the action', () => {
    const slack = { ...descriptors[3]!, connectionName: 'Slack', connectionId: 'slack' };
    const tools = [descriptors[2]!, slack, descriptors[4]!];
    const shortlist = authoringToolShortlist(tools, 'Create a record and notify Slack');
    expect(shortlist.matches).toEqual([descriptors[2], slack]);
    expect(searchAuthoringTools(tools, { query: 'Slack', mode: 'read' }).matches).toEqual([]);
  });

  it('ranks exact tokens and operation plus entity matches for prompt shortlists', () => {
    const linearTools = [
      ...Array.from({ length: 45 }, (_, index) => ({
        connectionId: 'linear-conn',
        connectionName: 'Linear',
        toolName: `read_${index}`,
        description: 'Read a record.',
        inputSchema: { type: 'object', properties: {} },
        mode: 'read' as const,
      })),
      {
        connectionId: 'linear-conn',
        connectionName: 'Linear',
        toolName: 'list_issues',
        description: 'List issues.',
        inputSchema: { type: 'object', properties: {} },
        mode: 'read' as const,
      },
      {
        connectionId: 'linear-conn',
        connectionName: 'Linear',
        toolName: 'save_issue',
        description: 'Create or update an issue. Omit id to create.',
        inputSchema: {
          type: 'object',
          properties: { team: { type: 'string' }, title: { type: 'string' } },
          required: ['team', 'title'],
        },
        mode: 'write' as const,
      },
    ];
    const shortlist = authoringToolShortlist(linearTools, 'create a bug in Linear');
    expect(shortlist.matches[0]?.toolName).toBe('save_issue');
    expect(shortlist.matches.map((tool) => tool.toolName)).not.toContain('read_0');
    expect(shortlist.matches.length).toBeLessThanOrEqual(WORKFLOW_AUTHORING_LIMITS.searchMatches);
    expect(new TextEncoder().encode(JSON.stringify(shortlist)).byteLength).toBeLessThanOrEqual(
      WORKFLOW_AUTHORING_LIMITS.searchResultBytes,
    );

    const search = readAuthoringSearch('{"action":"search_tools","query":"create bug"}');
    expect(search).toBeTruthy();
    expect(searchAuthoringTools(linearTools, search!).matches[0]?.toolName).toBe('save_issue');
  });

  it('keeps a >8KiB annotated Linear save_issue in shortlist and search results', () => {
    const schema = largeLinearSchema();
    const schemaBytes = new TextEncoder().encode(JSON.stringify(schema)).byteLength;
    expect(schemaBytes).toBeGreaterThan(RUNTIME_TOOL_SCHEMA_BYTES);
    const tools = [
      ...Array.from({ length: 45 }, (_, index) => ({
        connectionId: 'linear-conn',
        connectionName: 'Linear',
        toolName: `read_${index}`,
        description: 'Read a record.',
        inputSchema: { type: 'object', properties: {} },
        mode: 'read' as const,
      })),
      {
        connectionId: 'linear-conn',
        connectionName: 'Linear',
        toolName: 'save_issue',
        description: 'Create or update an issue. Omit id to create.',
        inputSchema: schema,
        mode: 'write' as const,
      },
    ];
    const shortlist = authoringToolShortlist(tools, 'create a Linear issue for Engineering');
    expect(shortlist.matches.map((tool) => tool.toolName)).toContain('save_issue');
    expect(shortlist.matches[0]?.inputSchema).toBe(schema);
    expect(new TextEncoder().encode(JSON.stringify(shortlist)).byteLength).toBeLessThanOrEqual(
      WORKFLOW_AUTHORING_LIMITS.searchResultBytes,
    );

    const search = readAuthoringSearch('{"action":"search_tools","query":"save_issue"}');
    const results = searchAuthoringTools(tools, search!);
    expect(results.matches.map((tool) => tool.toolName)).toContain('save_issue');
    expect(results.matches[0]?.inputSchema).toBe(schema);
    expect(new TextEncoder().encode(JSON.stringify(results)).byteLength).toBeLessThanOrEqual(
      WORKFLOW_AUTHORING_LIMITS.searchResultBytes,
    );
  });

  it('fits a near-32KiB transport schema in the shortlist budget', () => {
    const base = {
      type: 'object',
      description: '',
      properties: { title: { type: 'string' } },
      required: ['title'],
    };
    const padding = 32_768 - new TextEncoder().encode(JSON.stringify(base)).byteLength;
    const schema = {
      ...base,
      description: 'x'.repeat(padding),
    };
    expect(new TextEncoder().encode(JSON.stringify(schema)).byteLength).toBe(32_768);
    const shortlist = authoringToolShortlist(
      [
        {
          connectionId: 'linear-conn',
          connectionName: 'Linear',
          toolName: 'save_issue',
          description: 'Create an issue.',
          inputSchema: schema,
          mode: 'write',
        },
      ],
      'create a Linear issue',
    );
    expect(shortlist.matches.map((tool) => tool.toolName)).toEqual(['save_issue']);
    expect(new TextEncoder().encode(JSON.stringify(shortlist)).byteLength).toBeLessThanOrEqual(
      WORKFLOW_AUTHORING_LIMITS.searchResultBytes,
    );
  });

  it('rejects a draft whose selected schema cannot fit the runtime bound', () => {
    const schema = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 400 }, (_, index) => [
          `field_${index}`,
          { type: 'string', pattern: '^[a-z]+$' },
        ]),
      ),
      required: Array.from({ length: 400 }, (_, index) => `field_${index}`),
      additionalProperties: false,
    };
    expect(new TextEncoder().encode(JSON.stringify(schema)).byteLength).toBeGreaterThan(
      RUNTIME_TOOL_SCHEMA_BYTES,
    );
    const descriptor = {
      connectionId: 'write-conn',
      connectionName: 'Tracker',
      toolName: 'create_record',
      description: 'Create a record.',
      inputSchema: schema,
      mode: 'write' as const,
    };
    const draft = {
      version: 1 as const,
      start: 's0',
      reason: 'Attempt to use an oversized structural schema.',
      steps: [
        {
          id: 's0',
          type: 'mcp' as const,
          connectionId: 'write-conn',
          toolName: 'create_record',
          arguments: [{ name: 'field_0', source: { kind: 'input' as const } }],
          next: 's1',
        },
        { id: 's1', type: 'stop' as const, outcome: 'completed' as const, reason: 'Done.' },
      ],
    };
    expect(validateAuthoringDraftTools(draft, [descriptor])).toEqual({
      ok: false,
      message: 'The selected tool has an input schema that is too large to run safely.',
    });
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

describe('workflow model selection', () => {
  it('normalizes safe provider model identifiers', () => {
    expect(normalizeWorkflowModelId(' gpt-6.2-sol ')).toBe('gpt-6.2-sol');
    expect(normalizeWorkflowModelId('ft:gpt-4.1-mini:example:custom')).toBe(
      'ft:gpt-4.1-mini:example:custom',
    );
    expect(normalizeWorkflowModelId('')).toBeNull();
    expect(normalizeWorkflowModelId('bad model')).toBeNull();
    expect(normalizeWorkflowModelId('bad\u0000model')).toBeNull();
    expect(normalizeWorkflowModelId('x'.repeat(129))).toBeNull();
  });
});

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

  it('builds a bounded agent step only when a runtime model is selected', () => {
    const agentDraft = {
      version: 1,
      start: 's0',
      reason: 'The model selects the relevant frame and posts it.',
      steps: [
        {
          id: 's0',
          type: 'agent',
          instruction: 'Inspect the frames and attach the most relevant one.',
          contextStepId: null,
          tools: [{ connectionId: 'write-conn', toolName: 'append_note', mode: 'write' }],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Posted.' },
      ],
    };
    expect(parseAuthoringDraft(JSON.stringify(agentDraft), { judgeAvailable: false }).ok).toBe(
      false,
    );
    const parsed = parseAuthoringDraft(JSON.stringify(agentDraft), { judgeAvailable: true });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(validateAuthoringDraftTools(parsed.value, descriptors).ok).toBe(true);
    const built = buildWorkflowPlanFromDraft(parsed.value, descriptors, 'judge-model');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.steps[0]).toMatchObject({
      type: 'agent',
      connectionId: 'judge-model',
      tools: [{ connectionId: 'write-conn', toolName: 'append_note', mode: 'write' }],
    });
    expect(compileWorkflowPlanSource(built.value)).toContain('tools.agent.run');

    const wrongMode = {
      ...agentDraft,
      steps: agentDraft.steps.map((step) =>
        step.type === 'agent'
          ? {
              ...step,
              tools: [{ connectionId: 'write-conn', toolName: 'append_note', mode: 'read' }],
            }
          : step,
      ),
    };
    const parsedWrong = parseAuthoringDraft(JSON.stringify(wrongMode), { judgeAvailable: true });
    expect(parsedWrong.ok).toBe(true);
    if (parsedWrong.ok) {
      expect(validateAuthoringDraftTools(parsedWrong.value, descriptors).ok).toBe(false);
    }
  });

  it('passes an agent step text result to a later MCP step', () => {
    const agentResultDraft = {
      version: 1,
      start: 's0',
      reason: 'Choose a frame, then read the selected frame name.',
      steps: [
        {
          id: 's0',
          type: 'agent',
          instruction: 'Inspect the frames and identify the relevant one.',
          contextStepId: null,
          tools: [{ connectionId: 'write-conn', toolName: 'append_note', mode: 'write' }],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: 'docs-conn',
          toolName: 'read_doc',
          arguments: [{ name: 'id', source: { kind: 'result_text', stepId: 's0' } }],
          next: 's2',
        },
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Read the agent result.' },
      ],
    };
    const parsed = parseAuthoringDraft(JSON.stringify(agentResultDraft), {
      judgeAvailable: true,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const checked = validateAuthoringDraftTools(parsed.value, descriptors);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const built = buildWorkflowPlanFromDraft(checked.value, descriptors, 'judge-model');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.steps[1]).toMatchObject({
      type: 'mcp',
      arguments: [{ name: 'id', source: { kind: 'result_text', stepId: 's0' } }],
    });

    const invalidSource = {
      ...agentResultDraft,
      steps: agentResultDraft.steps.map((step) =>
        step.id === 's1'
          ? {
              ...step,
              arguments: [{ name: 'id', source: { kind: 'result_text', stepId: 's2' } }],
            }
          : step,
      ),
    };
    const parsedInvalid = parseAuthoringDraft(JSON.stringify(invalidSource), {
      judgeAvailable: true,
    });
    expect(parsedInvalid.ok).toBe(true);
    if (!parsedInvalid.ok) return;
    expect(validateAuthoringDraftTools(parsedInvalid.value, descriptors)).toEqual({
      ok: false,
      message: 'A result text source must reference an earlier read or agent step.',
    });
  });

  it('recognizes a deliberate single skipped no-plan stop', () => {
    const noPlan = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'stop',
          outcome: 'skipped',
          reason: 'Analyzing the recording and selecting screenshots requires a runtime model.',
        },
      ],
      reason: 'No runnable plan with the current selections.',
    };
    expect(readAuthoringNoPlan(JSON.stringify(noPlan))).toEqual({
      reason: 'Analyzing the recording and selecting screenshots requires a runtime model.',
    });
    expect(
      readAuthoringNoPlan(
        JSON.stringify({
          ...noPlan,
          steps: [{ ...noPlan.steps[0], outcome: 'completed' }],
        }),
      ),
    ).toBeNull();
    expect(
      readAuthoringNoPlan(
        JSON.stringify({
          ...noPlan,
          steps: [...noPlan.steps, { ...noPlan.steps[0], id: 's1' }],
        }),
      ),
    ).toBeNull();
    expect(
      readAuthoringNoPlan(
        JSON.stringify({
          ...noPlan,
          steps: [{ ...noPlan.steps[0], extra: true }],
        }),
      ),
    ).toBeNull();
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

describe('interactive authoring parsing', () => {
  it('accepts one bounded clarification question with optional choices and a non-executable outline', () => {
    expect(
      readAuthoringQuestion(
        JSON.stringify({
          kind: 'question',
          question: 'Which Linear team should receive the issue?',
          choices: ['Engineering', 'Design'],
          outline: [
            { label: 'Read the recording', unresolved: false },
            { label: 'Create the issue in the selected team', unresolved: true },
          ],
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        question: 'Which Linear team should receive the issue?',
        choices: ['Engineering', 'Design'],
        outline: [
          { label: 'Read the recording', unresolved: false },
          { label: 'Create the issue in the selected team', unresolved: true },
        ],
      },
    });
    expect(
      readAuthoringQuestion(
        JSON.stringify({
          question: 'What should happen when the recording is empty?',
          outline: [],
        }),
      ),
    ).toEqual({
      ok: true,
      value: {
        question: 'What should happen when the recording is empty?',
        choices: [],
        outline: [],
      },
    });
    expect(readAuthoringQuestion(JSON.stringify({ version: 1, start: 's0', steps: [] }))).toBe(
      undefined,
    );
    expect(readAuthoringQuestion('{"action":"search_tools","query":"issue"}')).toBe(undefined);
  });

  it('rejects executable, malformed, and oversized clarification shapes', () => {
    const base = {
      kind: 'question',
      question: 'Which team?',
      choices: ['Engineering'],
      outline: [{ label: 'Create the issue', unresolved: true }],
    };
    const invalid: unknown[] = [
      { ...base, steps: [] },
      { ...base, plan: { version: 1, start: 's0', steps: [] } },
      { ...base, outline: [{ label: 'Create the issue', unresolved: true, toolName: 'save' }] },
      { ...base, outline: [{ label: 'Create the issue', unresolved: 'yes' }] },
      { ...base, question: 'x'.repeat(501) },
      { ...base, choices: Array.from({ length: 9 }, (_, index) => `c${index}`) },
      { ...base, choices: ['x'.repeat(201)] },
      { ...base, outline: Array.from({ length: 17 }, () => ({ label: 'x', unresolved: true })) },
      { ...base, outline: [{ label: 'x'.repeat(301), unresolved: true }] },
      { kind: 'question', question: 'Which team?' },
    ];
    for (const value of invalid) {
      expect(readAuthoringQuestion(JSON.stringify(value))?.ok).toBe(false);
    }
    expect(
      readAuthoringQuestion(
        JSON.stringify({ kind: 'question', question: 'Which team?', choices: [], outline: [] }),
      ),
    ).toEqual({ ok: true, value: { question: 'Which team?', choices: [], outline: [] } });
  });

  it('validates explicit bounded turns with maximum lengths', () => {
    const turns = Array.from({ length: 12 }, (_, index) => ({
      question: `Question ${index}`,
      answer: `Answer ${index}`,
    }));
    expect(parseAuthoringTurns(turns)).toEqual({ ok: true, value: turns });
    expect(parseAuthoringTurns([{ question: ' q ', answer: ' a ' }])).toEqual({
      ok: true,
      value: [{ question: 'q', answer: 'a' }],
    });
    expect(parseAuthoringTurns([{ question: 'x'.repeat(500), answer: 'y'.repeat(1_000) }]).ok).toBe(
      true,
    );
    const invalid: unknown[] = [
      [...turns, { question: 'Too many', answer: 'No.' }],
      [{ question: 'x'.repeat(501), answer: 'ok' }],
      [{ question: 'ok', answer: 'y'.repeat(1_001) }],
      [{ question: '', answer: 'ok' }],
      [{ question: 'ok', answer: '   ' }],
      [{ question: 'ok', answer: 'ok', extra: true }],
      'not turns',
    ];
    for (const value of invalid) expect(parseAuthoringTurns(value).ok).toBe(false);
  });

  it('includes clarification turns and base plan as bounded untrusted payload data', () => {
    const parsed = parseAuthoringDraft(
      JSON.stringify({
        version: 1,
        start: 's0',
        steps: [
          {
            id: 's0',
            type: 'mcp',
            connectionId: 'search-conn',
            toolName: 'search_records',
            arguments: [{ name: 'query', source: { kind: 'input' } }],
            next: 's1',
          },
          { id: 's1', type: 'stop', outcome: 'completed', reason: 'Read.' },
        ],
        reason: 'Read a record.',
      }),
      { judgeAvailable: false },
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const built = buildWorkflowPlanFromDraft(parsed.value, descriptors, null);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const payload = authoringPayload({
      provider: 'openai',
      model: 'test-model',
      prompt: 'Look up the record and create a note.',
      descriptors,
      judgeAvailable: false,
      clarification: true,
      turns: [{ question: 'Which team?', answer: 'Engineering' }],
      basePlan: built.value,
    });
    const messages = (payload?.messages ?? []) as Array<{ role: string; content: string }>;
    const system = messages[0]?.content ?? '';
    expect(system).toContain('clarification question');
    expect(system).toContain('non-executable');
    expect(system).toContain('basePlan');
    expect(system).toContain('untrusted bounded data');
    expect(JSON.parse(messages.at(-1)!.content)).toMatchObject({
      prompt: 'Look up the record and create a note.',
      turns: [{ question: 'Which team?', answer: 'Engineering' }],
      basePlan: built.value,
    });
  });
});
