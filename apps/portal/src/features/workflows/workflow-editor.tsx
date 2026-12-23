import { useNavigate } from '@tanstack/react-router';
import { useAction, useMutation } from 'convex/react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  History,
  LoaderCircle,
  MessageSquare,
  Pause,
  Redo2,
  Save,
  Undo2,
  WandSparkles,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import type { IntegrationsOverview } from '@/features/integrations/types';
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
import {
  AutomationBasicsFields,
  AutomationWizardNav,
  SavedPlanPatchPanel,
} from './workflow-editor-steps';
import { ModelsAndToolsFields } from './workflow-setup';
import {
  advanceWizard,
  canContinue,
  canNavigateToWizardStep,
  toolsValidationMessage,
  validateBasics,
  validateTools,
  WIZARD_STEPS,
  wizardStartStep,
  wizardStepBefore,
  wizardStepIndex,
} from './workflow-wizard';
import type { WizardContext, WizardStepId } from './workflow-wizard';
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

export function shouldShowHistoryControls(args: {
  versionCount: number;
  canUndo: boolean;
  canRedo: boolean;
}): boolean {
  return args.versionCount > 1 || args.canUndo || args.canRedo;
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
  const availableSiteIds = useMemo(() => sites.map((site) => site.id), [sites]);
  const availableConnectionIds = useMemo(
    () =>
      mcpConnectionChoices(integrations.connections, integrations.providers)
        .filter(({ connection }) => isConnected(connection))
        .map(({ connection }) => connection._id),
    [integrations.connections, integrations.providers],
  );
  const initialStep = wizardStartStep(
    {
      basics: {
        name: initial?.name ?? '',
        prompt: initialBuilder.prompt,
        embedId: initial?.draft.embedId ?? null,
      },
      builder: initialBuilder,
      availableConnectionIds,
      availableSiteIds,
      generated: initialResult !== null,
      generatedCurrent: initialResult !== null,
    },
    Boolean(initial?.draft.plan),
  );

  const [step, setStep] = useState<WizardStepId>(initialStep);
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
  const [generated, setGenerated] = useState<GenerateResult | null>(initialResult);
  const [generatedBuilder, setGeneratedBuilder] = useState<BuilderState | null>(() =>
    initialResult ? initialBuilder : null,
  );
  const [dirty, setDirty] = useState(false);
  const [generatedFromSaved, setGeneratedFromSaved] = useState(Boolean(initialResult));
  const [patchInstruction, setPatchInstruction] = useState('');
  const [patchBase, setPatchBase] = useState<GenerateResult | null>(null);
  const [patchedSteps, setPatchedSteps] = useState<DesignerPatchSummary | null>(null);
  const [patchOpen, setPatchOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const versionSelectId = useId();
  const previewHeadingId = useId();
  const chatPanelId = useId();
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

  useEffect(() => {
    if (question !== null || outline !== null || selectedStepId !== null) setChatOpen(true);
  }, [question, outline, selectedStepId]);

  const baseBasics = { name, prompt: builder.prompt, embedId };
  const basicsValidation = validateBasics(baseBasics, availableSiteIds);
  const siteResolution = resolveSiteTarget(embedId, sites);
  const siteMissing = embedId !== null && siteResolution.missing;
  const toolsError = toolsValidationMessage({ builder, availableConnectionIds });
  const generatedCurrent = !generationInputsChanged(builder, generatedBuilder);
  const designUnresolved = isDesignUnresolved({ question, outline });
  const wizardContext: WizardContext = {
    basics: baseBasics,
    builder,
    availableConnectionIds,
    availableSiteIds,
    generated: generated !== null,
    generatedCurrent,
  };
  const currentValid = canContinue(step, wizardContext);
  const canGenerateFromPrompt =
    !generated &&
    !designUnresolved &&
    basicsValidation.ok &&
    builder.prompt.length <= MAX_AUTOMATION_PROMPT &&
    canContinue('tools', wizardContext);
  const chatLockedOpen = designUnresolved || selectedStepId !== null;
  const chatVisible = chatOpen || chatLockedOpen;
  const stepIndex = wizardStepIndex(step);
  const stepMeta = WIZARD_STEPS[stepIndex]!;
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
        help: 'The designer sees your prompt and tool metadata, never recordings.',
        send: 'Design plan',
      }
    : question
      ? {
          label: 'Your answer',
          placeholder:
            question.choices.length > 0
              ? 'Choose a suggested reply or type your answer.'
              : 'Type your answer to continue designing.',
          help: 'Answer to finish the plan.',
          send: 'Send answer',
        }
      : !generated
        ? {
            label: 'Add optional instructions',
            placeholder: 'Optional details for the first draft.',
            help: 'Leave blank to generate from your saved prompt.',
            send: 'Generate plan',
          }
        : {
            label: 'Request a change',
            placeholder: 'Use a shorter title for the write step, or describe another adjustment.',
            help: 'Select a step to target it, or describe the change.',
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
    setError(null);
  }

  function showValidationErrors() {
    setAttempted(true);
    if (!validateBasics(baseBasics, availableSiteIds).ok) {
      setStep('basics');
      return;
    }
    if (toolsError !== null) setStep('tools');
  }

  function goToStep(target: WizardStepId) {
    if (pendingRef.current !== null || target === step) return;
    if (!canNavigateToWizardStep(target, wizardContext)) {
      const fallback =
        target === 'review' && canNavigateToWizardStep('tools', wizardContext) ? 'tools' : 'basics';
      setStep(fallback);
      setAttempted(true);
      setError(null);
      return;
    }
    setStep(target);
    setAttempted(false);
    setError(null);
  }

  function nextStep() {
    if (pendingRef.current !== null) return;
    setAttempted(true);
    const result = advanceWizard(step, wizardContext);
    if (!result.advanced) return;
    setStep(result.step);
    setAttempted(false);
    setError(null);
  }

  function backStep() {
    if (pendingRef.current !== null) return;
    const previous = wizardStepBefore(step);
    if (!previous) return;
    setStep(previous);
    setAttempted(false);
    setError(null);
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

  function generateFromPrompt() {
    if (pendingRef.current !== null || generated || designUnresolved) return;
    if (!validDesignInputs(builder)) {
      showValidationErrors();
      return;
    }
    setAttempted(false);
    setComposer('');
    const hasPromptMessage = messagesRef.current.some(
      (message) => message.role === 'user' && message.kind === 'prompt',
    );
    if (!hasPromptMessage) {
      appendMessage({ role: 'user', kind: 'prompt', text: builder.prompt });
    }
    const nextTurns = [...turnsRef.current];
    turnsRef.current = nextTurns;
    setTurns(nextTurns);
    void runDesignCall({
      kind: nextTurns.length === 0 ? 'initial' : 'change',
      builder,
      turns: nextTurns,
      basePlan: null,
    });
  }

  function submitComposer() {
    if (pendingRef.current !== null) return;
    const text = composer.trim();
    if (text.length === 0) {
      if (canGenerateFromPrompt) generateFromPrompt();
      return;
    }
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
      setPatchOpen(false);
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
  const previewBadge = designPending
    ? 'Designing'
    : designUnresolved
      ? 'Clarifying'
      : generated
        ? generatedCurrent
          ? 'Plan ready'
          : 'Stale plan'
        : 'Waiting for plan';

  const showHistoryControls = shouldShowHistoryControls({ versionCount, canUndo, canRedo });

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[210px_minmax(0,1fr)] lg:gap-6">
      <aside className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <span
            role="status"
            aria-live="polite"
            className="text-[11px] font-medium text-muted-foreground"
          >
            Step {stepIndex + 1} of {WIZARD_STEPS.length}
          </span>
          <Badge variant={statusPresentation.variant} className="font-normal">
            {statusPresentation.label}
          </Badge>
        </div>
        <AutomationWizardNav
          currentStep={step}
          context={wizardContext}
          disabled={pending !== null}
          onJump={goToStep}
        />
        {activeRevision !== null ? (
          <p className="px-1 text-[11px] text-muted-foreground">Revision {activeRevision} active</p>
        ) : null}
      </aside>

      <div className="min-w-0 space-y-3">
        {error ? (
          <ErrorNotice
            title="Couldn’t update the automation"
            description={error}
            onRetry={failedAttempt ? retryDesign : undefined}
            retryLabel="Retry design"
          />
        ) : null}

        <Card role="region" aria-label={stepMeta.title} className="gap-0 overflow-hidden py-0">
          <CardContent className={cn(step === 'review' ? 'px-4 py-4 sm:px-5' : 'px-6 py-5')}>
            {step === 'basics' ? (
              <AutomationBasicsFields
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
                prompt={builder.prompt}
                onPromptChange={(value) => {
                  updateBuilder({ ...builder, prompt: value });
                }}
                promptError={basicsValidation.promptError}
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
              />
            ) : null}

            {step === 'tools' ? (
              <div className={cn('space-y-4', stepEntrance)}>
                {attempted && toolsError ? (
                  <p
                    id="wizard-tools-error"
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
                  >
                    {toolsError}
                  </p>
                ) : null}
                <ModelsAndToolsFields
                  idPrefix="wizard"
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
                  disabled={pending !== null}
                />
              </div>
            ) : null}

            {step === 'review' ? (
              <div className={cn('space-y-3', stepEntrance)}>
                <section
                  aria-label="Save and enable"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending !== null}
                      onClick={backStep}
                    >
                      <ArrowLeft aria-hidden="true" /> Back
                    </Button>
                    <p
                      role="status"
                      aria-live="polite"
                      className="flex min-w-0 items-center gap-1.5 text-xs leading-5 text-muted-foreground"
                    >
                      {pending !== null ? (
                        <LoaderCircle
                          aria-hidden="true"
                          className="size-3.5 shrink-0 animate-spin"
                        />
                      ) : null}
                      {statusText}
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
                </section>

                {basicsValidation.siteError && attempted ? (
                  <p role="alert" className="text-xs text-destructive">
                    {basicsValidation.siteError}
                  </p>
                ) : null}

                <section aria-labelledby={previewHeadingId} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 id={previewHeadingId} className="font-serif text-lg font-semibold">
                        Live preview
                      </h2>
                      <Badge variant="outline" className="font-normal">
                        {previewBadge}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {showHistoryControls ? (
                        <>
                          {versionCount > 1 ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                              <History aria-hidden="true" className="size-3.5" />
                              Version {history.index + 1} of {versionCount}
                            </span>
                          ) : null}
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
                          {versionCount > 1 ? (
                            <>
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
                        </>
                      ) : null}
                      {!generated ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="highlight"
                          disabled={pending !== null || !canGenerateFromPrompt}
                          onClick={generateFromPrompt}
                        >
                          <WandSparkles aria-hidden="true" />
                          Generate plan
                        </Button>
                      ) : (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              pending !== null || question !== null || !builder.prompt.trim()
                            }
                            onClick={regeneratePlan}
                          >
                            <WandSparkles aria-hidden="true" />
                            Regenerate full plan
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={chatVisible ? 'secondary' : 'outline'}
                            aria-expanded={chatVisible}
                            aria-controls={chatPanelId}
                            disabled={pending !== null || chatLockedOpen}
                            onClick={() => setChatOpen(!chatVisible)}
                          >
                            <MessageSquare aria-hidden="true" />
                            Request a change
                            <ChevronDown
                              aria-hidden="true"
                              className={cn(
                                'size-3.5 transition-transform',
                                chatVisible && 'rotate-180',
                              )}
                            />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {generated && !generatedCurrent ? (
                    <p
                      role="status"
                      className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs leading-5 text-muted-foreground"
                    >
                      Settings changed. Regenerate before saving.
                    </p>
                  ) : null}

                  {chatVisible ? (
                    <div id={chatPanelId}>
                      <WorkflowDesignerChat
                        messages={messages}
                        question={question}
                        selectedStep={selectedStep}
                        composerValue={composer}
                        composerMaxLength={
                          builder.prompt.trim().length === 0
                            ? MAX_AUTOMATION_PROMPT
                            : MAX_DESIGN_ANSWER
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
                        canSendWithoutText={canGenerateFromPrompt}
                      />
                    </div>
                  ) : null}

                  <WorkflowDesignerPreview
                    plan={livePreviewPlan}
                    steps={livePreviewPlan ? flowSteps : undefined}
                    outline={outline ?? undefined}
                    onSelectStep={(id) => {
                      if (pendingRef.current === null && generatedCurrent) {
                        setSelectedStepId(id);
                      }
                    }}
                    disabled={pending !== null}
                  />
                </section>

                {automationId && savedRevision > 0 ? (
                  <SavedPlanPatchPanel
                    savedRevision={savedRevision}
                    open={patchOpen}
                    onOpenChange={setPatchOpen}
                    instruction={patchInstruction}
                    onInstructionChange={setPatchInstruction}
                    canPatch={canPatch}
                    blockedReason={patchBlocked}
                    pending={pending !== null}
                    patchedSteps={patchedSteps}
                    onPreviewPatch={() => void patchPlan()}
                  />
                ) : null}
              </div>
            ) : null}
          </CardContent>

          {step !== 'review' ? (
            <CardFooter className="flex flex-wrap items-center gap-2 border-t px-6 py-4">
              {wizardStepBefore(step) ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending !== null}
                  onClick={backStep}
                >
                  <ArrowLeft aria-hidden="true" /> Back
                </Button>
              ) : null}
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                {attempted && !currentValid ? (
                  <p role="alert" className="text-xs text-destructive">
                    Complete this step to continue.
                  </p>
                ) : null}
                <Button
                  type="button"
                  variant="highlight"
                  size="sm"
                  disabled={pending !== null}
                  onClick={nextStep}
                >
                  Continue <ArrowRight aria-hidden="true" />
                </Button>
              </div>
            </CardFooter>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
