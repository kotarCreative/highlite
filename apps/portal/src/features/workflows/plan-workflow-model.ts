import type { Id } from '@/features/backend/api';
import type { WorkflowPlan } from '../../../convex/automations/workflowPlan';
import type { SessionAutomationDraft, WorkflowPlanPreview } from './types';

export type BuilderState = {
  prompt: string;
  /** One-time authoring model. It is not a runtime step. */
  modelId: Id<'integrations'> | null;
  /** Optional model for a runtime judge step. */
  judgeModelId: Id<'integrations'> | null;
  /** MCP connections the authoring model may choose from. */
  connectionIds: Id<'integrations'>[];
};

export function emptyBuilder(): BuilderState {
  return { prompt: '', modelId: null, judgeModelId: null, connectionIds: [] };
}

function planConnections(plan: WorkflowPlan): Id<'integrations'>[] {
  return [
    ...new Set(
      plan.steps
        .filter((step) => step.type === 'mcp')
        .map((step) => step.connectionId as Id<'integrations'>),
    ),
  ];
}

/** Rebuild the authoring inputs from a saved canonical plan. */
export function builderFromDraft(draft: SessionAutomationDraft): BuilderState {
  if (!draft.plan) {
    return {
      prompt: draft.prompt,
      modelId: draft.modelId,
      judgeModelId: null,
      connectionIds: draft.toolIds,
    };
  }
  const judge = draft.plan.steps.find((step) => step.type === 'judge');
  return {
    prompt:
      draft.prompt.trim().length > 0
        ? draft.prompt
        : judge?.type === 'judge'
          ? judge.instruction
          : draft.prompt,
    modelId: draft.modelId,
    judgeModelId: judge?.type === 'judge' ? (judge.connectionId as Id<'integrations'>) : null,
    connectionIds: planConnections(draft.plan),
  };
}

export function builderReady(state: BuilderState): boolean {
  return state.prompt.trim().length > 0 && state.modelId !== null && state.connectionIds.length > 0;
}

export function sameBuilder(left: BuilderState, right: BuilderState): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function generationInputsChanged(
  builder: BuilderState,
  generated: BuilderState | null,
): boolean {
  return generated === null || !sameBuilder(builder, generated);
}

export function planPreviewFor(args: {
  draft: SessionAutomationDraft;
  preview: WorkflowPlanPreview | null | undefined;
  savedRevision: number;
  observedRevision: number;
  dirty: boolean;
  remoteChanged: boolean;
}): WorkflowPlanPreview | null {
  if (args.dirty || args.remoteChanged) return null;
  if (!args.draft.plan || args.draft.revision < 1) return null;
  if (args.savedRevision !== args.draft.revision) return null;
  if (args.observedRevision !== args.draft.revision) return null;
  const preview = args.preview;
  if (!preview || preview.revision !== args.draft.revision) return null;
  if (preview.approvalToken.trim().length === 0 || preview.steps.length === 0) return null;
  return preview;
}
