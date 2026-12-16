import type { Id } from '@/features/backend/api';
import type { WorkflowPlan, WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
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
  const ids: Id<'integrations'>[] = [];
  for (const step of plan.steps) {
    if (step.type === 'mcp') ids.push(step.connectionId as Id<'integrations'>);
    if (step.type === 'agent') {
      for (const tool of step.tools) ids.push(tool.connectionId as Id<'integrations'>);
    }
  }
  return [...new Set(ids)];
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
  const modelStep = draft.plan.steps.find((step) => step.type === 'judge' || step.type === 'agent');
  return {
    prompt:
      draft.prompt.trim().length > 0
        ? draft.prompt
        : modelStep && (modelStep.type === 'judge' || modelStep.type === 'agent')
          ? modelStep.instruction
          : draft.prompt,
    modelId: draft.modelId,
    judgeModelId:
      modelStep && (modelStep.type === 'judge' || modelStep.type === 'agent')
        ? (modelStep.connectionId as Id<'integrations'>)
        : null,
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

type PlanPreview = { plan: WorkflowPlan; steps: WorkflowPlanFlowStep[] };

/** Compare exact step definitions, not the preview copy of downstream branch names. */
export function summarizePlanPatch(before: PlanPreview, after: PlanPreview) {
  const previous = new Map(before.plan.steps.map((step) => [step.id, step]));
  const revised = new Set(after.plan.steps.map((step) => step.id));
  const added: string[] = [];
  const updated: string[] = [];
  const removed: string[] = [];
  const label = (preview: PlanPreview, id: string) => {
    const title = preview.steps.find((step) => step.id === id)?.title;
    return title ? `${title} (${id})` : id;
  };
  for (const step of after.plan.steps) {
    const original = previous.get(step.id);
    if (!original) added.push(label(after, step.id));
    else if (
      JSON.stringify(step) !== JSON.stringify(original) ||
      (step.id === after.plan.start && after.plan.start !== before.plan.start)
    ) {
      updated.push(label(after, step.id));
    }
  }
  for (const id of previous.keys()) {
    if (!revised.has(id)) removed.push(label(before, id));
  }
  return { added, updated, removed };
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
