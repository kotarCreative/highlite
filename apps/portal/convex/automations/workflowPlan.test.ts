import { describe, expect, it } from 'vitest';

import {
  WORKFLOW_PLAN_ACTION,
  buildWorkflowPlan,
  compileWorkflowPlanSource,
  signWorkflowPlanGrant,
  validateWorkflowPlan,
  workflowPlanDigest,
  workflowPlanFlow,
  workflowPlanGrantMatches,
  workflowPlanToolName,
} from './workflowPlan';

const READ = {
  connectionId: 'read_connection',
  toolName: 'search_records',
  arguments: [{ name: 'query', source: { kind: 'input' as const } }],
};

const WRITE = {
  connectionId: 'write_connection',
  toolName: 'create_record',
  arguments: [
    { name: 'title', source: { kind: 'input' as const } },
    { name: 'body', source: { kind: 'result_text' as const, stepId: 's0' } },
    { name: 'note', source: { kind: 'judge_reason' as const, stepId: 's1' } },
    { name: 'priority', source: { kind: 'literal' as const, value: 2 } },
  ],
};

function build() {
  const result = buildWorkflowPlan({
    instruction: 'Continue only when the recording shows a reproducible problem.',
    modelConnectionId: 'model_connection',
    read: READ,
    write: WRITE,
  });
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

describe('generic workflow plan', () => {
  it('builds the fixed guard, read, judgment, condition, write, and stop steps', () => {
    const plan = build();
    expect(plan.steps.map((step) => step.type)).toEqual([
      'mcp',
      'judge',
      'condition',
      'mcp',
      'stop',
      'stop',
    ]);
    expect(plan.start).toBe('s0');
    expect(workflowPlanToolName('s0')).toBe('step.s0');
    expect(validateWorkflowPlan(plan)).toEqual({ ok: true, value: plan });

    const flow = workflowPlanFlow(
      plan,
      new Map([
        ['read_connection', 'Reads'],
        ['write_connection', 'Writes'],
      ]),
    );
    expect(flow.map((step) => step.title)).toEqual([
      'Read search_records',
      'Tool-free model judgment',
      'Continue if decision is true',
      'Write create_record',
      'Stop · completed',
      'Stop · skipped',
    ]);
    expect(flow[1]?.detail).toContain('model_connection');
    expect(flow[3]?.detail).toContain('priority ← literal 2');
  });

  it('compiles one static, confined script with no provider or issue-specific code', () => {
    const source = compileWorkflowPlanSource(build());
    expect(source).toContain('tools.step["s0"]');
    expect(source).toContain('tools.agent.judge');
    expect(source).toContain('tools.step["s3"]');
    expect(source).toContain('text.trim().length === 0');
    expect(source).toContain('stepId:');
    expect(source).toContain('reason:');
    for (const forbidden of [
      'fetch(',
      'import ',
      'require(',
      'eval(',
      'new Function',
      'apiKey',
      'Authorization',
      'issues.create',
      'destination',
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it('supports a write-only plan and rejects unsupported source references', () => {
    const writeOnly = buildWorkflowPlan({
      instruction: 'Write only when the recording is usable.',
      modelConnectionId: 'model_connection',
      read: null,
      write: {
        connectionId: 'write_connection',
        toolName: 'create_record',
        arguments: [{ name: 'title', source: { kind: 'input' } }],
      },
    });
    expect(writeOnly.ok).toBe(true);
    const source = compileWorkflowPlanSource(writeOnly.ok ? writeOnly.value : build());
    expect(source).not.toContain('tools.step["s0"]');
    expect(source).toContain('tools.step["s3"]');

    const invalid = buildWorkflowPlan({
      instruction: 'Invalid read source.',
      modelConnectionId: 'model_connection',
      read: {
        connectionId: 'read_connection',
        toolName: 'search_records',
        arguments: [{ name: 'query', source: { kind: 'result_text', stepId: 's0' } }],
      },
      write: null,
    });
    expect(invalid.ok).toBe(false);
  });

  it('supports result_field and session_frame sources for screenshot attachment steps', () => {
    const plan = {
      version: 1 as const,
      start: 'save',
      steps: [
        {
          id: 'save',
          type: 'mcp' as const,
          connectionId: 'linear',
          toolName: 'save_issue',
          mode: 'write' as const,
          arguments: [{ name: 'title', source: { kind: 'literal' as const, value: 'Bug' } }],
          next: 'attach',
        },
        {
          id: 'attach',
          type: 'mcp' as const,
          connectionId: 'linear',
          toolName: 'create_attachment',
          mode: 'write' as const,
          arguments: [
            {
              name: 'issue',
              source: { kind: 'result_field' as const, stepId: 'save', field: 'id' },
            },
            {
              name: 'base64Content',
              source: { kind: 'session_frame' as const, index: 1, part: 'base64' as const },
            },
            {
              name: 'sha256',
              source: { kind: 'session_frame' as const, index: 1, part: 'sha256' as const },
            },
            {
              name: 'filename',
              source: { kind: 'session_frame' as const, index: 1, part: 'filename' as const },
            },
            { name: 'contentType', source: { kind: 'literal' as const, value: 'image/png' } },
          ],
          next: 'done',
        },
        { id: 'done', type: 'stop' as const, outcome: 'completed' as const, reason: 'Done.' },
      ],
    };
    const validated = validateWorkflowPlan(plan);
    expect(validated.ok).toBe(true);
    const source = compileWorkflowPlanSource(validated.ok ? validated.value : plan);
    expect(source).toContain('resultField("save", "id")');
    expect(source).toContain('__highlite_frame_v1__:1:base64');
    expect(source).toContain('__highlite_frame_v1__:1:sha256');
    expect(source).toContain('frame-01.png');

    expect(
      validateWorkflowPlan({
        ...plan,
        steps: plan.steps.map((step) =>
          step.id === 'attach'
            ? {
                ...step,
                arguments: [
                  {
                    name: 'issue',
                    source: { kind: 'result_field', stepId: 'save', field: '../id' },
                  },
                ],
              }
            : step,
        ),
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowPlan({
        ...plan,
        steps: plan.steps.map((step) =>
          step.id === 'attach'
            ? {
                ...step,
                arguments: [
                  {
                    name: 'base64Content',
                    source: { kind: 'session_frame', index: 25, part: 'base64' },
                  },
                ],
              }
            : step,
        ),
      }).ok,
    ).toBe(false);
  });

  it('supports a hybrid deterministic and bounded agent plan', () => {
    const plan = {
      version: 1 as const,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'agent' as const,
          connectionId: 'model_connection',
          instruction: 'Inspect the selected frames and attach the most relevant one to the issue.',
          contextStepId: null,
          tools: [
            {
              connectionId: 'write_connection',
              toolName: 'save_issue',
              mode: 'write' as const,
            },
            {
              connectionId: 'read_connection',
              toolName: 'search_records',
              mode: 'read' as const,
            },
          ],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp' as const,
          connectionId: 'write_connection',
          toolName: 'create_record',
          mode: 'write' as const,
          arguments: [
            { name: 'title', source: { kind: 'input' as const } },
            { name: 'body', source: { kind: 'result_text' as const, stepId: 's0' } },
          ],
          next: 's2',
        },
        { id: 's2', type: 'stop' as const, outcome: 'completed' as const, reason: 'Done.' },
      ],
    };
    const validated = validateWorkflowPlan(plan);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validateWorkflowPlan(validated.value)).toEqual(validated);
    const source = compileWorkflowPlanSource(validated.value);
    expect(source).toContain('tools.agent.run');
    expect(source).toContain('step: "s0"');
    expect(source).toContain('tools.step["s1"]');
    expect(source).toContain('results["s0"]');
    const flow = workflowPlanFlow(validated.value);
    expect(flow[0]).toMatchObject({ type: 'agent', title: 'Bounded agent action' });
    expect(flow[0]?.detail).toContain('write write_connection · save_issue');

    expect(
      validateWorkflowPlan({
        ...plan,
        steps: plan.steps.map((step) => (step.id === 's0' ? { ...step, tools: [] } : step)),
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowPlan({
        ...plan,
        steps: plan.steps.map((step) =>
          step.id === 's0'
            ? {
                ...step,
                tools: Array.from({ length: 9 }, (_, index) => ({
                  connectionId: 'write_connection',
                  toolName: `tool_${index}`,
                  mode: 'read' as const,
                })),
              }
            : step,
        ),
      }).ok,
    ).toBe(false);
  });

  it('rejects malformed, backward, duplicate, or extra plans', () => {
    const plan = build();
    expect(validateWorkflowPlan({ ...plan, version: 2 }).ok).toBe(false);
    expect(validateWorkflowPlan({ ...plan, extra: true }).ok).toBe(false);
    expect(
      validateWorkflowPlan({
        ...plan,
        steps: [{ ...plan.steps[0]!, next: 's0' }, ...plan.steps.slice(1)],
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowPlan({
        ...plan,
        steps: [plan.steps[0]!, { ...plan.steps[1]!, id: 's0' }, ...plan.steps.slice(2)],
      }).ok,
    ).toBe(false);
    expect(
      validateWorkflowPlan({
        ...plan,
        steps: plan.steps.map((step) =>
          step.type === 'mcp'
            ? {
                ...step,
                arguments: [{ name: '__proto__', source: { kind: 'input' } }],
              }
            : step,
        ),
      }).ok,
    ).toBe(false);
    expect(validateWorkflowPlan({ ...plan, steps: plan.steps.slice(0, -1) }).ok).toBe(false);
  });

  it('accepts a multi-branch graph but rejects a data source not guaranteed on every path', () => {
    const branch = {
      version: 1 as const,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'judge' as const,
          connectionId: 'model',
          instruction: 'Continue?',
          contextStepId: null,
          next: 's1',
        },
        {
          id: 's1',
          type: 'condition' as const,
          sourceStepId: 's0',
          path: 'decision' as const,
          equals: true,
          trueNext: 's2',
          falseNext: 's4',
        },
        {
          id: 's2',
          type: 'mcp' as const,
          connectionId: 'read',
          toolName: 'search_records',
          mode: 'read' as const,
          arguments: [{ name: 'query', source: { kind: 'input' as const } }],
          next: 's3',
        },
        { id: 's3', type: 'stop' as const, outcome: 'completed' as const, reason: 'True.' },
        {
          id: 's4',
          type: 'mcp' as const,
          connectionId: 'write',
          toolName: 'create_record',
          mode: 'write' as const,
          arguments: [
            { name: 'title', source: { kind: 'input' as const } },
            { name: 'body', source: { kind: 'result_text' as const, stepId: 's2' } },
          ],
          next: 's5',
        },
        { id: 's5', type: 'stop' as const, outcome: 'completed' as const, reason: 'False.' },
      ],
    };
    expect(validateWorkflowPlan(branch).ok).toBe(false);
    const repaired = {
      ...branch,
      steps: branch.steps.map((step) =>
        step.id === 's4'
          ? {
              ...step,
              arguments: [
                { name: 'title', source: { kind: 'input' } },
                { name: 'body', source: { kind: 'literal', value: 'branch fallback' } },
              ],
            }
          : step,
      ),
    };
    expect(validateWorkflowPlan(repaired).ok).toBe(true);
  });

  it('rejects an oversized reachable call budget with a clear error', () => {
    const steps: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 21; index += 1) {
      steps.push({
        id: `s${index}`,
        type: 'mcp',
        connectionId: 'read',
        toolName: 'search_records',
        mode: 'read',
        arguments: [{ name: 'query', source: { kind: 'input' } }],
        next: `s${index + 1}`,
      });
    }
    steps.push({ id: 's21', type: 'stop', outcome: 'completed', reason: 'Done.' });
    const result = validateWorkflowPlan({ version: 1, start: 's0', steps });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('shared per-run budget');
  });

  it('binds the grant to the exact plan, input, run, permit, and tool authority', async () => {
    const plan = build();
    const key = 'k'.repeat(43);
    const grant = {
      version: 1,
      tools: [
        { name: 'step.s0', alias: 'mcp_0_search_records', readOnly: true },
        { name: 'step.s3', alias: 'mcp_1_create_record', readOnly: false },
      ],
    };
    const input = {
      runId: 'run_123',
      permit: 'permit-1234567890',
      input: 'The setting reverted.',
      plan,
      grant,
    };
    const signed = await signWorkflowPlanGrant(key, input);
    expect(await workflowPlanGrantMatches(key, input, signed.digest, signed.signature)).toBe(true);
    expect(
      await workflowPlanGrantMatches('x'.repeat(43), input, signed.digest, signed.signature),
    ).toBe(false);

    for (const changed of [
      { ...input, runId: 'run_other' },
      { ...input, permit: 'other-permit-123456' },
      { ...input, input: 'altered' },
      { ...input, plan: { ...plan, steps: plan.steps.slice(1) } },
      {
        ...input,
        grant: {
          ...grant,
          tools: [{ ...grant.tools[0]!, alias: 'mcp_changed' }, grant.tools[1]!],
        },
      },
    ]) {
      expect(await workflowPlanGrantMatches(key, changed, signed.digest, signed.signature)).toBe(
        false,
      );
    }
    expect(WORKFLOW_PLAN_ACTION.id).toBe('workflow-plan');
    expect(await workflowPlanDigest(plan)).toMatch(/^[a-f0-9]{64}$/);
  });
});
