import { describe, expect, it, vi } from 'vitest';

import { buildWorkflowPlan, validateWorkflowPlan } from '../../../convex/automations/workflowPlan';
import type { WorkflowPlan } from '../../../convex/automations/workflowPlan';
import {
  DEFAULT_SYNTHETIC_INPUT,
  defaultSimulationMocks,
  simulateWorkflowPlan,
} from './workflow-simulation';

function planFrom(value: unknown): WorkflowPlan {
  const result = validateWorkflowPlan(value);
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

function standardPlan(): WorkflowPlan {
  const result = buildWorkflowPlan({
    instruction: 'Continue only for a reproducible problem.',
    modelConnectionId: 'model-1',
    read: {
      connectionId: 'read-1',
      toolName: 'search_records',
      arguments: [{ name: 'query', source: { kind: 'input' } }],
    },
    write: {
      connectionId: 'write-1',
      toolName: 'create_record',
      arguments: [
        { name: 'title', source: { kind: 'input' } },
        { name: 'summary', source: { kind: 'result_text', stepId: 's0' } },
      ],
    },
  });
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

describe('workflow simulation mocks', () => {
  it('creates deterministic editable defaults for every mockable step', () => {
    const plan = standardPlan();
    const mocks = defaultSimulationMocks(plan);

    expect(mocks.input).toBe(DEFAULT_SYNTHETIC_INPUT);
    expect(JSON.parse(mocks.toolResults.s0!)).toEqual({
      id: 'mock-s0',
      ok: true,
      tool: 'search_records',
      summary: 'Synthetic read response for search_records.',
    });
    expect(mocks.judgments.s1).toEqual({
      decision: true,
      reason: 'Synthetic judgment for s1.',
    });
    expect(mocks.agentResults).toEqual({});
  });

  it('follows the completed path with default mocks and resolves arguments', () => {
    const plan = standardPlan();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const result = simulateWorkflowPlan(plan);

    expect(result.status).toBe('completed');
    expect(result.reason).toBe('Approved write completed.');
    expect(result.stopStepId).toBe('s4');
    expect(result.emptyInput).toBe(false);
    expect(result.trace.map((entry) => entry.stepId)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(result.trace[0]?.arguments).toEqual({ query: DEFAULT_SYNTHETIC_INPUT });
    expect(result.trace[0]?.summary).toContain('Mock read response used');
    expect(result.trace[1]?.decision).toBe(true);
    expect(result.trace[2]?.branch).toBe('True');
    expect(result.trace[2]?.nextStepId).toBe('s3');
    expect(result.trace[3]?.arguments).toEqual({
      title: DEFAULT_SYNTHETIC_INPUT,
      summary: defaultSimulationMocks(plan).toolResults.s0,
    });
    expect(result.trace[4]?.summary).toBe('Stop · completed');
    expect(result.trace[4]?.output).toBe('Approved write completed.');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('follows the skipped branch and never visits the write when judgment is false', () => {
    const plan = standardPlan();

    const result = simulateWorkflowPlan(plan, {
      input: 'Synthetic checkout note',
      judgments: {
        s1: { decision: false, reason: 'Not reproducible.' },
      },
    });

    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('Model declined or input was empty.');
    expect(result.stopStepId).toBe('s5');
    expect(result.trace.map((entry) => entry.stepId)).toEqual(['s0', 's1', 's2', 's5']);
    expect(result.trace[1]).toMatchObject({
      decision: false,
      output: 'Not reproducible.',
    });
    expect(result.trace[1]?.summary).toMatch(/^Mock judgment: false · context length \d+\.$/);
    expect(result.trace[2]).toMatchObject({
      branch: 'False',
      nextStepId: 's5',
      summary: 'Decision false · took the False branch.',
    });
    expect(result.trace.some((entry) => entry.stepId === 's3')).toBe(false);
  });

  it('uses the empty-input guard before any graph step', () => {
    const plan = standardPlan();
    const result = simulateWorkflowPlan(plan, { input: '   \n\t ' });

    expect(result).toEqual({
      status: 'skipped',
      reason: 'Model declined or input was empty.',
      stopStepId: null,
      emptyInput: true,
      trace: [],
    });
  });

  it('returns the generic empty reason when the plan has no skipped stop', () => {
    const plan = planFrom({
      version: 1,
      start: 'a0',
      steps: [
        {
          id: 'a0',
          type: 'agent',
          connectionId: 'model-1',
          instruction: 'Summarize the recording.',
          contextStepId: null,
          tools: [{ connectionId: 'read-1', toolName: 'search', mode: 'read' }],
          next: 'done',
        },
        { id: 'done', type: 'stop', outcome: 'completed', reason: 'Summarized.' },
      ],
    });

    const result = simulateWorkflowPlan(plan, { input: '' });
    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('empty');
    expect(result.emptyInput).toBe(true);
  });

  it('resolves result fields and frame placeholders without loading frame bytes', () => {
    const plan = planFrom({
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'lookup',
          mode: 'read',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'attach',
          mode: 'write',
          arguments: [
            { name: 'id', source: { kind: 'result_field', stepId: 's0', field: 'issueId' } },
            { name: 'flag', source: { kind: 'literal', value: true } },
            { name: 'frameName', source: { kind: 'session_frame', index: 3, part: 'filename' } },
            { name: 'frameHash', source: { kind: 'session_frame', index: 2, part: 'sha256' } },
          ],
          next: 'done',
        },
        { id: 'done', type: 'stop', outcome: 'completed', reason: 'Attached.' },
      ],
    });

    const result = simulateWorkflowPlan(plan, {
      input: 'hello',
      toolResults: { s0: '{"issueId":"ISS-42"}' },
    });

    expect(result.status).toBe('completed');
    expect(result.trace[1]?.arguments).toEqual({
      id: 'ISS-42',
      flag: true,
      frameName: 'frame-03.png',
      frameHash: '[selected frame 2 sha256 not loaded]',
    });

    const invalidJson = simulateWorkflowPlan(plan, { input: 'hello', toolResults: { s0: 'oops' } });
    expect(invalidJson.trace[1]?.arguments?.id).toBe('');
  });

  it('binds mock judgment reasons into later read arguments', () => {
    const plan = planFrom({
      version: 1,
      start: 'j0',
      steps: [
        {
          id: 'j0',
          type: 'judge',
          connectionId: 'model-1',
          instruction: 'Decide whether to annotate.',
          contextStepId: null,
          next: 'r0',
        },
        {
          id: 'r0',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'note',
          mode: 'read',
          arguments: [{ name: 'note', source: { kind: 'judge_reason', stepId: 'j0' } }],
          next: 'done',
        },
        { id: 'done', type: 'stop', outcome: 'completed', reason: 'Noted.' },
      ],
    });

    const result = simulateWorkflowPlan(plan, {
      judgments: { j0: { decision: true, reason: 'Keep this reason' } },
    });

    expect(result.trace[1]?.arguments).toEqual({ note: 'Keep this reason' });
  });

  it('binds mocked agent text into later read arguments', () => {
    const plan = planFrom({
      version: 1,
      start: 'a0',
      steps: [
        {
          id: 'a0',
          type: 'agent',
          connectionId: 'model-1',
          instruction: 'Choose the relevant frame.',
          contextStepId: null,
          tools: [{ connectionId: 'read-1', toolName: 'search', mode: 'read' }],
          next: 'r0',
        },
        {
          id: 'r0',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'post',
          mode: 'read',
          arguments: [{ name: 'summary', source: { kind: 'result_text', stepId: 'a0' } }],
          next: 'done',
        },
        { id: 'done', type: 'stop', outcome: 'completed', reason: 'Posted.' },
      ],
    });

    const result = simulateWorkflowPlan(plan, { agentResults: { a0: 'Agent selection' } });

    expect(result.trace[0]?.output).toBe('Agent selection');
    expect(result.trace[1]?.arguments).toEqual({ summary: 'Agent selection' });
  });

  it('truncates synthetic input and mock output to canonical plan bounds', () => {
    const plan = standardPlan();
    const longInput = 'x'.repeat(5_000);
    const longResult = 'y'.repeat(9_000);

    const result = simulateWorkflowPlan(plan, {
      input: longInput,
      toolResults: { s0: longResult },
      judgments: { s1: { decision: true, reason: 'r'.repeat(9_000) } },
    });

    expect(String(result.trace[0]?.arguments?.query)).toHaveLength(4_000);
    expect(result.trace[0]?.output).toHaveLength(8_000);
    expect(String(result.trace[3]?.arguments?.summary)).toHaveLength(4_000);
    expect(result.trace[1]?.output).toHaveLength(8_000);
  });

  it('fails locally on missing steps, loops, and over-bound graphs', () => {
    const missing: WorkflowPlan = {
      version: 1,
      start: 'missing',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'search',
          mode: 'read',
          arguments: [],
          next: 'done',
        },
        { id: 'done', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    };
    expect(simulateWorkflowPlan(missing).status).toBe('failed');
    expect(simulateWorkflowPlan(missing).reason).toBe('unknown_step');

    const loop: WorkflowPlan = {
      version: 1,
      start: 'a',
      steps: [
        {
          id: 'a',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'search',
          mode: 'read',
          arguments: [],
          next: 'b',
        },
        {
          id: 'b',
          type: 'mcp',
          connectionId: 'read-1',
          toolName: 'search',
          mode: 'read',
          arguments: [],
          next: 'a',
        },
      ],
    };
    const loopResult = simulateWorkflowPlan(loop);
    expect(loopResult.status).toBe('failed');
    expect(loopResult.reason).toBe('step_limit');
    expect(loopResult.trace.map((entry) => entry.stepId)).toEqual(['a', 'b', 'a']);
  });
});
