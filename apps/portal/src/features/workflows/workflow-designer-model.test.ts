import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import { buildWorkflowPlan, workflowPlanFlow } from '../../../convex/automations/workflowPlan';
import {
  buildDesignRequestArgs,
  canAddDesignTurn,
  canRedoDesignerHistory,
  canUndoDesignerHistory,
  createAnswerTurn,
  createChangeTurn,
  currentDesignerVersion,
  designContextSignature,
  designPreviewPlan,
  designSaveBlockedReason,
  designSaveEligible,
  emptyDesignerHistory,
  isCurrentDesignContext,
  isDesignUnresolved,
  MAX_DESIGN_ANSWER,
  MAX_DESIGN_QUESTION,
  MAX_DESIGN_TURNS,
  MAX_DESIGN_VERSIONS,
  parseDesignResponse,
  planStepForSelection,
  pushDesignerHistory,
  redoDesignerHistory,
  selectDesignerHistory,
  undoDesignerHistory,
} from './workflow-designer-model';
import type {
  DesignPlanResult,
  DesignerChatMessage,
  DesignerVersion,
} from './workflow-designer-model';
import type { BuilderState } from './plan-workflow-model';

const modelId = 'model-1' as Id<'integrations'>;
const toolId = 'tool-1' as Id<'integrations'>;

const planOutput = buildWorkflowPlan({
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
    arguments: [{ name: 'title', source: { kind: 'input' } }],
  },
});
if (!planOutput.ok) throw new Error(planOutput.message);
const plan = planOutput.value;
const steps = workflowPlanFlow(plan);
const result: DesignPlanResult = { plan, steps, judgeIncluded: false };

const builder: BuilderState = {
  prompt: 'Create a record when the bug repeats.',
  modelId,
  model: 'gpt-author',
  judgeModelId: null,
  judgeModel: null,
  connectionIds: [toolId],
};

function version(id: string, label = id): DesignerVersion {
  const messages: DesignerChatMessage[] = [
    { id: `message-${id}`, role: 'user', kind: 'change', text: label },
  ];
  return {
    id,
    label,
    result,
    builder,
    outline: null,
    turns: [],
    messages,
    generatedFromSaved: false,
    patchBase: null,
    patchedSteps: null,
  };
}

describe('designer response normalization', () => {
  it('parses a ready envelope and a plain existing generation result', () => {
    expect(parseDesignResponse({ kind: 'ready', plan, steps, judgeIncluded: true })).toEqual({
      kind: 'ready',
      plan,
      steps,
      judgeIncluded: true,
    });
    expect(parseDesignResponse({ plan, steps, judgeIncluded: false })).toEqual({
      kind: 'ready',
      plan,
      steps,
      judgeIncluded: false,
    });
    expect(parseDesignResponse({ kind: 'ready', plan, steps })).toMatchObject({
      kind: 'ready',
      judgeIncluded: true,
    });
  });

  it('accepts a bare plan as a ready result without flow steps', () => {
    const parsed = parseDesignResponse(plan);
    expect(parsed.kind).toBe('ready');
    if (parsed.kind === 'ready') {
      expect(parsed.plan).toBe(plan);
      expect(parsed.steps).toEqual([]);
    }
  });

  it('parses clarification questions, suggested choices, and outline state', () => {
    const parsed = parseDesignResponse({
      kind: 'question',
      question: 'Which issue tracker should the workflow write to?',
      choices: ['Issue tracker', ' Issue tracker ', '', 42, 'None'],
      outline: [
        { label: 'Read the repeated failure', unresolved: false },
        { label: 'Create an issue', unresolved: true },
        { label: 'Bad shape', unresolved: 'yes' },
        { label: '' },
      ],
    });
    expect(parsed).toEqual({
      kind: 'question',
      question: 'Which issue tracker should the workflow write to?',
      choices: ['Issue tracker', 'None'],
      outline: [
        { label: 'Read the repeated failure', unresolved: false },
        { label: 'Create an issue', unresolved: true },
        { label: 'Bad shape', unresolved: false },
      ],
    });
  });

  it('rejects malformed responses instead of applying stale shapes', () => {
    expect(() => parseDesignResponse(null)).toThrow();
    expect(() => parseDesignResponse({ kind: 'question', question: '  ' })).toThrow();
    expect(() => parseDesignResponse({ kind: 'other', plan })).toThrow();
    expect(() => parseDesignResponse({ kind: 'ready', plan: {} })).toThrow();
  });
});

describe('designer turns and requests', () => {
  it('bounds clarification answers and builds a question/answer turn', () => {
    expect(createAnswerTurn('Which tool?', '  Issue tracker  ')).toEqual({
      question: 'Which tool?',
      answer: 'Issue tracker',
    });
    expect(createAnswerTurn('Which tool?', '   ')).toBeNull();
    expect(createAnswerTurn('Which tool?', 'x'.repeat(MAX_DESIGN_ANSWER + 1))).toBeNull();
    const longQuestion = 'q'.repeat(MAX_DESIGN_QUESTION + 20);
    expect(createAnswerTurn(longQuestion, 'Answer')?.question).toHaveLength(MAX_DESIGN_QUESTION);
  });

  it('includes the selected step context in change requests', () => {
    expect(
      createChangeTurn('Use a clearer title', { id: 's1', title: 'Write create_record' }),
    ).toEqual({
      question: 'Requested change to step s1 (Write create_record)',
      answer: 'Use a clearer title',
    });
    expect(createChangeTurn('Only mention the repeated bug')).toEqual({
      question: 'Requested change to the current plan',
      answer: 'Only mention the repeated bug',
    });
    expect(createChangeTurn('  ')).toBeNull();
    expect(createChangeTurn('x'.repeat(MAX_DESIGN_ANSWER + 1))).toBeNull();
  });

  it('caps conversational turns at twelve', () => {
    const turns = Array.from({ length: MAX_DESIGN_TURNS }, (_, index) => ({
      question: `Question ${index}`,
      answer: `Answer ${index}`,
    }));
    expect(canAddDesignTurn(turns.slice(0, MAX_DESIGN_TURNS - 1))).toBe(true);
    expect(canAddDesignTurn(turns)).toBe(false);
  });

  it('builds design args from the original prompt, turns, and optional base plan', () => {
    const turns = [{ question: 'Which tool?', answer: 'Issue tracker' }];
    const args = buildDesignRequestArgs({
      expectedOrgId: 'org-1',
      builder,
      turns,
      basePlan: plan,
    });
    expect(args).toEqual({
      expectedOrgId: 'org-1',
      prompt: builder.prompt,
      modelId,
      model: 'gpt-author',
      connectionIds: [toolId],
      judgeModelId: null,
      turns,
      basePlan: plan,
    });
    // Copies inputs so later chat mutations cannot alter an in-flight request.
    expect(args?.turns).not.toBe(turns);
    expect(args?.connectionIds).not.toBe(builder.connectionIds);
  });

  it('omits absent models/basePlan and refuses incomplete or over-limit requests', () => {
    const minimal: BuilderState = {
      ...builder,
      model: '  ',
      connectionIds: [toolId],
    };
    expect(
      buildDesignRequestArgs({ expectedOrgId: 'org-1', builder: minimal, turns: [] }),
    ).toBeNull();
    const noConnections = { ...builder, connectionIds: [] as Id<'integrations'>[] };
    expect(
      buildDesignRequestArgs({ expectedOrgId: 'org-1', builder: noConnections, turns: [] }),
    ).toBeNull();
    const tooMany = Array.from({ length: MAX_DESIGN_TURNS + 1 }, () => ({
      question: 'Q',
      answer: 'A',
    }));
    expect(buildDesignRequestArgs({ expectedOrgId: 'org-1', builder, turns: tooMany })).toBeNull();

    const withRuntime: BuilderState = {
      ...builder,
      judgeModelId: modelId,
      judgeModel: 'gpt-runtime',
    };
    const args = buildDesignRequestArgs({
      expectedOrgId: 'org-1',
      builder: withRuntime,
      turns: [],
    });
    expect(args).toMatchObject({ judgeModelId: modelId, judgeModel: 'gpt-runtime' });
    expect(args).not.toHaveProperty('basePlan');
    const noRuntimeModel = { ...builder, judgeModelId: modelId, judgeModel: null };
    expect(
      buildDesignRequestArgs({ expectedOrgId: 'org-1', builder: noRuntimeModel, turns: [] }),
    ).toBeNull();
  });

  it('fingerprints all design inputs including conversation context', () => {
    const base = {
      expectedOrgId: 'org-1',
      builder,
      turns: [{ question: 'Which tool?', answer: 'Issue tracker' }],
      basePlan: plan,
    };
    const signature = designContextSignature(base);
    expect(isCurrentDesignContext(signature, designContextSignature(base))).toBe(true);
    expect(
      isCurrentDesignContext(signature, designContextSignature({ ...base, basePlan: undefined })),
    ).toBe(false);
    expect(
      isCurrentDesignContext(
        signature,
        designContextSignature({
          ...base,
          turns: [{ question: 'Which tool?', answer: 'Other' }],
        }),
      ),
    ).toBe(false);
    expect(
      isCurrentDesignContext(
        signature,
        designContextSignature({ ...base, builder: { ...builder, model: 'other-model' } }),
      ),
    ).toBe(false);
  });

  it('resolves editable steps from the current plan result', () => {
    expect(planStepForSelection(result, 's1')).toMatchObject({ id: 's1' });
    expect(planStepForSelection(result, 'missing')).toBeNull();
    expect(planStepForSelection(null, 's1')).toBeNull();
  });
});

describe('bounded designer history', () => {
  it('supports undo, redo, and direct version selection within bounds', () => {
    let history = pushDesignerHistory(emptyDesignerHistory(), version('v1'));
    history = pushDesignerHistory(history, version('v2'));
    history = pushDesignerHistory(history, version('v3'));
    expect(history.index).toBe(2);
    expect(currentDesignerVersion(history)?.id).toBe('v3');
    expect(canUndoDesignerHistory(history)).toBe(true);

    const undone = undoDesignerHistory(history);
    expect(undone.version?.id).toBe('v2');
    expect(undone.history.index).toBe(1);
    expect(canRedoDesignerHistory(undone.history)).toBe(true);

    const redone = redoDesignerHistory(undone.history);
    expect(redone.version?.id).toBe('v3');
    expect(redoDesignerHistory(redone.history).version).toBeNull();

    const selected = selectDesignerHistory(history, 0);
    expect(selected.version?.id).toBe('v1');
    expect(selectDesignerHistory(history, 2).version).toBeNull();
    expect(selectDesignerHistory(history, 99).version).toBeNull();
    expect(selectDesignerHistory(history, 1).version?.id).toBe('v2');
  });

  it('drops the redo tail on a new plan and keeps a bounded window', () => {
    let history = pushDesignerHistory(emptyDesignerHistory(), version('v1'));
    history = pushDesignerHistory(history, version('v2'));
    history = undoDesignerHistory(history).history;
    history = pushDesignerHistory(history, version('v3'));
    expect(history.versions.map((entry) => entry.id)).toEqual(['v1', 'v3']);
    expect(history.index).toBe(1);

    for (let index = 0; index < MAX_DESIGN_VERSIONS + 4; index++) {
      history = pushDesignerHistory(history, version(`extra-${index}`));
    }
    expect(history.versions).toHaveLength(MAX_DESIGN_VERSIONS);
    expect(history.index).toBe(MAX_DESIGN_VERSIONS - 1);
    expect(history.versions.at(-1)?.id).toBe(`extra-${MAX_DESIGN_VERSIONS + 3}`);
    expect(history.versions[0]?.id).not.toBe('v1');
  });
});

describe('designer save protections', () => {
  it('hides an older plan while a clarification outline is unresolved', () => {
    const outline = [
      { label: 'Read the repeated failure', unresolved: false },
      { label: 'Create the issue', unresolved: true },
    ];
    const question = {
      question: 'Which issue tracker should receive the new issue?',
      choices: [],
      outline,
    };
    expect(isDesignUnresolved({ question: null, outline: null })).toBe(false);
    expect(isDesignUnresolved({ question, outline })).toBe(true);
    expect(isDesignUnresolved({ question: null, outline })).toBe(true);
    expect(designPreviewPlan({ plan: null, question: null, outline: null })).toBeNull();
    expect(designPreviewPlan({ plan, question, outline })).toBeNull();
    expect(designPreviewPlan({ plan, question: null, outline })).toBeNull();
    expect(designPreviewPlan({ plan, question: null, outline: null })).toBe(plan);
  });

  it('blocks saving for unresolved questions, pending requests, and stale plans', () => {
    const ready = {
      hasPlan: true,
      planCurrent: true,
      basicsValid: true,
      pending: false,
      unresolvedQuestion: false,
    };
    expect(designSaveEligible(ready)).toBe(true);
    expect(designSaveBlockedReason(ready)).toBeNull();

    expect(designSaveEligible({ ...ready, unresolvedQuestion: true })).toBe(false);
    expect(designSaveBlockedReason({ ...ready, unresolvedQuestion: true })).toContain(
      'Answer the designer’s question',
    );
    expect(designSaveEligible({ ...ready, pending: true })).toBe(false);
    expect(designSaveEligible({ ...ready, planCurrent: false })).toBe(false);
    expect(designSaveBlockedReason({ ...ready, planCurrent: false })).toContain('Inputs changed');
    expect(designSaveEligible({ ...ready, basicsValid: false })).toBe(false);
    expect(designSaveEligible({ ...ready, hasPlan: false })).toBe(false);
  });
});
