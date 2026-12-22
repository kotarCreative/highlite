import { useNavigate } from '@tanstack/react-router';
import { useAction, useMutation } from 'convex/react';
import {
  ArrowRight,
  History,
  LoaderCircle,
  MessageSquare,
  Pause,
  Redo2,
  Save,
  Undo2,
  WandSparkles,
  Workflow,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import type { IntegrationsOverview } from '@/features/integrations/types';
import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';
import { cn } from '@/lib/utils';
import { workflowPlanFlow, type WorkflowPlan } from '../../../convex/automations/workflowPlan';
import { isConnected, MAX_AUTOMATION_PROMPT, mcpConnectionChoices } from './automation-model';
import {
  builderFromDraft,
  emptyBuilder,
  generationInputsChanged,
  summarizePlanPatch,
} from './plan-workflow-model';
import type { BuilderState } from './plan-workflow-model';
import type {
  AutomationLifecycle,
  SessionAutomationDraft,
  SiteOption,
  WorkflowPlanPreview,
} from './types';
import { WorkflowDesignerChat } from './workflow-designer-chat';
import {
  buildDesignRequestArgs,
  canAddDesignTurn,
  canRedoDesignerHistory,
  canUndoDesignerHistory,
  createAnswerTurn,
  createChangeTurn,
  designContextSignature,
  designPreviewPlan,
  designSaveBlockedReason,
  designSaveEligible,
  emptyDesignerHistory,
  isCurrentDesignContext,
  isDesignUnresolved,
  MAX_DESIGN_ANSWER,
  MAX_DESIGN_TURNS,
  parseDesignResponse,
  planStepForSelection,
  pushDesignerHistory,
  redoDesignerHistory,
  selectDesignerHistory,
  undoDesignerHistory,
} from './workflow-designer-model';
import type {
  DesignOutlineItem,
  DesignPlanResult,
  DesignQuestion,
  DesignResponse,
  DesignerChatMessage,
  DesignerHistory,
  DesignerPatchSummary,
  DesignerVersion,
  DesignTurn,
  SelectedDesignStep,
} from './workflow-designer-model';
import { WorkflowDesignerPreview } from './workflow-designer-preview';
import { WorkflowDesignerSettings } from './workflow-setup';
import { toolsValidationMessage, validateBasics, validateTools } from './workflow-wizard';
import { automationStatusPresentation, resolveSiteTarget } from './workflow-detail-model';

const stepEntrance =
  'motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-200 motion-safe:ease-out';

type GenerateResult = DesignPlanResult;

type PendingOperation = 'design' | 'answer' | 'patch' | 'save' | 'pause';

type DesignRequestKind = 'initial' | 'answer' | 'change' | 'regenerate';

type DesignCallSpec = {
  kind: DesignRequestKind;
  builder: BuilderState;
  turns: DesignTurn[];
  basePlan: WorkflowPlan | null;
};

type ActiveDesignRequest = DesignCallSpec & { signature: string };

export type AutomationEditorInitial = {
  id: Id<'sessionAutomations'>;
  name: string;
  status: AutomationLifecycle;
  activeRevision: number | null;
  rateLimited: boolean;
  draft: SessionAutomationDraft;
  planPreview?: WorkflowPlanPreview;
};

function describeFailure(failure: unknown): string {
  const problem = toPortalError(failure);
  switch (problem.code) {
    case 'workspace_changed':
      return 'Workspace changed. Nothing was written.';
    case 'workflow_conflict':
      return 'The saved revision or its connections changed. Reload and save again.';
    case 'workflow_connections_required':
      return 'Choose connected MCP connections with eligible tools, then try again.';
    case 'workflow_no_runnable_plan':
      return 'No runnable plan was generated. Choose a Runtime model to analyze recordings or include screenshots, or check the selected MCP connections, then try again.';
    case 'workflow_authoring_failed':
      return 'The authoring model could not produce a valid plan. Try a clearer prompt or another model.';
    case 'workflow_not_configured':
      return 'Operator setup required.';
    case 'invalid_workflow':
      return 'The generated plan used an unsupported tool, argument, or shape. Try again.';
    case 'automation_limit_reached':
      return 'This workspace has reached its automation limit.';
    case 'automation_not_found':
      return 'That automation no longer exists.';
    default:
      return problem.message;
  }
}

function seedMessages(initial: AutomationEditorInitial | null): DesignerChatMessage[] {
  if (!initial) return [];
  const messages: DesignerChatMessage[] = [];
  if (initial.draft.prompt.trim().length > 0) {
    messages.push({
      id: 'initial-prompt',
      role: 'user',
      kind: 'prompt',
      text: initial.draft.prompt,
    });
  }
  if (initial.draft.plan) {
    messages.push({
      id: 'initial-designer',
      role: 'designer',
      kind: 'ready',
      text:
        initial.activeRevision !== null && initial.activeRevision === initial.draft.revision
          ? `Revision ${initial.draft.revision} is saved and enabled. Request a change or select a step to edit it.`
          : `Saved plan from revision ${initial.draft.revision} loaded. Request a change or select a step to edit it.`,
    });
  } else if (initial.draft.prompt.trim().length > 0) {
    messages.push({
      id: 'initial-designer',
      role: 'designer',
      kind: 'info',
      text: 'Saved prompt loaded. Generate a plan to review it before saving.',
    });
  }
  return messages;
}

function seedHistory(
  initial: AutomationEditorInitial | null,
  result: GenerateResult | null,
  builder: BuilderState,
  messages: readonly DesignerChatMessage[],
): DesignerHistory {
  if (!initial?.draft.plan || !result) return emptyDesignerHistory();
  const version: DesignerVersion = {
    id: 'version-1',
    label: 'Saved plan',
    result,
    builder,
    outline: null,
    turns: [],
    messages: [...messages],
    generatedFromSaved: true,
    patchBase: null,
    patchedSteps: null,
  };
  return { versions: [version], index: 0 };
}

function initialPlanResult(
  initial: AutomationEditorInitial | null,
  connectionLabels: ReadonlyMap<string, string>,
): GenerateResult | null {
  if (!initial?.draft.plan) return null;
  const steps = initial.planPreview?.steps.length
    ? initial.planPreview.steps
    : workflowPlanFlow(initial.draft.plan, connectionLabels);
  return {
    plan: initial.draft.plan,
    steps,
    judgeIncluded: initial.draft.plan.steps.some(
      (entry) => entry.type === 'judge' || entry.type === 'agent',
    ),
  };
}

function patchBlockedReason(args: {
  savedPatchPlan: GenerateResult | null;
  generatedFromSaved: boolean;
  patchBase: GenerateResult | null;
  promptMatches: boolean;
  keepsRuntimeModel: boolean;
}): string | null {
  if (!args.savedPatchPlan) {
    if (!args.generatedFromSaved && !args.patchBase) {
      return 'Save the redesigned plan before patching it.';
    }
    return 'Generate or save a plan before patching it.';
  }
  if (!args.promptMatches) return 'Restore the saved prompt to patch the current plan.';
  if (!args.keepsRuntimeModel) {
    return 'Restore the saved runtime model to patch the current plan.';
  }
  return 'Choose a generation model and connected tools to patch this plan.';
}

export function AutomationEditor({
  expectedOrgId,
  integrations,
  sites,
  initial,
}: {
  expectedOrgId: string;
  integrations: IntegrationsOverview;
  sites: readonly SiteOption[];
  initial: AutomationEditorInitial | null;
}) {
  const navigate = useNavigate();
  const createDraft = useMutation(api.sessionAutomation.createDraft);
  const saveMutation = useMutation(api.sessionAutomation.save);
  const designAction = useAction(api.sessionAutomation.design);
  const patchAction = useAction(api.sessionAutomation.generate);
  const enableMutation = useMutation(api.sessionAutomation.enable);
  const pause = useMutation(api.sessionAutomation.pause);

  const connectionLabels = useMemo(
    () => new Map(integrations.connections.map((connection) => [connection._id, connection.label])),
    [integrations.connections],
  );
  const initialBuilder = initial
    ? builderFromDraft(initial.draft, integrations.connections, integrations.providers)
    : emptyBuilder();
  const initialResult = initialPlanResult(initial, connectionLabels);

  const [settingsOpen, setSettingsOpen] = useState(true);
  const [attempted, setAttempted] = useState(false);
  const [automationId, setAutomationId] = useState<Id<'sessionAutomations'> | null>(
    initial?.id ?? null,
  );
  const [name, setName] = useState(initial?.name ?? '');
  const [embedId, setEmbedId] = useState<Id<'embeds'> | null>(initial?.draft.embedId ?? null);
  const [builder, setBuilder] = useState<BuilderState>(initialBuilder);
  const [savedRevision, setSavedRevision] = useState(initial?.draft.revision ?? 0);
  const [activeRevision, setActiveRevision] = useState(initial?.activeRevision ?? null);
  const [lifecycle, setLifecycle] = useState<AutomationLifecycle>(initial?.status ?? 'draft');
  const [savedPreview, setSavedPreview] = useState<WorkflowPlanPreview | null>(
    initial?.planPreview ?? null,
  );
  const [generated, setGenerated] = useState<GenerateResult | null>(initialResult);
  const [generatedBuilder, setGeneratedBuilder] = useState<BuilderState | null>(() =>
    initialResult ? initialBuilder : null,
  );
  const [dirty, setDirty] = useState(false);
  const [generatedFromSaved, setGeneratedFromSaved] = useState(Boolean(initialResult));
  const [patchInstruction, setPatchInstruction] = useState('');
  const [patchBase, setPatchBase] = useState<GenerateResult | null>(null);
  const [patchedSteps, setPatchedSteps] = useState<DesignerPatchSummary | null>(null);
  const patchId = useId();
  const patchHeadingId = useId();
  const versionSelectId = useId();
  const chatHeadingId = useId();
  const [pending, setPending] = useState<PendingOperation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<DesignerChatMessage[]>(() => seedMessages(initial));
  const [turns, setTurns] = useState<DesignTurn[]>([]);
  const [question, setQuestion] = useState<DesignQuestion | null>(null);
  const [questionBasePlan, setQuestionBasePlan] = useState<WorkflowPlan | null>(null);
  const [outline, setOutline] = useState<DesignOutlineItem[] | null>(null);
  const [composer, setComposer] = useState('');
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [history, setHistory] = useState<DesignerHistory>(() =>
    seedHistory(initial, initialResult, initialBuilder, seedMessages(initial)),
  );
  const [failedAttempt, setFailedAttempt] = useState<DesignCallSpec | null>(null);
  const [designProgress, setDesignProgress] = useState<string | null>(null);

  const pendingRef = useRef<PendingOperation | null>(null);
  const designSeqRef = useRef(0);
  const activeDesignRef = useRef<ActiveDesignRequest | null>(null);
  const builderRef = useRef(builder);
  builderRef.current = builder;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const historyRef = useRef(history);
  historyRef.current = history;
  const messageCounterRef = useRef(0);
  const versionCounterRef = useRef(initial?.draft.plan ? 1 : 0);

  useEffect(
    () => () => {
      designSeqRef.current += 1;
      activeDesignRef.current = null;
    },
    [],
  );

  const availableSiteIds = sites.map((site) => site.id);
  const baseBasics = { name, prompt: builder.prompt, embedId };
  const basicsValidation = validateBasics(baseBasics, availableSiteIds);
  const siteResolution = resolveSiteTarget(embedId, sites);
  const siteMissing = embedId !== null && siteResolution.missing;
  const chosenMcp = mcpConnectionChoices(integrations.connections, integrations.providers);
  const availableConnectionIds = chosenMcp
    .filter(({ connection }) => isConnected(connection))
    .map(({ connection }) => connection._id);
  const toolsError = toolsValidationMessage({ builder, availableConnectionIds });
  const generatedCurrent = !generationInputsChanged(builder, generatedBuilder);
  const designUnresolved = isDesignUnresolved({ question, outline });
  const flowSteps = useMemo(
    () =>
      generated
        ? generated.steps.length > 0
          ? generated.steps
          : workflowPlanFlow(generated.plan, connectionLabels)
        : [],
    [connectionLabels, generated],
  );
  const selectedStep: SelectedDesignStep | null =
    generated && generatedCurrent && !designUnresolved
      ? planStepForSelection(
          { plan: generated.plan, steps: flowSteps, judgeIncluded: generated.judgeIncluded },
          selectedStepId,
        )
      : null;
  const savedPatchPlan = patchBase ?? (generatedFromSaved ? generated : null);
  const savedModelStep = savedPatchPlan?.plan.steps.find(
    (entry) => entry.type === 'judge' || entry.type === 'agent',
  );
  const patchKeepsRuntimeModel =
    !savedModelStep ||
    (savedModelStep.connectionId === builder.judgeModelId &&
      (generatedBuilder?.judgeModel ?? null) === builder.judgeModel);
  const promptMatches = builder.prompt === generatedBuilder?.prompt;
  const canPatch =
    savedRevision > 0 &&
    savedPatchPlan !== null &&
    promptMatches &&
    patchKeepsRuntimeModel &&
    toolsError === null;
  const preview =
    !dirty &&
    automationId !== null &&
    savedRevision > 0 &&
    savedPreview?.revision === savedRevision &&
    (activeRevision === null || activeRevision !== savedRevision)
      ? savedPreview
      : null;
  const activeSame = activeRevision !== null && activeRevision === savedRevision;
  const statusPresentation = automationStatusPresentation(lifecycle);
  const settingsValid =
    basicsValidation.ok && toolsError === null && builder.prompt.length <= MAX_AUTOMATION_PROMPT;
  const saveBlockedReason = designSaveBlockedReason({
    hasPlan: generated !== null,
    planCurrent: generatedCurrent,
    basicsValid: settingsValid,
    pending: pending !== null,
    unresolvedQuestion: designUnresolved,
  });
  const saveEligible = designSaveEligible({
    hasPlan: generated !== null,
    planCurrent: generatedCurrent,
    basicsValid: settingsValid,
    pending: pending !== null,
    unresolvedQuestion: designUnresolved,
  });
  const canSave = saveEligible && (dirty || !activeSame);
  const turnsAtLimit = turns.length >= MAX_DESIGN_TURNS;
  const designPending = pending === 'design' || pending === 'answer';
  const otherPending = pending !== null && !designPending;
  const versionCount = history.versions.length;
  const canUndo = canUndoDesignerHistory(history);
  const canRedo = canRedoDesignerHistory(history);
  const livePreviewPlan = designPreviewPlan({
    plan: generated?.plan ?? null,
    question,
    outline,
  });
  const patchBlocked = patchBlockedReason({
    savedPatchPlan,
    generatedFromSaved,
    patchBase,
    promptMatches,
    keepsRuntimeModel: patchKeepsRuntimeModel,
  });

  const composerState = !builder.prompt.trim()
    ? {
        label: 'Describe the workflow',
        placeholder:
          'When a recording shows a repeated checkout failure, look up an existing report and create a new one only if none is found.',
        help: 'The designer sees this prompt, your suggested replies, and eligible tool metadata—never recordings.',
        send: 'Design plan',
      }
    : question
      ? {
          label: 'Your answer',
          placeholder:
            question.choices.length > 0
              ? 'Choose a suggested reply or type your answer.'
              : 'Type your answer to continue designing.',
          help: 'Answer the designer’s question to finish a reviewable plan.',
          send: 'Send answer',
        }
      : !generated
        ? {
            label: 'Add instructions or generate the plan',
            placeholder: 'Generate a plan from the saved prompt, or add a detail first.',
            help: 'Clarification replies and change requests stay in context while you design.',
            send: 'Generate plan',
          }
        : {
            label: 'Request a change',
            placeholder: 'Use a shorter title for the write step, or describe another adjustment.',
            help: 'The designer receives your original prompt, earlier replies, and the current draft. Select a step to target it.',
            send: 'Request change',
          };

  function beginPending(operation: PendingOperation) {
    pendingRef.current = operation;
    setPending(operation);
  }

  function endPending() {
    pendingRef.current = null;
    setPending(null);
  }

  function markEdited() {
    setDirty(true);
    setSavedPreview(null);
    setError(null);
  }

  function showValidationErrors() {
    setAttempted(true);
    setSettingsOpen(true);
  }

  function invalidateDesignRequests() {
    designSeqRef.current += 1;
    activeDesignRef.current = null;
    setDesignProgress(null);
    if (pendingRef.current === 'design' || pendingRef.current === 'answer') endPending();
  }

  function appendMessage(message: Omit<DesignerChatMessage, 'id'>): DesignerChatMessage {
    const entry: DesignerChatMessage = {
      ...message,
      id: `message-${++messageCounterRef.current}`,
    };
    const next = [...messagesRef.current, entry];
    messagesRef.current = next;
    setMessages(next);
    return entry;
  }

  function recordVersion(input: {
    label: string;
    result: GenerateResult;
    builder: BuilderState;
    turns: DesignTurn[];
    outline: DesignOutlineItem[] | null;
    messages: readonly DesignerChatMessage[];
    generatedFromSaved: boolean;
    patchBase: GenerateResult | null;
    patchedSteps: DesignerPatchSummary | null;
  }) {
    const version: DesignerVersion = {
      id: `version-${++versionCounterRef.current}`,
      label: input.label,
      result: input.result,
      builder: input.builder,
      outline: input.outline,
      turns: [...input.turns],
      messages: [...input.messages],
      generatedFromSaved: input.generatedFromSaved,
      patchBase: input.patchBase,
      patchedSteps: input.patchedSteps,
    };
    const next = pushDesignerHistory(historyRef.current, version);
    historyRef.current = next;
    setHistory(next);
  }

  function validDesignInputs(candidate: BuilderState): boolean {
    return (
      candidate.prompt.length <= MAX_AUTOMATION_PROMPT &&
      validateBasics({ name, prompt: candidate.prompt, embedId }, availableSiteIds).ok &&
      validateTools({ builder: candidate, availableConnectionIds })
    );
  }

  function applyDesignResponse(parsed: DesignResponse, call: ActiveDesignRequest) {
    if (parsed.kind === 'question') {
      const nextQuestion: DesignQuestion = {
        question: parsed.question,
        choices: parsed.choices,
        outline: parsed.outline,
      };
      setQuestion(nextQuestion);
      setQuestionBasePlan(call.basePlan);
      setOutline(parsed.outline);
      setSelectedStepId(null);
      appendMessage({
        role: 'designer',
        kind: 'question',
        text: parsed.question,
        choices: parsed.choices,
        outline: parsed.outline,
      });
      return;
    }

    const result: GenerateResult = {
      plan: parsed.plan,
      steps:
        parsed.steps.length > 0 ? parsed.steps : workflowPlanFlow(parsed.plan, connectionLabels),
      judgeIncluded: parsed.judgeIncluded,
    };
    setGenerated(result);
    setGeneratedBuilder(call.builder);
    setGeneratedFromSaved(false);
    setPatchBase(null);
    setPatchedSteps(null);
    setDirty(true);
    setSavedPreview(null);
    setQuestion(null);
    setQuestionBasePlan(null);
    setOutline(null);
    setFailedAttempt(null);
    setSelectedStepId((current) =>
      current && result.plan.steps.some((step) => step.id === current) ? current : null,
    );
    appendMessage({
      role: 'designer',
      kind: 'ready',
      text:
        result.steps.length > 0
          ? 'Plan ready for review. Select a step to edit it directly, or save to enable this revision.'
          : 'Plan ready for review. Save to enable this revision.',
    });
    const label =
      call.kind === 'initial'
        ? 'Initial plan'
        : call.kind === 'regenerate'
          ? 'Regenerated plan'
          : call.kind === 'answer'
            ? 'Clarified plan'
            : 'Updated plan';
    recordVersion({
      label,
      result,
      builder: call.builder,
      turns: call.turns,
      outline: null,
      messages: messagesRef.current,
      generatedFromSaved: false,
      patchBase: null,
      patchedSteps: null,
    });
  }

  async function runDesignCall(call: DesignCallSpec) {
    if (pendingRef.current !== null) return;
    const args = buildDesignRequestArgs({
      expectedOrgId,
      builder: call.builder,
      turns: call.turns,
      basePlan: call.basePlan,
    });
    if (!args) return;
    const seq = ++designSeqRef.current;
    const signature = designContextSignature({
      expectedOrgId,
      builder: call.builder,
      turns: call.turns,
      basePlan: call.basePlan,
    });
    const active: ActiveDesignRequest = { ...call, signature };
    activeDesignRef.current = active;
    beginPending(call.kind === 'answer' ? 'answer' : 'design');
    setDesignProgress(
      call.kind === 'answer'
        ? 'Applying your answer and updating the plan…'
        : call.kind === 'regenerate'
          ? 'Regenerating the full plan…'
          : call.kind === 'change'
            ? 'Applying your change and updating the plan…'
            : 'Designing the workflow…',
    );
    setError(null);
    setFailedAttempt(null);
    try {
      const raw: unknown = await designAction(args);
      if (seq !== designSeqRef.current || activeDesignRef.current?.signature !== signature) {
        return;
      }
      const currentSignature = designContextSignature({
        expectedOrgId,
        builder: builderRef.current,
        turns: turnsRef.current,
        basePlan: active.basePlan,
      });
      if (!isCurrentDesignContext(signature, currentSignature)) return;
      const parsed = parseDesignResponse(raw);
      applyDesignResponse(parsed, active);
    } catch (failure) {
      if (seq !== designSeqRef.current || activeDesignRef.current?.signature !== signature) {
        return;
      }
      setError(describeFailure(failure));
      setFailedAttempt(call);
    } finally {
      if (seq === designSeqRef.current && activeDesignRef.current?.signature === signature) {
        activeDesignRef.current = null;
        setDesignProgress(null);
        if (pendingRef.current === 'design' || pendingRef.current === 'answer') endPending();
      }
    }
  }

  function updateBuilder(next: BuilderState) {
    invalidateDesignRequests();
    builderRef.current = next;
    setBuilder(next);
    setSelectedStepId(null);
    setFailedAttempt(null);
    // A pending clarification or outline was for the previous model/tool/plan context.
    setQuestion(null);
    setQuestionBasePlan(null);
    setOutline(null);
    markEdited();
  }

  function submitComposer() {
    if (pendingRef.current !== null) return;
    const text = composer.trim();
    if (!text) return;
    if (question) {
      answerQuestion(text);
      return;
    }
    if (!canAddDesignTurn(turnsRef.current)) return;
    if (builder.prompt.trim().length === 0) {
      const nextBuilder = { ...builder, prompt: text };
      if (!validDesignInputs(nextBuilder)) {
        showValidationErrors();
        return;
      }
      setAttempted(false);
      builderRef.current = nextBuilder;
      setBuilder(nextBuilder);
      const nextTurns: DesignTurn[] = [];
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
      setComposer('');
      appendMessage({ role: 'user', kind: 'prompt', text });
      void runDesignCall({ kind: 'initial', builder: nextBuilder, turns: [], basePlan: null });
      return;
    }
    if (!validDesignInputs(builder)) {
      showValidationErrors();
      return;
    }
    const selected = selectedStep;
    const turn = createChangeTurn(text, selected);
    if (!turn) return;
    const nextTurns = [...turnsRef.current, turn];
    turnsRef.current = nextTurns;
    setTurns(nextTurns);
    setComposer('');
    appendMessage({
      role: 'user',
      kind: 'change',
      text: turn.answer,
      selectedStep: selected,
    });
    const basePlan = generated && generatedCurrent ? generated.plan : null;
    void runDesignCall({ kind: 'change', builder, turns: nextTurns, basePlan });
  }

  function answerQuestion(answerText: string) {
    if (pendingRef.current !== null) return;
    const currentQuestion = question;
    if (!currentQuestion) return;
    const turn = createAnswerTurn(currentQuestion.question, answerText);
    if (!turn || !canAddDesignTurn(turnsRef.current)) return;
    if (!validDesignInputs(builder)) {
      showValidationErrors();
      return;
    }
    const nextTurns = [...turnsRef.current, turn];
    turnsRef.current = nextTurns;
    setTurns(nextTurns);
    const basePlan = questionBasePlan;
    setComposer('');
    appendMessage({ role: 'user', kind: 'answer', text: turn.answer });
    // Keep the question and outline active until the server resolves this
    // answer, so a failed request cannot leave an older plan savable.
    void runDesignCall({ kind: 'answer', builder, turns: nextTurns, basePlan });
  }

  function regeneratePlan() {
    if (pendingRef.current !== null || question !== null || !builder.prompt.trim()) return;
    if (!validDesignInputs(builder)) {
      showValidationErrors();
      return;
    }
    setAttempted(false);
    appendMessage({
      role: 'user',
      kind: 'change',
      text: 'Regenerate the full plan from the original prompt and prior context.',
    });
    void runDesignCall({
      kind: 'regenerate',
      builder,
      turns: [...turnsRef.current],
      basePlan: null,
    });
  }

  function retryDesign() {
    if (!failedAttempt || pendingRef.current !== null) return;
    if (!validDesignInputs(failedAttempt.builder)) {
      showValidationErrors();
      return;
    }
    const turnsCopy = failedAttempt.turns.map((turn) => ({ ...turn }));
    void runDesignCall({ ...failedAttempt, turns: turnsCopy });
  }

  function restoreVersion(nextHistory: DesignerHistory, version: DesignerVersion | null) {
    if (!version) return;
    invalidateDesignRequests();
    historyRef.current = nextHistory;
    setHistory(nextHistory);
    builderRef.current = version.builder;
    setBuilder(version.builder);
    turnsRef.current = [...version.turns];
    setTurns([...version.turns]);
    messagesRef.current = [...version.messages];
    setMessages([...version.messages]);
    setGenerated(version.result);
    setGeneratedBuilder(version.builder);
    setGeneratedFromSaved(version.generatedFromSaved);
    setPatchBase(version.patchBase);
    setPatchedSteps(version.patchedSteps);
    setOutline(version.outline);
    setQuestion(null);
    setQuestionBasePlan(null);
    setSelectedStepId(null);
    setComposer('');
    setError(null);
    setFailedAttempt(null);
    setDirty(true);
    setSavedPreview(null);
  }

  function undoPlanVersion() {
    if (pendingRef.current !== null) return;
    const result = undoDesignerHistory(historyRef.current);
    restoreVersion(result.history, result.version);
  }

  function redoPlanVersion() {
    if (pendingRef.current !== null) return;
    const result = redoDesignerHistory(historyRef.current);
    restoreVersion(result.history, result.version);
  }

  function selectPlanVersion(index: number) {
    if (pendingRef.current !== null) return;
    const result = selectDesignerHistory(historyRef.current, index);
    restoreVersion(result.history, result.version);
  }

  async function patchPlan() {
    const instruction = patchInstruction.trim();
    if (
      pendingRef.current !== null ||
      !canPatch ||
      !automationId ||
      !generated ||
      !builder.modelId ||
      !instruction
    ) {
      return;
    }
    beginPending('patch');
    setError(null);
    try {
      const result = (await patchAction({
        expectedOrgId,
        prompt: builder.prompt,
        modelId: builder.modelId,
        model: builder.model ?? undefined,
        connectionIds: builder.connectionIds,
        judgeModelId: builder.judgeModelId,
        judgeModel: builder.judgeModel ?? undefined,
        patch: { automationId, revision: savedRevision, instruction },
      })) as GenerateResult;
      const parsed = parseDesignResponse(result);
      if (parsed.kind !== 'ready') throw new Error('Unexpected patch response');
      const base = patchBase ?? generated;
      const patchedResult: GenerateResult = {
        plan: parsed.plan,
        steps:
          parsed.steps.length > 0 ? parsed.steps : workflowPlanFlow(parsed.plan, connectionLabels),
        judgeIncluded: parsed.judgeIncluded,
      };
      setPatchBase(base);
      setPatchedSteps(summarizePlanPatch(base, patchedResult));
      setGenerated(patchedResult);
      setGeneratedBuilder(builder);
      setGeneratedFromSaved(false);
      setQuestion(null);
      setQuestionBasePlan(null);
      setOutline(null);
      markEdited();
      appendMessage({
        role: 'designer',
        kind: 'ready',
        text: 'Patched plan ready for review. Save to enable this revision.',
      });
      recordVersion({
        label: 'Patched plan',
        result: patchedResult,
        builder,
        turns: [...turnsRef.current],
        outline: null,
        messages: messagesRef.current,
        generatedFromSaved: false,
        patchBase: base,
        patchedSteps: summarizePlanPatch(base, patchedResult),
      });
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      if (pendingRef.current === 'patch') endPending();
    }
  }

  async function saveAndEnable() {
    if (
      !generated ||
      !generatedCurrent ||
      pendingRef.current !== null ||
      !basicsValidation.ok ||
      toolsError !== null ||
      builder.prompt.length > MAX_AUTOMATION_PROMPT ||
      isDesignUnresolved({ question, outline })
    ) {
      return;
    }
    beginPending('save');
    setError(null);
    try {
      const result = automationId
        ? await saveMutation({
            expectedOrgId,
            automationId,
            name: name.trim(),
            prompt: builder.prompt,
            modelId: builder.modelId!,
            model: builder.model ?? undefined,
            judgeModelId: builder.judgeModelId,
            judgeModel: builder.judgeModel ?? undefined,
            revision: savedRevision,
            plan: generated.plan,
            embedId,
          })
        : await createDraft({
            expectedOrgId,
            name: name.trim(),
            prompt: builder.prompt,
            modelId: builder.modelId!,
            model: builder.model ?? undefined,
            judgeModelId: builder.judgeModelId,
            judgeModel: builder.judgeModel ?? undefined,
            plan: generated.plan,
            embedId,
          });
      setAutomationId(result.id);
      setSavedRevision(result.revision);
      setSavedPreview(result.planPreview ?? null);
      const savedResult: GenerateResult = {
        ...generated,
        plan: result.plan ?? generated.plan,
        steps: result.planPreview?.steps.length ? result.planPreview.steps : generated.steps,
      };
      setGenerated(savedResult);
      setGeneratedBuilder(builder);
      setGeneratedFromSaved(true);
      setPatchBase(null);
      setPatchedSteps(null);
      setPatchInstruction('');
      setDirty(false);
      setLifecycle(result.status);
      const currentHistory = historyRef.current;
      if (currentHistory.index >= 0) {
        const snapshot = currentHistory.versions[currentHistory.index];
        if (snapshot) {
          const updatedSnapshot: DesignerVersion = {
            ...snapshot,
            result: savedResult,
            builder,
            generatedFromSaved: true,
            patchBase: null,
            patchedSteps: null,
          };
          const versions = currentHistory.versions.map((entry, index) =>
            index === currentHistory.index ? updatedSnapshot : entry,
          );
          const nextHistory = { versions, index: currentHistory.index };
          historyRef.current = nextHistory;
          setHistory(nextHistory);
        }
      }
      if (!result.planPreview) {
        setError(
          `Revision ${result.revision} was saved, but it could not be enabled because the server did not return an enable token. Save again to retry.`,
        );
        return;
      }
      try {
        await enableMutation({
          expectedOrgId,
          automationId: result.id,
          revision: result.revision,
          expectedActiveRevision: activeRevision,
          approvalToken: result.planPreview.approvalToken,
        });
        setActiveRevision(result.revision);
        setLifecycle('enabled');
      } catch (failure) {
        setError(
          `Revision ${result.revision} was saved, but it could not be enabled. ${describeFailure(failure)}`,
        );
      }
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      if (pendingRef.current === 'save') endPending();
    }
  }

  async function pauseAutomation() {
    if (!automationId || activeRevision === null || pendingRef.current !== null) return;
    beginPending('pause');
    setError(null);
    try {
      await pause({
        expectedOrgId,
        automationId,
        expectedActiveRevision: activeRevision,
      });
      setActiveRevision(null);
      setLifecycle('paused');
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      if (pendingRef.current === 'pause') endPending();
    }
  }

  const settingsIssue =
    basicsValidation.nameError ??
    basicsValidation.siteError ??
    toolsError ??
    (builder.prompt.length > MAX_AUTOMATION_PROMPT
      ? `Use ${MAX_AUTOMATION_PROMPT} characters or fewer in the prompt.`
      : basicsValidation.promptError);
  const statusText = designPending
    ? (designProgress ?? 'Designing the workflow…')
    : pending === 'patch'
      ? 'Preparing patch…'
      : pending === 'save'
        ? 'Saving & enabling…'
        : pending === 'pause'
          ? 'Pausing…'
          : saveBlockedReason
            ? saveBlockedReason === 'Complete the automation settings before saving.' && attempted
              ? (settingsIssue ?? saveBlockedReason)
              : saveBlockedReason
            : dirty
              ? 'Unsaved changes. Save to enable this revision.'
              : automationId
                ? activeSame
                  ? `Revision ${savedRevision} is saved and enabled.`
                  : `Revision ${savedRevision} is saved.`
                : 'Not saved yet.';
  const settingsSummary = [
    name.trim() || 'Untitled automation',
    embedId === null
      ? 'All sites'
      : siteResolution.site
        ? siteResolution.site.name
        : 'Site removed',
    builder.model?.trim() || 'No model selected',
    `${builder.connectionIds.length} MCP connection${builder.connectionIds.length === 1 ? '' : 's'}`,
  ].join(' · ');
  const previewBadge = designPending
    ? 'Designing'
    : designUnresolved
      ? 'Clarifying'
      : generated
        ? generatedCurrent
          ? 'Plan ready'
          : 'Stale plan'
        : 'Waiting for plan';

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Eyebrow>Conversational designer</Eyebrow>
          <Badge variant={statusPresentation.variant} className="font-normal">
            {statusPresentation.label}
          </Badge>
          {activeRevision !== null ? (
            <span className="text-xs text-muted-foreground">Revision {activeRevision} active</span>
          ) : null}
        </div>
        <h2 className="font-serif text-2xl font-semibold tracking-tight sm:text-3xl">
          <MarkerUnderline>Design the workflow</MarkerUnderline>
        </h2>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          Describe the workflow in chat, answer clarifying questions, and refine the exact plan with
          a live read-only preview. Nothing runs until you save and enable a revision.
        </p>
      </div>

      {error ? (
        <ErrorNotice
          title="Couldn’t update the automation"
          description={error}
          onRetry={failedAttempt ? retryDesign : undefined}
          retryLabel="Retry design"
        />
      ) : null}

      <WorkflowDesignerSettings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        disabled={pending !== null}
        showErrors={attempted}
        name={name}
        onNameChange={(value) => {
          invalidateDesignRequests();
          setName(value);
          setFailedAttempt(null);
          markEdited();
        }}
        nameError={basicsValidation.nameError}
        embedId={embedId}
        onEmbedIdChange={(id) => {
          invalidateDesignRequests();
          setEmbedId(id);
          setFailedAttempt(null);
          markEdited();
        }}
        sites={sites}
        siteError={basicsValidation.siteError}
        siteMissing={siteMissing}
        toolsError={toolsError}
        modelId={builder.modelId}
        model={builder.model}
        onModelChange={(id, model) => {
          updateBuilder({ ...builder, modelId: id, model });
        }}
        onModelSelect={(model) => {
          updateBuilder({ ...builder, model });
        }}
        judgeModelId={builder.judgeModelId}
        judgeModel={builder.judgeModel}
        onJudgeChange={(id, model) => {
          updateBuilder({ ...builder, judgeModelId: id, judgeModel: model });
        }}
        onJudgeModelSelect={(model) => {
          updateBuilder({ ...builder, judgeModel: model });
        }}
        connections={integrations.connections}
        providers={integrations.providers}
        connectionIds={builder.connectionIds}
        onConnectionIdsChange={(ids) => {
          updateBuilder({ ...builder, connectionIds: ids });
        }}
        summary={settingsSummary}
      />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <div className={cn('min-w-0', stepEntrance)}>
          <WorkflowDesignerChat
            messages={messages}
            question={question}
            selectedStep={selectedStep}
            composerValue={composer}
            composerMaxLength={
              builder.prompt.trim().length === 0 ? MAX_AUTOMATION_PROMPT : MAX_DESIGN_ANSWER
            }
            onComposerChange={setComposer}
            onSend={submitComposer}
            onChoice={(choice) => answerQuestion(choice)}
            onClearSelectedStep={() => setSelectedStepId(null)}
            turnsCount={turns.length}
            turnsAtLimit={turnsAtLimit}
            pending={designPending}
            pendingLabel={designProgress}
            disabled={otherPending}
            composerLabel={composerState.label}
            composerPlaceholder={composerState.placeholder}
            composerHelp={composerState.help}
            sendLabel={composerState.send}
          />
        </div>

        <div className={cn('min-w-0 space-y-4', stepEntrance)}>
          <section
            aria-labelledby={chatHeadingId}
            className="overflow-hidden rounded-xl border bg-card shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-highlight text-highlight-foreground">
                  <Workflow aria-hidden="true" className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 id={chatHeadingId} className="font-serif text-lg font-semibold">
                      Live preview
                    </h2>
                    <Badge variant="outline" className="font-normal">
                      {previewBadge}
                    </Badge>
                  </div>
                  <p className="text-xs leading-5 text-muted-foreground">
                    Read-only preview. Select a step to target it from chat, or inspect the exact
                    flowchart, Code Mode script, and local simulation.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {versionCount > 0 ? (
                  <>
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <History aria-hidden="true" className="size-3.5" />
                      Version {history.index + 1} of {versionCount}
                    </span>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Undo plan edit"
                      disabled={pending !== null || !canUndo}
                      onClick={undoPlanVersion}
                    >
                      <Undo2 aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Redo plan edit"
                      disabled={pending !== null || !canRedo}
                      onClick={redoPlanVersion}
                    >
                      <Redo2 aria-hidden="true" />
                    </Button>
                    <label htmlFor={versionSelectId} className="sr-only">
                      Choose plan version
                    </label>
                    <select
                      id={versionSelectId}
                      value={history.index}
                      disabled={pending !== null || versionCount < 2}
                      aria-label="Choose plan version"
                      className="h-7 rounded-md border border-border bg-background px-1.5 text-xs text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60"
                      onChange={(event) => selectPlanVersion(Number(event.target.value))}
                    >
                      {history.versions.map((version, index) => (
                        <option key={version.id} value={index}>
                          Version {index + 1} — {version.label}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending !== null || question !== null || !builder.prompt.trim()}
                  onClick={regeneratePlan}
                >
                  <WandSparkles aria-hidden="true" />
                  {generated ? 'Regenerate full plan' : 'Generate plan'}
                </Button>
              </div>
            </div>
            {generated && !generatedCurrent ? (
              <p
                role="status"
                className="border-b bg-warning/10 px-4 py-2 text-xs leading-5 text-muted-foreground"
              >
                Settings changed after this plan was drafted. Update or regenerate the plan before
                saving; the earlier plan cannot be saved.
              </p>
            ) : null}
            <div className="px-3 py-3 sm:px-4">
              <WorkflowDesignerPreview
                plan={livePreviewPlan}
                steps={livePreviewPlan ? flowSteps : undefined}
                outline={outline ?? undefined}
                onSelectStep={(id) => {
                  if (pendingRef.current === null && generatedCurrent) setSelectedStepId(id);
                }}
                disabled={pending !== null}
              />
            </div>
          </section>

          {automationId && savedRevision > 0 ? (
            <section
              aria-labelledby={patchHeadingId}
              className="space-y-2.5 rounded-xl border bg-card p-4 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id={patchHeadingId} className="font-serif text-lg font-semibold">
                  Patch saved plan
                </h2>
                <Badge variant="outline" className="font-normal">
                  Saved revision {savedRevision}
                </Badge>
              </div>
              <Label htmlFor={patchId}>Patch plan</Label>
              <p id={`${patchId}-help`} className="text-xs leading-5 text-muted-foreground">
                Request a change to the saved plan. The authoring model sees your request and saved
                plan, not recordings; your prompt and enabled revision stay unchanged.
                {patchBase ? ' Previewing again replaces this unsaved patch.' : ''}
              </p>
              <Textarea
                id={patchId}
                aria-describedby={`${patchId}-help`}
                rows={2}
                value={patchInstruction}
                maxLength={MAX_AUTOMATION_PROMPT}
                placeholder="Use a specific issue title based on what failed in the recording."
                disabled={pending !== null || !canPatch}
                onChange={(event) => setPatchInstruction(event.target.value)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending !== null || !canPatch || patchInstruction.trim().length === 0}
                  onClick={() => void patchPlan()}
                >
                  <WandSparkles aria-hidden="true" />
                  Preview patch
                </Button>
                {!canPatch ? (
                  <p className="text-xs leading-5 text-muted-foreground">{patchBlocked}</p>
                ) : null}
              </div>
              {patchedSteps ? (
                <div role="status" className="space-y-1 rounded-lg border bg-muted/20 p-3 text-sm">
                  <p className="font-medium">Unsaved patch</p>
                  {Object.entries(patchedSteps).map(([change, ids]) =>
                    ids.length ? (
                      <p key={change} className="text-xs break-words text-muted-foreground">
                        <span className="capitalize">{change}</span>: {ids.join(', ')}
                      </p>
                    ) : null,
                  )}
                </div>
              ) : null}
            </section>
          ) : null}

          <section
            aria-label="Save and enable"
            className="space-y-3 rounded-xl border bg-card p-4 shadow-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <p
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-1.5 text-xs leading-5 text-muted-foreground"
                >
                  {pending !== null ? (
                    <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
                  ) : (
                    <MessageSquare aria-hidden="true" className="size-3.5 shrink-0" />
                  )}
                  {statusText}
                </p>
                <p className="text-xs leading-5 text-muted-foreground">
                  Saving creates or updates this revision and immediately enables it with the fresh
                  server approval token. If enabling fails, the saved revision stays intact.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={canSave ? 'highlight' : 'outline'}
                  disabled={pending !== null || !canSave}
                  onClick={() => void saveAndEnable()}
                >
                  <Save aria-hidden="true" />
                  Save &amp; enable
                </Button>
                {activeRevision !== null ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending !== null}
                    onClick={() => void pauseAutomation()}
                  >
                    <Pause aria-hidden="true" /> Pause enabled
                  </Button>
                ) : null}
                {initial === null && automationId ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pending !== null}
                    onClick={() =>
                      void navigate({
                        to: '/workflows/$automationId',
                        params: { automationId },
                      })
                    }
                  >
                    Open automation <ArrowRight aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </div>

            {basicsValidation.siteError && attempted ? (
              <p role="alert" className="text-xs text-destructive">
                {basicsValidation.siteError}
              </p>
            ) : null}

            {!preview && !activeSame && automationId && savedRevision > 0 && !dirty ? (
              <p className="text-xs leading-5 text-muted-foreground">
                Enabling is unavailable until the saved plan and its connections validate. Generate
                again after reconnecting.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
