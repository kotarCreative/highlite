import assert from 'node:assert/strict';
import test from 'node:test';

import { CodeMode, Tool } from '@opencode/codemode';
import { Effect } from 'effect';

import {
  compileWorkflowPlanSource,
  validateWorkflowPlan,
} from '../../convex/automations/workflowPlan.ts';

type ToolCall = { name: string; args: Record<string, unknown> };

const TEXT_OUTPUT = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
} as const;

function makeTool(name: string, onCall: (args: Record<string, unknown>) => void, text: string) {
  return Tool.make({
    description: name,
    input: { type: 'object', additionalProperties: true } as never,
    output: TEXT_OUTPUT as never,
    execute: (args: unknown) => {
      onCall((args ?? {}) as Record<string, unknown>);
      return Effect.succeed({ text });
    },
  } as never);
}

async function execute(
  plan: unknown,
  options: { judgeDecisions: boolean[]; calls: ToolCall[]; toolText?: string; agentText?: string },
) {
  const validated = validateWorkflowPlan(plan);
  assert.equal(validated.ok, true, validated.ok ? '' : validated.message);
  if (!validated.ok) return null;
  const used = validated.value.steps.filter((step) => step.type === 'mcp');
  const tools: Record<string, unknown> = { step: {}, agent: {} };
  const stepTools = tools.step as Record<string, unknown>;
  for (const step of used) {
    stepTools[step.id] = makeTool(
      step.toolName,
      (args) => options.calls.push({ name: step.id, args }),
      options.toolText ?? 'read text',
    );
  }
  if (validated.value.steps.some((step) => step.type === 'agent')) {
    (tools.agent as Record<string, unknown>).run = Tool.make({
      description: 'agent',
      input: { type: 'object', additionalProperties: true } as never,
      output: TEXT_OUTPUT as never,
      execute: (args: unknown) => {
        options.calls.push({
          name: 'agent',
          args: (args ?? {}) as Record<string, unknown>,
        });
        return Effect.succeed({ text: options.agentText ?? 'agent result' });
      },
    } as never);
  }
  let judgeIndex = 0;
  (tools.agent as Record<string, unknown>).judge = Tool.make({
    description: 'judge',
    input: { type: 'object', additionalProperties: true } as never,
    output: TEXT_OUTPUT as never,
    execute: (args: unknown) => {
      const decision = options.judgeDecisions[judgeIndex] ?? false;
      judgeIndex += 1;
      options.calls.push({
        name: 'judge',
        args: (args ?? {}) as Record<string, unknown>,
      });
      return Effect.succeed({
        text: JSON.stringify({ decision, reason: decision ? 'ok' : 'declined' }),
      });
    },
  } as never);

  const runtime = CodeMode.make({
    tools: tools as never,
    limits: { timeoutMs: 5_000, maxToolCalls: 10, maxOutputBytes: 8_192 },
  });
  const outcome = await Effect.runPromise(
    runtime.execute(compileWorkflowPlanSource(validated.value), {
      input: { text: 'A nonempty recording.' },
    }) as unknown as Effect.Effect<CodeMode.Result>,
  );
  assert.equal(outcome.ok, true);
  return outcome.ok
    ? (outcome.value as { status?: string; reason?: string; stepId?: string })
    : null;
}

const branchPlan = {
  version: 1,
  start: 's0',
  steps: [
    {
      id: 's0',
      type: 'mcp',
      connectionId: 'read-1',
      toolName: 'search_records',
      mode: 'read',
      arguments: [{ name: 'query', source: { kind: 'input' } }],
      next: 's1',
    },
    {
      id: 's1',
      type: 'mcp',
      connectionId: 'read-2',
      toolName: 'read_doc',
      mode: 'read',
      arguments: [{ name: 'id', source: { kind: 'literal', value: 'doc-1' } }],
      next: 's2',
    },
    {
      id: 's2',
      type: 'judge',
      connectionId: 'judge-model',
      instruction: 'First judgment.',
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
      connectionId: 'judge-model',
      instruction: 'Second judgment.',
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
    { id: 's6', type: 'stop', outcome: 'skipped', reason: 'Branch declined.' },
    {
      id: 's7',
      type: 'mcp',
      connectionId: 'write-1',
      toolName: 'create_record',
      mode: 'write',
      arguments: [
        { name: 'title', source: { kind: 'input' } },
        { name: 'body', source: { kind: 'result_text', stepId: 's1' } },
      ],
      next: 's8',
    },
    {
      id: 's8',
      type: 'mcp',
      connectionId: 'write-2',
      toolName: 'append_note',
      mode: 'write',
      arguments: [{ name: 'text', source: { kind: 'judge_reason', stepId: 's4' } }],
      next: 's9',
    },
    { id: 's9', type: 'stop', outcome: 'completed', reason: 'Completed.' },
  ],
};

const noJudgePlan = {
  version: 1,
  start: 's0',
  steps: [
    {
      id: 's0',
      type: 'mcp',
      connectionId: 'read-1',
      toolName: 'search_records',
      mode: 'read',
      arguments: [{ name: 'query', source: { kind: 'input' } }],
      next: 's1',
    },
    {
      id: 's1',
      type: 'mcp',
      connectionId: 'read-2',
      toolName: 'read_doc',
      mode: 'read',
      arguments: [{ name: 'id', source: { kind: 'literal', value: 'doc-1' } }],
      next: 's2',
    },
    { id: 's2', type: 'stop', outcome: 'completed', reason: 'Read done.' },
  ],
};

test('real CodeMode execution: two reads, two judgments, and a separate branch', async () => {
  const completedCalls: ToolCall[] = [];
  const completed = await execute(branchPlan, {
    judgeDecisions: [true, true],
    calls: completedCalls,
  });
  assert.equal(completed?.status, 'completed');
  assert.equal(completed?.reason, 'Completed.');
  assert.equal(completed?.stepId, 's9');
  assert.deepEqual(
    completedCalls.map((call) => call.name),
    ['s0', 's1', 'judge', 'judge', 's7', 's8'],
  );
  assert.deepEqual(
    completedCalls.filter((call) => call.name === 'judge').map((call) => call.args.step),
    ['s2', 's4'],
  );

  const skippedCalls: ToolCall[] = [];
  const skipped = await execute(branchPlan, {
    judgeDecisions: [true, false],
    calls: skippedCalls,
  });
  assert.equal(skipped?.status, 'skipped');
  assert.equal(skipped?.reason, 'Branch declined.');
  assert.equal(skipped?.stepId, 's6');
  assert.deepEqual(
    skippedCalls.map((call) => call.name),
    ['s0', 's1', 'judge', 'judge'],
  );
});

test('real CodeMode execution: an agent step returns text for later deterministic steps', async () => {
  const agentPlan = {
    version: 1,
    start: 's0',
    steps: [
      {
        id: 's0',
        type: 'agent',
        connectionId: 'judge-model',
        instruction: 'Select the relevant frame and attach it.',
        contextStepId: null,
        tools: [{ connectionId: 'write-1', toolName: 'create_record', mode: 'write' }],
        next: 's1',
      },
      {
        id: 's1',
        type: 'mcp',
        connectionId: 'write-1',
        toolName: 'create_record',
        mode: 'write',
        arguments: [
          { name: 'body', source: { kind: 'result_text', stepId: 's0' } },
          { name: 'title', source: { kind: 'input' } },
        ],
        next: 's2',
      },
      { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
    ],
  };
  const calls: ToolCall[] = [];
  const outcome = await execute(agentPlan, {
    judgeDecisions: [],
    calls,
    agentText: 'attached frame 2',
  });
  assert.equal(outcome?.status, 'completed');
  assert.deepEqual(
    calls.map((call) => call.name),
    ['agent', 's1'],
  );
  assert.equal(calls[0]?.args.step, 's0');
  assert.equal(calls[1]?.args.body, 'attached frame 2');
});

test('real CodeMode execution: an agent-only plan completes without MCP steps', async () => {
  const agentOnlyPlan = {
    version: 1,
    start: 's0',
    steps: [
      {
        id: 's0',
        type: 'agent',
        connectionId: 'judge-model',
        instruction: 'Analyze the recording and create the issue.',
        contextStepId: null,
        tools: [{ connectionId: 'write-1', toolName: 'create_record', mode: 'write' }],
        next: 's1',
      },
      { id: 's1', type: 'stop', outcome: 'completed', reason: 'Created the issue.' },
    ],
  };
  const calls: ToolCall[] = [];
  const outcome = await execute(agentOnlyPlan, {
    judgeDecisions: [],
    calls,
    agentText: 'Created the issue and attached frame 1.',
  });
  assert.equal(outcome?.status, 'completed');
  assert.equal(outcome?.reason, 'Created the issue.');
  assert.deepEqual(
    calls.map((call) => call.name),
    ['agent'],
  );
});

test('real CodeMode execution: a deterministic plan makes no judge call', async () => {
  const calls: ToolCall[] = [];
  const outcome = await execute(noJudgePlan, { judgeDecisions: [], calls });
  assert.equal(outcome?.status, 'completed');
  assert.equal(outcome?.reason, 'Read done.');
  assert.equal(outcome?.stepId, 's2');
  assert.deepEqual(
    calls.map((call) => call.name),
    ['s0', 's1'],
  );
  assert.equal(
    calls.some((call) => call.name === 'judge'),
    false,
  );
});

test('real CodeMode execution: result_field and session_frame arguments compile and run', async () => {
  const resultFieldPlan = {
    version: 1,
    start: 's0',
    steps: [
      {
        id: 's0',
        type: 'mcp',
        connectionId: 'write-1',
        toolName: 'create_record',
        mode: 'write',
        arguments: [{ name: 'title', source: { kind: 'literal', value: 'Bug' } }],
        next: 's1',
      },
      {
        id: 's1',
        type: 'mcp',
        connectionId: 'write-2',
        toolName: 'append_note',
        mode: 'write',
        arguments: [
          { name: 'issue', source: { kind: 'result_field', stepId: 's0', field: 'id' } },
          { name: 'content', source: { kind: 'session_frame', index: 2, part: 'base64' } },
          { name: 'filename', source: { kind: 'session_frame', index: 2, part: 'filename' } },
        ],
        next: 's2',
      },
      { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
    ],
  };
  const calls: ToolCall[] = [];
  const outcome = await execute(resultFieldPlan, {
    judgeDecisions: [],
    calls,
    toolText: '{"id":"HIG-9","title":"Bug"}',
  });
  assert.equal(outcome?.status, 'completed');
  assert.deepEqual(calls[1]?.args, {
    issue: 'HIG-9',
    content: '__highlite_frame_v1__:2:base64',
    filename: 'frame-02.png',
  });
});
