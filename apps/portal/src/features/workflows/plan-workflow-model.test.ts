import { describe, expect, it } from 'vitest';

import { buildWorkflowPlan } from '../../../convex/automations/workflowPlan';
import {
  builderFromDraft,
  builderReady,
  generationInputsChanged,
  planPreviewFor,
  summarizePlanPatch,
} from './plan-workflow-model';
import type { SessionAutomationDraft, WorkflowPlanPreview } from './types';

const planResult = buildWorkflowPlan({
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
if (!planResult.ok) throw new Error(planResult.message);
const plan = planResult.value;

const draft: SessionAutomationDraft = {
  revision: 2,
  prompt: 'Continue only for a reproducible problem.',
  modelId: 'model-1' as never,
  toolIds: ['read-1', 'write-1'] as never,
  plan,
};

const preview: WorkflowPlanPreview = {
  revision: 2,
  steps: [{ id: 's0', type: 'mcp', title: 'Read', detail: 'Reads.' }],
  approvalToken: 'token',
};

describe('generic plan builder model', () => {
  it('rebuilds the authoring inputs from the saved plan', () => {
    const builder = builderFromDraft(draft);
    expect(builder.prompt).toBe('Continue only for a reproducible problem.');
    expect(builder.modelId).toBe('model-1');
    expect(builder.judgeModelId).toBe('model-1');
    expect(builder.connectionIds).toEqual(['read-1', 'write-1']);
    expect(builderReady(builder)).toBe(true);
  });

  it('treats changed authoring inputs as stale', () => {
    const builder = builderFromDraft(draft);
    expect(generationInputsChanged(builder, builder)).toBe(false);
    expect(generationInputsChanged(builder, null)).toBe(true);
    expect(generationInputsChanged({ ...builder, prompt: 'Different prompt' }, builder)).toBe(true);
    expect(generationInputsChanged({ ...builder, judgeModelId: null }, builder)).toBe(true);
  });

  it('lists only affected step definitions, not changes to preview copy', () => {
    const write = plan.steps.find((step) => step.type === 'mcp' && step.mode === 'write')!;
    const next = {
      ...plan,
      steps: plan.steps.map((step) =>
        step.id === write.id ? { ...write, toolName: 'create_specific_record' } : step,
      ),
    };
    expect(
      summarizePlanPatch(
        { plan, steps: preview.steps },
        {
          plan: next,
          steps: [{ id: write.id, type: 'mcp', title: 'Write record', detail: 'Writes.' }],
        },
      ),
    ).toEqual({ added: [], updated: [`Write record (${write.id})`], removed: [] });
  });

  it('shows an approval only for a clean saved revision', () => {
    const base = {
      draft,
      preview,
      savedRevision: 2,
      observedRevision: 2,
      dirty: false,
      remoteChanged: false,
    };
    expect(planPreviewFor(base)).toBe(preview);
    expect(planPreviewFor({ ...base, dirty: true })).toBeNull();
    expect(planPreviewFor({ ...base, remoteChanged: true })).toBeNull();
    expect(planPreviewFor({ ...base, savedRevision: 1 })).toBeNull();
    expect(planPreviewFor({ ...base, observedRevision: 3 })).toBeNull();
    expect(planPreviewFor({ ...base, draft: { ...draft, plan: undefined } })).toBeNull();
    expect(planPreviewFor({ ...base, preview: { ...preview, revision: 1 } })).toBeNull();
  });
});
