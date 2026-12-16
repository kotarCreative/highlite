import { describe, expect, it } from 'vitest';

import {
  applyAuthoringPatch,
  authoringDraftFromPlan,
  authoringPatchPayload,
  authoringPatchToolShortlist,
  parseAuthoringPatch,
} from './workflowPatch';
import { buildWorkflowPlanFromDraft, validateAuthoringDraftTools } from './workflowAuthoring';
import type { AuthoringToolDescriptor } from './workflowAuthoring';
import type { WorkflowPlan } from './workflowPlan';

const LINEAR_DESCRIPTOR: AuthoringToolDescriptor = {
  connectionId: 'linear-conn',
  connectionName: 'Linear',
  toolName: 'save_issue',
  description: 'Create or update an issue. Omit id to create.',
  inputSchema: {
    type: 'object',
    properties: {
      team: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
    },
    required: ['team', 'title'],
    additionalProperties: false,
  },
  mode: 'write',
};

const READ_DESCRIPTOR: AuthoringToolDescriptor = {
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
  mode: 'read',
};

function conditionalLinearPlan(): WorkflowPlan {
  return {
    version: 1,
    start: 's0',
    steps: [
      {
        id: 's0',
        type: 'judge',
        connectionId: 'judge-conn',
        instruction: 'Does the recording show a bug?',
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
        connectionId: 'linear-conn',
        toolName: 'save_issue',
        mode: 'write',
        arguments: [
          { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
          { name: 'title', source: { kind: 'input' } },
          { name: 'description', source: { kind: 'input' } },
        ],
        next: 's3',
      },
      { id: 's3', type: 'stop', outcome: 'completed', reason: 'Created the Linear issue.' },
      { id: 's4', type: 'stop', outcome: 'skipped', reason: 'Recording did not show a bug.' },
    ],
  };
}

describe('bounded workflow patches', () => {
  it('adds a tool-free title judge on only the true branch and maps only the title', () => {
    const basePlan = conditionalLinearPlan();
    const base = authoringDraftFromPlan(basePlan);
    expect(base.steps[0]).toEqual({
      id: 's0',
      type: 'judge',
      instruction: 'Does the recording show a bug?',
      contextStepId: null,
      next: 's1',
    });
    expect(base.steps[2]).toMatchObject({ id: 's2', type: 'mcp' });
    expect(base.steps[2]).not.toHaveProperty('mode');

    const parsed = parseAuthoringPatch(
      JSON.stringify({
        operations: [
          {
            op: 'insert_after',
            anchorId: 's1',
            edge: 'true',
            steps: [
              {
                id: 's5',
                type: 'judge',
                instruction: 'Write a concise Linear issue title based on what failed.',
                contextStepId: null,
                next: 's2',
              },
            ],
          },
          {
            op: 'replace',
            step: {
              id: 's2',
              type: 'mcp',
              connectionId: 'linear-conn',
              toolName: 'save_issue',
              arguments: [
                { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
                { name: 'title', source: { kind: 'judge_reason', stepId: 's5' } },
                { name: 'description', source: { kind: 'input' } },
              ],
              next: 's3',
            },
          },
        ],
        reason: 'Add a title judge on the true branch.',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const applied = applyAuthoringPatch(base, parsed.value);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.value.steps.map((step) => step.id)).toEqual([
      's0',
      's1',
      's5',
      's2',
      's3',
      's4',
    ]);

    const checked = validateAuthoringDraftTools(applied.value, [LINEAR_DESCRIPTOR]);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const built = buildWorkflowPlanFromDraft(checked.value, [LINEAR_DESCRIPTOR], 'judge-conn');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const steps = new Map(built.value.steps.map((step) => [step.id, step]));
    expect(steps.get('s0')).toEqual(basePlan.steps[0]);
    expect(steps.get('s1')).toEqual({
      ...basePlan.steps[1],
      trueNext: 's5',
    });
    expect(steps.get('s5')).toEqual({
      id: 's5',
      type: 'judge',
      connectionId: 'judge-conn',
      instruction: 'Write a concise Linear issue title based on what failed.',
      contextStepId: null,
      next: 's2',
    });
    const issue = steps.get('s2');
    expect(issue).toMatchObject({
      type: 'mcp',
      mode: 'write',
      connectionId: 'linear-conn',
      toolName: 'save_issue',
      next: 's3',
      arguments: [
        { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
        { name: 'title', source: { kind: 'judge_reason', stepId: 's5' } },
        { name: 'description', source: { kind: 'input' } },
      ],
    });
    expect(steps.get('s3')).toEqual(basePlan.steps[3]);
    expect(steps.get('s4')).toEqual(basePlan.steps[4]);
    expect(built.value.steps.find((step) => step.id === 's1')).toMatchObject({
      falseNext: 's4',
      sourceStepId: 's0',
    });
  });

  it('maps canonical result_text back to an authoring read_result source', () => {
    const draft = authoringDraftFromPlan({
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'search-conn',
          toolName: 'search_records',
          mode: 'read',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: 'linear-conn',
          toolName: 'save_issue',
          mode: 'write',
          arguments: [
            { name: 'title', source: { kind: 'result_text', stepId: 's0' } },
            { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
          ],
          next: 's2',
        },
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    });
    expect(draft.steps[1]).toMatchObject({
      arguments: [
        { name: 'title', source: { kind: 'read_result', stepId: 's0' } },
        { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
      ],
    });
  });

  it('rejects a whole-plan rewrite and malformed or out-of-bounds operations', () => {
    const basePlan = conditionalLinearPlan();
    expect(parseAuthoringPatch(JSON.stringify(basePlan)).ok).toBe(false);
    expect(
      parseAuthoringPatch(
        JSON.stringify({
          operations: [{ op: 'replace', step: basePlan.steps[0], extra: true }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseAuthoringPatch(
        JSON.stringify({
          operations: Array.from({ length: 17 }, () => ({ op: 'remove', stepId: 's3' })),
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseAuthoringPatch(
        JSON.stringify({
          operations: [{ op: 'replace', step: { ...basePlan.steps[0], type: 'stop' } }],
        }),
      ).ok,
    ).toBe(false);
  });

  it('applies only bounded replace, insert, and remove operations', () => {
    const base = authoringDraftFromPlan(conditionalLinearPlan());
    const replaceUnknown = parseAuthoringPatch(
      JSON.stringify({
        operations: [
          {
            op: 'replace',
            step: {
              id: 's9',
              type: 'stop',
              outcome: 'completed',
              reason: 'Missing id.',
            },
          },
        ],
      }),
    );
    expect(replaceUnknown.ok).toBe(true);
    if (replaceUnknown.ok) {
      expect(applyAuthoringPatch(base, replaceUnknown.value).ok).toBe(false);
    }

    const insertExistingId = parseAuthoringPatch(
      JSON.stringify({
        operations: [
          {
            op: 'insert_after',
            anchorId: 's1',
            edge: 'true',
            steps: [
              {
                id: 's2',
                type: 'judge',
                instruction: 'Duplicated id.',
                contextStepId: null,
                next: 's2',
              },
            ],
          },
        ],
      }),
    );
    expect(insertExistingId.ok).toBe(true);
    if (insertExistingId.ok) {
      expect(applyAuthoringPatch(base, insertExistingId.value).ok).toBe(false);
    }

    const insertWrongBranch = parseAuthoringPatch(
      JSON.stringify({
        operations: [
          {
            op: 'insert_after',
            anchorId: 's1',
            steps: [
              {
                id: 's5',
                type: 'judge',
                instruction: 'No branch selected.',
                contextStepId: null,
                next: 's2',
              },
            ],
          },
        ],
      }),
    );
    expect(insertWrongBranch.ok).toBe(true);
    if (insertWrongBranch.ok) {
      expect(applyAuthoringPatch(base, insertWrongBranch.value).ok).toBe(false);
    }

    const insertWrongTarget = parseAuthoringPatch(
      JSON.stringify({
        operations: [
          {
            op: 'insert_after',
            anchorId: 's1',
            edge: 'true',
            steps: [
              {
                id: 's5',
                type: 'judge',
                instruction: 'Drops the old target.',
                contextStepId: null,
                next: 's4',
              },
            ],
          },
        ],
      }),
    );
    expect(insertWrongTarget.ok).toBe(true);
    if (insertWrongTarget.ok) {
      expect(applyAuthoringPatch(base, insertWrongTarget.value).ok).toBe(false);
    }

    const linear = authoringDraftFromPlan({
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'search-conn',
          toolName: 'search_records',
          mode: 'read',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: 'linear-conn',
          toolName: 'save_issue',
          mode: 'write',
          arguments: [{ name: 'title', source: { kind: 'input' } }],
          next: 's2',
        },
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    });
    const remove = parseAuthoringPatch(
      JSON.stringify({ operations: [{ op: 'remove', stepId: 's1' }] }),
    );
    expect(remove.ok).toBe(true);
    if (!remove.ok) return;
    const removed = applyAuthoringPatch(linear, remove.value);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.value.steps.map((step) => step.id)).toEqual(['s0', 's2']);
    expect(removed.value.steps[0]).toMatchObject({ id: 's0', next: 's2' });

    const referenced = authoringDraftFromPlan({
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: 'search-conn',
          toolName: 'search_records',
          mode: 'read',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: 'linear-conn',
          toolName: 'save_issue',
          mode: 'write',
          arguments: [{ name: 'title', source: { kind: 'result_text', stepId: 's0' } }],
          next: 's2',
        },
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    });
    const removeReferenced = parseAuthoringPatch(
      JSON.stringify({ operations: [{ op: 'remove', stepId: 's0' }] }),
    );
    expect(removeReferenced.ok).toBe(true);
    if (removeReferenced.ok) {
      expect(applyAuthoringPatch(referenced, removeReferenced.value).ok).toBe(false);
    }
    const removeCondition = parseAuthoringPatch(
      JSON.stringify({ operations: [{ op: 'remove', stepId: 's1' }] }),
    );
    expect(removeCondition.ok).toBe(true);
    if (removeCondition.ok) {
      expect(applyAuthoringPatch(base, removeCondition.value).ok).toBe(false);
    }
  });

  it('builds a patch payload with the saved plan and bounded tool metadata', () => {
    const base = authoringDraftFromPlan(conditionalLinearPlan());
    const descriptors = [LINEAR_DESCRIPTOR, READ_DESCRIPTOR];
    const shortlist = authoringPatchToolShortlist(
      descriptors,
      'Use a specific issue title based on what failed.',
      base,
    );
    expect(shortlist.matches.map((tool) => tool.toolName)).toContain('save_issue');
    const payload = authoringPatchPayload({
      provider: 'openai',
      model: 'patch-model',
      instruction: 'Use a specific issue title based on what failed.',
      prompt: 'Create a bug issue when needed.',
      base,
      descriptors,
      judgeAvailable: true,
      shortlist,
    });
    expect(payload).toMatchObject({
      model: 'patch-model',
      response_format: { type: 'json_object' },
    });
    const messages = (payload as { messages: Array<{ role: string; content: string }> }).messages;
    expect(messages[0]?.content).toContain('insert_after');
    expect(messages[0]?.content).toContain('judge_reason');
    expect(messages[0]?.content).toContain('Do not return a full plan');
    expect(messages[0]?.content).toContain('frame captions and narration/transcript segments');
    expect(messages[0]?.content).toContain('built-in empty-input guard');
    const user = JSON.parse(messages.at(-1)!.content) as {
      instruction: string;
      prompt: string;
      plan: { steps: Array<{ id: string }> };
      tools: Array<{ toolName: string }>;
    };
    expect(user.instruction).toBe('Use a specific issue title based on what failed.');
    expect(user.prompt).toBe('Create a bug issue when needed.');
    expect(user.plan.steps.map((step) => step.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(user.tools.map((tool) => tool.toolName)).toContain('save_issue');

    const anthropic = authoringPatchPayload({
      provider: 'anthropic',
      model: 'patch-model',
      instruction: 'Use a specific issue title based on what failed.',
      prompt: 'Create a bug issue when needed.',
      base,
      descriptors,
      judgeAvailable: true,
      shortlist,
    });
    expect(anthropic).not.toHaveProperty('response_format');
    expect(anthropic?.system).toContain('insert_after');
  });
});
