import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WORKFLOW_PLAN_ACTION,
  buildWorkflowPlan,
  signWorkflowPlanGrant,
} from '../../convex/automations/workflowPlan.ts';
import type { WorkflowPlan } from '../../convex/automations/workflowPlan.ts';
import { parseCodeModeOutcome, parseCodeModeRunInput } from '../src/codemode-protocol.ts';

const KEY = 'k'.repeat(43);
const RUN_ID = 'run_123';
const PERMIT = 'p'.repeat(43);

function plan() {
  const result = buildWorkflowPlan({
    instruction: 'Continue when the recording is usable.',
    modelConnectionId: 'model_connection',
    read: {
      connectionId: 'read_connection',
      toolName: 'search_records',
      arguments: [{ name: 'query', source: { kind: 'input' } }],
    },
    write: {
      connectionId: 'write_connection',
      toolName: 'create_record',
      arguments: [{ name: 'title', source: { kind: 'input' } }],
    },
  });
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

const tools = [
  {
    name: 'step.s0',
    alias: 'mcp_0_search_records',
    description: 'Search records. Read-only.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    readOnly: true,
  },
  {
    name: 'step.s3',
    alias: 'mcp_1_create_record',
    description: 'Create a record.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
    readOnly: false,
  },
];

async function body(overrides: Record<string, unknown> = {}) {
  const value = plan();
  const input = 'The setting reverted after a reload.';
  const signed = await signWorkflowPlanGrant(KEY, {
    runId: RUN_ID,
    permit: PERMIT,
    input,
    plan: value,
    grant: { version: 1, tools },
  });
  return {
    runId: RUN_ID,
    permit: PERMIT,
    mode: 'plan',
    actionId: WORKFLOW_PLAN_ACTION.id,
    actionVersion: WORKFLOW_PLAN_ACTION.version,
    input,
    plan: value,
    grant: { version: 1, tools, ...signed },
    ...overrides,
  };
}

test('accepts the canonical plan run and derives the tool-call bound', async () => {
  const parsed = parseCodeModeRunInput(await body());
  assert.notEqual(parsed, null);
  assert.equal(parsed!.mode, 'plan');
  assert.equal(parsed!.actionId, 'workflow-plan');
  assert.equal(parsed!.grant.tools.length, 2);
  assert.equal(parsed!.maxToolCalls, 3);
});

test('accepts an agent-only plan with an empty signed tool grant', async () => {
  const agentPlan: WorkflowPlan = {
    version: 1,
    start: 's0',
    steps: [
      {
        id: 's0',
        type: 'agent',
        connectionId: 'model_connection',
        instruction: 'Create the issue with the approved tools.',
        contextStepId: null,
        tools: [
          {
            connectionId: 'write_connection',
            toolName: 'create_record',
            mode: 'write',
          },
        ],
        next: 's1',
      },
      { id: 's1', type: 'stop', outcome: 'completed', reason: 'Created the issue.' },
    ],
  };
  const input = 'The setting reverted after a reload.';
  const signed = await signWorkflowPlanGrant(KEY, {
    runId: RUN_ID,
    permit: PERMIT,
    input,
    plan: agentPlan,
    grant: { version: 1, tools: [] },
  });
  const parsed = parseCodeModeRunInput({
    runId: RUN_ID,
    permit: PERMIT,
    mode: 'plan',
    actionId: WORKFLOW_PLAN_ACTION.id,
    actionVersion: WORKFLOW_PLAN_ACTION.version,
    input,
    plan: agentPlan,
    grant: { version: 1, tools: [], ...signed },
  });
  assert.notEqual(parsed, null);
  assert.deepEqual(parsed!.grant.tools, []);
  assert.equal(parsed!.maxToolCalls, 1);
});

test('rejects non-plan modes, unknown actions, and missing or extra grants', async () => {
  for (const overrides of [
    { mode: 'read' },
    { actionId: 'issue-create' },
    { actionVersion: 2 },
    { grant: { ...(await body()).grant, tools: [] } },
    { grant: { ...(await body()).grant, tools: [tools[0]] } },
    { grant: { ...(await body()).grant, tools: [tools[0], tools[1], tools[1]] } },
  ]) {
    assert.equal(parseCodeModeRunInput(await body(overrides)), null, JSON.stringify(overrides));
  }
});

test('rejects a grant whose read/write authority disagrees with the plan', async () => {
  const readAsWrite = tools.map((tool) =>
    tool.name === 'step.s0' ? { ...tool, readOnly: false } : tool,
  );
  assert.equal(
    parseCodeModeRunInput(await body({ grant: { ...(await body()).grant, tools: readAsWrite } })),
    null,
  );
  const wrongLogical = tools.map((tool) =>
    tool.name === 'step.s0' ? { ...tool, name: 'step.s9' } : tool,
  );
  assert.equal(
    parseCodeModeRunInput(await body({ grant: { ...(await body()).grant, tools: wrongLogical } })),
    null,
  );
});

test('rejects oversized input and invalid plans', async () => {
  assert.equal(parseCodeModeRunInput(await body({ input: 'x'.repeat(12_001) })), null);
  assert.equal(parseCodeModeRunInput(await body({ plan: { version: 1 } })), null);
  assert.equal(parseCodeModeRunInput(await body({ mode: undefined })), null);
});

test('outcomes keep only the closed status, bounded reason, and step shape', () => {
  assert.deepEqual(parseCodeModeOutcome({ ok: true, toolCalls: 2, status: 'skipped' }), {
    ok: true,
    toolCalls: 2,
    status: 'skipped',
  });
  assert.deepEqual(
    parseCodeModeOutcome({
      ok: true,
      toolCalls: 2,
      status: 'skipped',
      reason: 'Recording did not show a bug.',
      stepId: 's4',
    }),
    {
      ok: true,
      toolCalls: 2,
      status: 'skipped',
      reason: 'Recording did not show a bug.',
      stepId: 's4',
    },
  );
  assert.deepEqual(
    parseCodeModeOutcome({
      ok: false,
      kind: 'tool',
      uncertain: false,
      toolCalls: 1,
      operation: 'tool',
      stepId: 's3',
    }),
    {
      ok: false,
      kind: 'tool',
      uncertain: false,
      toolCalls: 1,
      operation: 'tool',
      stepId: 's3',
    },
  );
  assert.deepEqual(parseCodeModeOutcome({ ok: true, toolCalls: 0 }), { ok: true, toolCalls: 0 });
  assert.equal(parseCodeModeOutcome({ ok: true, toolCalls: 0, status: 'made-up' }), null);
  assert.equal(parseCodeModeOutcome({ ok: true, toolCalls: -1 }), null);
  assert.equal(parseCodeModeOutcome({ ok: true, toolCalls: 0, reason: 'x'.repeat(301) }), null);
  assert.equal(parseCodeModeOutcome({ ok: true, toolCalls: 0, stepId: 'bad step' }), null);
  assert.equal(
    parseCodeModeOutcome({
      ok: false,
      kind: 'tool',
      uncertain: false,
      toolCalls: 0,
      operation: 'other',
    }),
    null,
  );
});
