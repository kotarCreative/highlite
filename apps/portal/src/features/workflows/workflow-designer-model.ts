import type { Id } from '@/features/backend/api';
import type { WorkflowPlan, WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
import type { BuilderState } from './plan-workflow-model';

/** Mirrors the bounded conversational design contract accepted by Convex. */
export const MAX_DESIGN_TURNS = 12;
export const MAX_DESIGN_QUESTION = 500;
export const MAX_DESIGN_ANSWER = 1_000;
/** Bounded client-side plan undo/version history. */
export const MAX_DESIGN_VERSIONS = 8;

export type DesignTurn = {
  question: string;
  answer: string;
};

export type DesignOutlineItem = {
  label: string;
  unresolved: boolean;
};

export type DesignQuestion = {
  question: string;
  choices: string[];
  outline: DesignOutlineItem[];
};

export type DesignPlanResult = {
  plan: WorkflowPlan;
  steps: WorkflowPlanFlowStep[];
  judgeIncluded: boolean;
};

export type DesignResponse =
  | ({ kind: 'ready' } & DesignPlanResult)
  | ({ kind: 'question' } & DesignQuestion);

export type SelectedDesignStep = {
  id: string;
  title: string;
};

export type DesignerMessageKind = 'prompt' | 'answer' | 'change' | 'question' | 'ready' | 'info';

export type DesignerChatMessage = {
  id: string;
  role: 'user' | 'designer';
  kind: DesignerMessageKind;
  text: string;
  choices?: string[];
  outline?: DesignOutlineItem[];
  selectedStep?: SelectedDesignStep | null;
};

export type DesignerPatchSummary = {
  added: string[];
  updated: string[];
  removed: string[];
};

export type DesignerVersion = {
  id: string;
  label: string;
  result: DesignPlanResult;
  builder: BuilderState;
  outline: DesignOutlineItem[] | null;
  turns: DesignTurn[];
  messages: DesignerChatMessage[];
  generatedFromSaved: boolean;
  patchBase: DesignPlanResult | null;
  patchedSteps: DesignerPatchSummary | null;
};

export type DesignerHistory = {
  versions: DesignerVersion[];
  index: number;
};

export function emptyDesignerHistory(): DesignerHistory {
  return { versions: [], index: -1 };
}

export function currentDesignerVersion(history: DesignerHistory): DesignerVersion | null {
  if (history.index < 0 || history.index >= history.versions.length) return null;
  return history.versions[history.index] ?? null;
}

export function canUndoDesignerHistory(history: DesignerHistory): boolean {
  return history.index > 0;
}

export function canRedoDesignerHistory(history: DesignerHistory): boolean {
  return history.index >= 0 && history.index < history.versions.length - 1;
}

/**
 * Push a new plan version after the current cursor, discarding any redo tail and
 * keeping only the most recent bounded history window.
 */
export function pushDesignerHistory(
  history: DesignerHistory,
  version: DesignerVersion,
): DesignerHistory {
  const kept = history.index >= 0 ? history.versions.slice(0, history.index + 1) : [];
  const next = [...kept, version];
  const overflow = Math.max(0, next.length - MAX_DESIGN_VERSIONS);
  const versions = next.slice(overflow);
  return { versions, index: versions.length - 1 };
}

export function undoDesignerHistory(history: DesignerHistory): {
  history: DesignerHistory;
  version: DesignerVersion | null;
} {
  if (!canUndoDesignerHistory(history)) return { history, version: null };
  const index = history.index - 1;
  const next = { versions: history.versions, index };
  return { history: next, version: history.versions[index] ?? null };
}

export function redoDesignerHistory(history: DesignerHistory): {
  history: DesignerHistory;
  version: DesignerVersion | null;
} {
  if (!canRedoDesignerHistory(history)) return { history, version: null };
  const index = history.index + 1;
  const next = { versions: history.versions, index };
  return { history: next, version: history.versions[index] ?? null };
}

export function selectDesignerHistory(
  history: DesignerHistory,
  index: number,
): { history: DesignerHistory; version: DesignerVersion | null } {
  const bounded = Math.max(0, Math.min(index, history.versions.length - 1));
  if (bounded < 0 || bounded >= history.versions.length || bounded === history.index) {
    return { history, version: null };
  }
  return {
    history: { versions: history.versions, index: bounded },
    version: history.versions[bounded] ?? null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseChoices(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const choices: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const text = entry.trim();
    if (text && !choices.includes(text)) choices.push(text);
  }
  return choices;
}

export function normalizeDesignOutline(value: unknown): DesignOutlineItem[] {
  if (!Array.isArray(value)) return [];
  const outline: DesignOutlineItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.label !== 'string') continue;
    const label = entry.label.trim();
    if (!label) continue;
    outline.push({ label, unresolved: entry.unresolved === true });
  }
  return outline;
}

function parsePlanResult(record: Record<string, unknown>): DesignPlanResult | null {
  const plan = record.plan;
  if (!isRecord(plan) || !Array.isArray(plan.steps) || typeof plan.start !== 'string') return null;
  if (typeof plan.version !== 'number') return null;
  const steps = Array.isArray(record.steps) ? (record.steps as WorkflowPlanFlowStep[]) : [];
  const judgeIncluded =
    typeof record.judgeIncluded === 'boolean'
      ? record.judgeIncluded
      : steps.some((step) => step.type === 'judge' || step.type === 'agent') ||
        plan.steps.some(
          (step) => isRecord(step) && (step.type === 'judge' || step.type === 'agent'),
        );
  return {
    plan: plan as unknown as WorkflowPlan,
    steps,
    judgeIncluded,
  };
}

function isPlanShape(value: Record<string, unknown>): value is Record<string, unknown> & {
  steps: unknown[];
} {
  return (
    Array.isArray(value.steps) &&
    typeof value.start === 'string' &&
    typeof value.version === 'number'
  );
}

/**
 * Normalize the `sessionAutomation.design` response. The backend returns either
 * an explicit `{ kind: 'ready', ... }` / `{ kind: 'question', ... }` envelope,
 * or an existing generation result that is promoted to `ready` here.
 */
export function parseDesignResponse(raw: unknown): DesignResponse {
  if (!isRecord(raw)) {
    throw new Error('Invalid design response');
  }
  if (raw.kind === 'question') {
    if (typeof raw.question !== 'string' || raw.question.trim().length === 0) {
      throw new Error('Invalid design question');
    }
    return {
      kind: 'question',
      question: raw.question,
      choices: parseChoices(raw.choices),
      outline: normalizeDesignOutline(raw.outline),
    };
  }
  if (raw.kind === 'ready') {
    const result = parsePlanResult(raw);
    if (!result) throw new Error('Invalid ready design response');
    return { kind: 'ready', ...result };
  }
  if (raw.kind !== undefined) {
    throw new Error('Invalid design response kind');
  }
  const plain = parsePlanResult(raw);
  if (plain) return { kind: 'ready', ...plain };
  // Defensive fallback: a bare canonical plan is promoted into a ready result.
  if (isPlanShape(raw)) {
    return {
      kind: 'ready',
      plan: raw as unknown as WorkflowPlan,
      steps: [],
      judgeIncluded: raw.steps.some(
        (step) => isRecord(step) && (step.type === 'judge' || step.type === 'agent'),
      ),
    };
  }
  if (isRecord(raw.result)) {
    return parseDesignResponse(raw.result);
  }
  throw new Error('Invalid design response');
}

export function clampDesignQuestion(question: string): string {
  return question.trim().slice(0, MAX_DESIGN_QUESTION);
}

export function createAnswerTurn(question: string, answer: string): DesignTurn | null {
  const answerText = answer.trim();
  if (!answerText || answerText.length > MAX_DESIGN_ANSWER) return null;
  const questionText = clampDesignQuestion(question);
  if (!questionText) return null;
  return { question: questionText, answer: answerText };
}

export function createChangeTurn(
  instruction: string,
  selectedStep?: SelectedDesignStep | null,
): DesignTurn | null {
  const answer = instruction.trim();
  if (!answer || answer.length > MAX_DESIGN_ANSWER) return null;
  const question = selectedStep
    ? `Requested change to step ${selectedStep.id} (${selectedStep.title})`
    : 'Requested change to the current plan';
  return { question: clampDesignQuestion(question), answer };
}

export function canAddDesignTurn(turns: readonly DesignTurn[]): boolean {
  return turns.length < MAX_DESIGN_TURNS;
}

export function validDesignTurns(turns: readonly DesignTurn[]): boolean {
  if (turns.length > MAX_DESIGN_TURNS) return false;
  return turns.every(
    (turn) =>
      typeof turn.question === 'string' &&
      typeof turn.answer === 'string' &&
      turn.question.trim().length > 0 &&
      turn.question.length <= MAX_DESIGN_QUESTION &&
      turn.answer.trim().length > 0 &&
      turn.answer.length <= MAX_DESIGN_ANSWER,
  );
}

export type DesignRequestArgs = {
  expectedOrgId: string;
  prompt: string;
  modelId: Id<'integrations'>;
  model?: string;
  connectionIds: Id<'integrations'>[];
  judgeModelId: Id<'integrations'> | null;
  judgeModel?: string;
  turns: DesignTurn[];
  basePlan?: WorkflowPlan;
};

export function buildDesignRequestArgs(input: {
  expectedOrgId: string;
  builder: BuilderState;
  turns: readonly DesignTurn[];
  basePlan?: WorkflowPlan | null;
}): DesignRequestArgs | null {
  const { builder } = input;
  if (
    input.expectedOrgId.trim().length === 0 ||
    builder.prompt.trim().length === 0 ||
    builder.modelId === null ||
    !builder.model?.trim() ||
    builder.connectionIds.length === 0 ||
    !validDesignTurns(input.turns)
  ) {
    return null;
  }
  if (builder.judgeModelId !== null && !builder.judgeModel?.trim()) return null;
  return {
    expectedOrgId: input.expectedOrgId,
    prompt: builder.prompt,
    modelId: builder.modelId,
    ...(builder.model.trim() ? { model: builder.model.trim() } : {}),
    connectionIds: [...builder.connectionIds],
    judgeModelId: builder.judgeModelId,
    ...(builder.judgeModelId !== null && builder.judgeModel?.trim()
      ? { judgeModel: builder.judgeModel.trim() }
      : {}),
    turns: input.turns.map((turn) => ({ question: turn.question, answer: turn.answer })),
    ...(input.basePlan ? { basePlan: input.basePlan } : {}),
  };
}

/** Identity of one design request's inputs, used to ignore stale responses. */
export function designContextSignature(input: {
  expectedOrgId: string;
  builder: BuilderState;
  turns: readonly DesignTurn[];
  basePlan?: WorkflowPlan | null;
}): string {
  return JSON.stringify({
    expectedOrgId: input.expectedOrgId,
    prompt: input.builder.prompt,
    modelId: input.builder.modelId,
    model: input.builder.model,
    judgeModelId: input.builder.judgeModelId,
    judgeModel: input.builder.judgeModel,
    connectionIds: input.builder.connectionIds,
    turns: input.turns.map((turn) => [turn.question, turn.answer]),
    basePlan: input.basePlan ?? null,
  });
}

export function isCurrentDesignContext(
  capturedSignature: string,
  currentSignature: string,
): boolean {
  return capturedSignature === currentSignature;
}

/** A clarification question or its live outline leaves the design unresolved. */
export function isDesignUnresolved(args: {
  question: DesignQuestion | null;
  outline: readonly DesignOutlineItem[] | null;
}): boolean {
  return args.question !== null || args.outline !== null;
}

/**
 * Only show the exact plan when the design is resolved. While a clarifying
 * outline is active, an older plan must not be mistaken for the current draft.
 */
export function designPreviewPlan(args: {
  plan: WorkflowPlan | null;
  question: DesignQuestion | null;
  outline: readonly DesignOutlineItem[] | null;
}): WorkflowPlan | null {
  return isDesignUnresolved(args) ? null : args.plan;
}

export function planStepForSelection(
  result: DesignPlanResult | null,
  selectedStepId: string | null,
): SelectedDesignStep | null {
  if (!result || !selectedStepId) return null;
  const flowStep = result.steps.find((step) => step.id === selectedStepId);
  if (flowStep) return { id: flowStep.id, title: flowStep.title };
  const planStep = result.plan.steps.find((step) => step.id === selectedStepId);
  if (!planStep) return null;
  return { id: planStep.id, title: planStep.id };
}

export function designSaveEligible(args: {
  hasPlan: boolean;
  planCurrent: boolean;
  basicsValid: boolean;
  pending: boolean;
  unresolvedQuestion: boolean;
}): boolean {
  return (
    args.hasPlan &&
    args.planCurrent &&
    args.basicsValid &&
    !args.pending &&
    !args.unresolvedQuestion
  );
}

export function designSaveBlockedReason(args: {
  hasPlan: boolean;
  planCurrent: boolean;
  basicsValid: boolean;
  pending: boolean;
  unresolvedQuestion: boolean;
}): string | null {
  if (args.unresolvedQuestion) {
    return 'Answer the designer’s question to finish a plan before saving.';
  }
  if (args.pending) return 'Wait for the current request to finish before saving.';
  if (!args.basicsValid) return 'Complete the automation settings before saving.';
  if (!args.hasPlan) return 'Design a plan before saving.';
  if (!args.planCurrent) {
    return 'Inputs changed. Update or regenerate the plan before saving.';
  }
  return null;
}
