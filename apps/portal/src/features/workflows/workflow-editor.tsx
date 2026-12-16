import { Link, useNavigate } from '@tanstack/react-router';
import { useAction, useMutation } from 'convex/react';
import {
  ArrowLeft,
  ArrowRight,
  CircleDot,
  ListChecks,
  Pause,
  Play,
  Save,
  WandSparkles,
  Workflow,
} from 'lucide-react';
import { useId, useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import type { IntegrationsOverview } from '@/features/integrations/types';
import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';
import { cn } from '@/lib/utils';
import type { WorkflowPlan, WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
import { isConnected, mcpConnectionChoices, MAX_AUTOMATION_PROMPT } from './automation-model';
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
  SessionAutomationSaved,
  SiteOption,
  WorkflowPlanPreview,
} from './types';
import { WorkflowCanvas } from './workflow-canvas';
import { ModelsAndToolsFields, SELECT_CLASS } from './workflow-setup';
import {
  advanceWizard,
  canContinue,
  MAX_AUTOMATION_NAME,
  validateBasics,
  WIZARD_STEPS,
  wizardStepAfter,
  wizardStepBefore,
  wizardStepIndex,
} from './workflow-wizard';
import type { WizardContext, WizardStepId } from './workflow-wizard';
import { automationStatusPresentation, resolveSiteTarget } from './workflow-detail-model';

const stepEntrance =
  'motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-200 motion-safe:ease-out';

type GenerateResult = {
  plan: WorkflowPlan;
  steps: WorkflowPlanFlowStep[];
  judgeIncluded: boolean;
};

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
      return 'The saved revision or its approval changed. Reload and approve again.';
    case 'workflow_connections_required':
      return 'Choose connected MCP connections with eligible tools, then generate again.';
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
  const generateAction = useAction(api.sessionAutomation.generate);
  const enableMutation = useMutation(api.sessionAutomation.enable);
  const pause = useMutation(api.sessionAutomation.pause);

  const initialBuilder = initial
    ? builderFromDraft(initial.draft, integrations.connections, integrations.providers)
    : emptyBuilder();
  const [step, setStep] = useState<WizardStepId>(initial?.draft.plan ? 'review' : 'basics');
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
  const [generated, setGenerated] = useState<GenerateResult | null>(() =>
    initial?.draft.plan
      ? {
          plan: initial.draft.plan,
          steps: initial.planPreview?.steps ?? [],
          judgeIncluded: initial.draft.plan.steps.some(
            (entry) => entry.type === 'judge' || entry.type === 'agent',
          ),
        }
      : null,
  );
  const [generatedBuilder, setGeneratedBuilder] = useState<BuilderState | null>(() =>
    initial?.draft.plan ? initialBuilder : null,
  );
  const [dirty, setDirty] = useState(false);
  const [generatedFromSaved, setGeneratedFromSaved] = useState(Boolean(initial?.draft.plan));
  const [patchInstruction, setPatchInstruction] = useState('');
  const [patchBase, setPatchBase] = useState<GenerateResult | null>(null);
  const [patchedSteps, setPatchedSteps] = useState<ReturnType<typeof summarizePlanPatch> | null>(
    null,
  );
  const patchId = useId();
  const [confirmedToken, setConfirmedToken] = useState<string | null>(null);
  const [pending, setPending] = useState<'generate' | 'patch' | 'save' | 'enable' | 'pause' | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const availableSiteIds = sites.map((site) => site.id);
  const basics = { name, prompt: builder.prompt, embedId };
  const basicsValidation = validateBasics(basics, availableSiteIds);
  const siteResolution = resolveSiteTarget(embedId, sites);
  const siteMissing = embedId !== null && siteResolution.missing;
  const chosenSiteLabel =
    embedId === null
      ? 'all sites'
      : siteResolution.site
        ? siteResolution.site.name
        : 'an unavailable site';
  const chosenMcp = mcpConnectionChoices(integrations.connections, integrations.providers);
  const availableConnectionIds = chosenMcp
    .filter(({ connection }) => isConnected(connection))
    .map(({ connection }) => connection._id);
  const generatedCurrent = !generationInputsChanged(builder, generatedBuilder);
  const context: WizardContext = {
    basics,
    builder,
    availableConnectionIds,
    availableSiteIds,
    generated: generated !== null,
    generatedCurrent,
  };
  const currentValid = canContinue(step, context);
  const savedPatchPlan = patchBase ?? (generatedFromSaved ? generated : null);
  const savedModelStep = savedPatchPlan?.plan.steps.find(
    (entry) => entry.type === 'judge' || entry.type === 'agent',
  );
  const patchKeepsRuntimeModel =
    !savedModelStep ||
    (savedModelStep.connectionId === builder.judgeModelId &&
      (generatedBuilder?.judgeModel ?? null) === builder.judgeModel);
  const canPatch =
    savedRevision > 0 &&
    savedPatchPlan !== null &&
    builder.prompt === generatedBuilder?.prompt &&
    patchKeepsRuntimeModel &&
    canContinue('tools', context);
  const preview =
    !dirty &&
    automationId !== null &&
    savedRevision > 0 &&
    savedPreview?.revision === savedRevision &&
    (activeRevision === null || activeRevision !== savedRevision)
      ? savedPreview
      : null;
  const approvalConfirmed = preview !== null && confirmedToken === preview.approvalToken;
  const activeSame = activeRevision !== null && activeRevision === savedRevision;
  const statusPresentation = automationStatusPresentation(lifecycle);
  const stepMeta = WIZARD_STEPS[wizardStepIndex(step)]!;

  function markEdited() {
    setDirty(true);
    setConfirmedToken(null);
    setSavedPreview(null);
    setError(null);
  }

  function next() {
    setAttempted(true);
    const result = advanceWizard(step, context);
    if (result.advanced) {
      setStep(result.step);
      setAttempted(false);
    }
  }

  function back() {
    const previous = wizardStepBefore(step);
    if (!previous) return;
    setStep(previous);
    setAttempted(false);
    setError(null);
  }

  function jumpTo(target: WizardStepId) {
    const targetIndex = wizardStepIndex(target);
    const currentIndex = wizardStepIndex(step);
    if (targetIndex > currentIndex && !currentValid) {
      setAttempted(true);
      return;
    }
    setStep(target);
    setAttempted(false);
    setError(null);
  }

  async function generatePlan() {
    if (pending || !canContinue('tools', context)) return;
    setPending('generate');
    setError(null);
    setConfirmedToken(null);
    try {
      const result = (await generateAction({
        expectedOrgId,
        prompt: builder.prompt,
        modelId: builder.modelId!,
        model: builder.model ?? undefined,
        connectionIds: builder.connectionIds,
        judgeModelId: builder.judgeModelId,
        judgeModel: builder.judgeModel ?? undefined,
      })) as GenerateResult;
      setGenerated(result);
      setGeneratedBuilder(builder);
      setGeneratedFromSaved(false);
      setPatchBase(null);
      setPatchedSteps(null);
      setDirty(true);
      setSavedPreview(null);
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setPending(null);
    }
  }

  async function patchPlan() {
    const instruction = patchInstruction.trim();
    if (pending || !canPatch || !automationId || !generated || !builder.modelId || !instruction)
      return;
    setPending('patch');
    setError(null);
    setConfirmedToken(null);
    try {
      const result = await generateAction({
        expectedOrgId,
        prompt: builder.prompt,
        modelId: builder.modelId,
        model: builder.model ?? undefined,
        connectionIds: builder.connectionIds,
        judgeModelId: builder.judgeModelId,
        judgeModel: builder.judgeModel ?? undefined,
        patch: { automationId, revision: savedRevision, instruction },
      });
      const base = patchBase ?? generated;
      setPatchBase(base);
      setPatchedSteps(summarizePlanPatch(base, result));
      setGenerated(result);
      setGeneratedBuilder(builder);
      setGeneratedFromSaved(false);
      markEdited();
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setPending(null);
    }
  }

  async function saveDraft(): Promise<SessionAutomationSaved | null> {
    if (!generated || !generatedCurrent || pending || !basicsValidation.ok) return null;
    setPending('save');
    setError(null);
    setConfirmedToken(null);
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
      setGenerated((current) =>
        current
          ? {
              ...current,
              plan: result.plan ?? current.plan,
              steps: result.planPreview?.steps.length ? result.planPreview.steps : current.steps,
            }
          : current,
      );
      setGeneratedBuilder(builder);
      setGeneratedFromSaved(true);
      setPatchBase(null);
      setPatchedSteps(null);
      setPatchInstruction('');
      setDirty(false);
      setLifecycle(result.status);
      return result;
    } catch (failure) {
      setError(describeFailure(failure));
      return null;
    } finally {
      setPending(null);
    }
  }

  async function enableRevision() {
    if (!automationId || !preview || !approvalConfirmed || pending) return;
    setPending('enable');
    setError(null);
    try {
      await enableMutation({
        expectedOrgId,
        automationId,
        revision: savedRevision,
        expectedActiveRevision: activeRevision,
        approvalToken: preview.approvalToken,
      });
      setActiveRevision(savedRevision);
      setLifecycle('enabled');
      setConfirmedToken(null);
      await navigate({
        to: '/workflows/$automationId',
        params: { automationId },
      });
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setPending(null);
    }
  }

  async function pauseAutomation() {
    if (!automationId || activeRevision === null || pending) return;
    setPending('pause');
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
      setPending(null);
    }
  }

  async function saveAndOpen() {
    const saved = await saveDraft();
    if (!saved) return;
    await navigate({ to: '/workflows/$automationId', params: { automationId: saved.id } });
  }

  const flowSteps = generated?.steps.length ? generated.steps : (preview?.steps ?? []);
  const flowPlan = generated?.plan ?? initial?.draft.plan;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <aside className="space-y-5">
        <div key={step} className={cn('space-y-3', stepEntrance)}>
          <div className="flex flex-wrap items-center gap-2">
            <Eyebrow>
              Step {wizardStepIndex(step) + 1} of {WIZARD_STEPS.length}
            </Eyebrow>
            <Badge variant={statusPresentation.variant} className="font-normal">
              {statusPresentation.label}
            </Badge>
          </div>
          <h2 className="font-serif text-3xl font-semibold tracking-tight">
            <MarkerUnderline>{stepMeta.title}</MarkerUnderline>
          </h2>
          <p className="max-w-prose text-sm leading-6 text-muted-foreground">
            {stepMeta.description}
          </p>
        </div>

        <ol className="space-y-1" aria-label="Automation steps">
          {WIZARD_STEPS.map((entry, index) => {
            const current = entry.id === step;
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-current={current ? 'step' : undefined}
                  onClick={() => jumpTo(entry.id)}
                  className={cn(
                    'w-full rounded-lg px-2.5 py-2 text-left text-sm font-medium motion-safe:transition-colors motion-safe:duration-150',
                    current
                      ? 'bg-highlight/15 text-foreground hover:bg-highlight/25'
                      : 'text-muted-foreground hover:bg-muted/60',
                    'focus-visible:ring-2 focus-visible:ring-ring',
                  )}
                >
                  {index + 1}. {entry.title}
                </button>
              </li>
            );
          })}
        </ol>

        {automationId ? (
          <Button variant="outline" size="sm" asChild>
            <Link to="/workflows/$automationId" params={{ automationId }}>
              <ArrowLeft aria-hidden="true" /> Back to automation
            </Link>
          </Button>
        ) : (
          <Button variant="outline" size="sm" asChild>
            <Link to="/workflows">
              <ArrowLeft aria-hidden="true" /> Back to automations
            </Link>
          </Button>
        )}
      </aside>

      <div className="space-y-4">
        {error ? <ErrorNotice title="Couldn’t update the automation" description={error} /> : null}

        {step === 'basics' ? (
          <Card className={cn('border-t-4 border-t-highlight', stepEntrance)}>
            <CardHeader>
              <CardTitle>Name this automation</CardTitle>
              <CardDescription>
                The name is yours alone. It never replaces a connection label. Choose whether every
                registered site or one specific site can start this automation.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Label htmlFor="automation-name">Automation name</Label>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {name.length} / {MAX_AUTOMATION_NAME}
                  </span>
                </div>
                <Input
                  id="automation-name"
                  value={name}
                  maxLength={MAX_AUTOMATION_NAME}
                  disabled={pending !== null}
                  aria-invalid={attempted && basicsValidation.nameError !== null}
                  aria-describedby="automation-name-error"
                  onChange={(event) => {
                    setName(event.target.value);
                    markEdited();
                  }}
                  placeholder="Create a follow-up when a checkout bug repeats"
                />
                <p id="automation-name-error" role="alert" className="text-xs text-destructive">
                  {attempted && basicsValidation.nameError ? basicsValidation.nameError : ''}
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Label htmlFor="automation-prompt">Workflow prompt</Label>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {builder.prompt.length} / {MAX_AUTOMATION_PROMPT}
                  </span>
                </div>
                <Textarea
                  id="automation-prompt"
                  value={builder.prompt}
                  rows={6}
                  maxLength={MAX_AUTOMATION_PROMPT}
                  disabled={pending !== null}
                  aria-invalid={attempted && basicsValidation.promptError !== null}
                  aria-describedby="automation-prompt-help"
                  onChange={(event) => {
                    setBuilder({ ...builder, prompt: event.target.value });
                    markEdited();
                  }}
                  placeholder="When a recording shows a repeated checkout failure, look up an existing report and create a new one only if none is found."
                />
                <p id="automation-prompt-help" className="text-xs leading-5 text-muted-foreground">
                  The authoring model sees this prompt and eligible tool metadata, never the
                  recording. {attempted && basicsValidation.promptError}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="automation-site">Assigned site</Label>
                <select
                  id="automation-site"
                  value={embedId ?? ''}
                  disabled={pending !== null}
                  aria-invalid={(attempted || siteMissing) && basicsValidation.siteError !== null}
                  aria-describedby="automation-site-help automation-site-error"
                  className={SELECT_CLASS}
                  onChange={(event) => {
                    const next = event.target.value;
                    setEmbedId(next === '' ? null : (next as Id<'embeds'>));
                    markEdited();
                  }}
                >
                  <option value="">All sites</option>
                  {siteMissing && embedId !== null ? (
                    <option value={embedId} disabled>
                      Site removed — choose another
                    </option>
                  ) : null}
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name} — {site.origin}
                    </option>
                  ))}
                </select>
                <p id="automation-site-help" className="text-xs leading-5 text-muted-foreground">
                  Only processed captures from the assigned site start this automation. All sites
                  allows any registered site.
                  {sites.length === 0 ? (
                    <>
                      {' '}
                      No sites are registered yet.{' '}
                      <Link
                        to="/admin"
                        className="font-medium text-foreground underline underline-offset-4"
                      >
                        Register a site in Admin → Sites
                      </Link>
                      .
                    </>
                  ) : null}
                </p>
                <p id="automation-site-error" role="alert" className="text-xs text-destructive">
                  {(attempted || siteMissing) && basicsValidation.siteError
                    ? basicsValidation.siteError
                    : ''}
                </p>
              </div>
            </CardContent>
          </Card>
        ) : null}

        {step === 'tools' ? (
          <Card className={cn('border-t-4 border-t-highlight', stepEntrance)}>
            <CardHeader>
              <CardTitle>Choose models and tools</CardTitle>
              <CardDescription>
                Runtime judgment is optional. MCP labels stay exactly as the admin saved them.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ModelsAndToolsFields
                idPrefix="wizard"
                modelId={builder.modelId}
                model={builder.model}
                onModelChange={(id, model) => {
                  setBuilder({ ...builder, modelId: id, model });
                  markEdited();
                }}
                onModelSelect={(model) => {
                  setBuilder({ ...builder, model });
                  markEdited();
                }}
                judgeModelId={builder.judgeModelId}
                judgeModel={builder.judgeModel}
                onJudgeChange={(id, model) => {
                  setBuilder({ ...builder, judgeModelId: id, judgeModel: model });
                  markEdited();
                }}
                onJudgeModelSelect={(model) => {
                  setBuilder({ ...builder, judgeModel: model });
                  markEdited();
                }}
                connections={integrations.connections}
                providers={integrations.providers}
                connectionIds={builder.connectionIds}
                onConnectionIdsChange={(ids) => {
                  setBuilder({ ...builder, connectionIds: ids });
                  markEdited();
                }}
                disabled={pending !== null}
              />
            </CardContent>
          </Card>
        ) : null}

        {step === 'review' ? (
          <Card className={cn('border-t-4 border-t-highlight', stepEntrance)}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-1">
                  <CardTitle>Exact executable flow</CardTitle>
                  <CardDescription>
                    {embedId === null
                      ? 'A processed capture from any site is eligible for this plan (All sites). No step is inferred at runtime.'
                      : siteResolution.site
                        ? `A processed capture from ${siteResolution.site.name} starts this plan. No step is inferred at runtime.`
                        : 'The assigned site is no longer available. Choose an available site or All sites before saving. No step is inferred at runtime.'}
                  </CardDescription>
                </div>
                <Badge variant="outline" className="font-normal">
                  {name.trim() || 'Untitled automation'}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                {automationId && savedRevision > 0 ? (
                  <section className="space-y-3">
                    <div className="space-y-1">
                      <Label htmlFor={patchId}>Patch plan</Label>
                      <p id={`${patchId}-help`} className="text-xs leading-5 text-muted-foreground">
                        The authoring model sees your change request and saved plan, not recordings.
                        Review the result before saving. Your original prompt and any enabled
                        revision stay unchanged.
                        {patchBase ? ' Previewing again replaces this unsaved patch.' : ''}
                      </p>
                    </div>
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
                        variant="highlight"
                        disabled={pending !== null || !canPatch || !patchInstruction.trim()}
                        onClick={() => void patchPlan()}
                      >
                        <WandSparkles aria-hidden="true" />
                        Preview patch
                      </Button>
                      {!canPatch ? (
                        <p className="text-xs text-muted-foreground">
                          {!generatedFromSaved && !patchBase
                            ? 'Save or discard the regenerated plan before patching.'
                            : builder.prompt !== generatedBuilder?.prompt
                              ? 'Restore the saved prompt to patch the current plan.'
                              : !patchKeepsRuntimeModel
                                ? 'Restore the saved runtime model to patch the current plan.'
                                : 'Choose an authoring model and connected tools to patch this plan.'}
                        </p>
                      ) : null}
                    </div>
                    {patchedSteps ? (
                      <div role="status" className="space-y-1 text-sm">
                        <p className="font-medium">Unsaved patch</p>
                        {Object.entries(patchedSteps).map(([change, ids]) =>
                          ids.length ? (
                            <p key={change} className="break-words text-xs text-muted-foreground">
                              <span className="capitalize">{change}</span>: {ids.join(', ')}
                            </p>
                          ) : null,
                        )}
                      </div>
                    ) : null}
                  </section>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={generated ? 'outline' : 'highlight'}
                    disabled={pending !== null || !canContinue('tools', context)}
                    onClick={() => void generatePlan()}
                  >
                    <Workflow aria-hidden="true" />
                    {generated ? 'Regenerate full plan' : 'Generate plan'}
                  </Button>
                  {generated ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      {generatedCurrent
                        ? generated.steps.length > 0
                          ? patchedSteps
                            ? 'Review the patched plan.'
                            : 'Plan ready for review.'
                          : 'Saved plan loaded. Patch it or regenerate the full plan to refresh the preview.'
                        : 'Inputs changed. Preview a patch or regenerate before saving.'}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Generation is one-time authoring; it does not run the plan.
                    </p>
                  )}
                </div>

                {flowPlan && flowSteps.length > 0 ? (
                  <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
                    <WorkflowCanvas plan={flowPlan} steps={flowSteps} />
                  </div>
                ) : (
                  <div className="py-10 text-center">
                    <span className="mx-auto grid size-12 place-items-center rounded-xl bg-highlight text-highlight-foreground">
                      <ListChecks aria-hidden="true" className="size-5" />
                    </span>
                    <p className="mt-4 font-serif text-xl font-semibold">No preview yet</p>
                    <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
                      Generate to see every exact step, branch, argument, and approved write before
                      anything is saved.
                    </p>
                  </div>
                )}
              </div>

              <section className="space-y-4 border-t pt-5">
                <div className="space-y-1">
                  <h3 className="font-serif text-lg font-semibold">Save or enable</h3>
                  <p className="text-sm text-muted-foreground">
                    Saving creates an inactive draft. Enabling is a separate, explicit approval of
                    the exact saved revision.
                  </p>
                </div>
                {basicsValidation.siteError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {basicsValidation.siteError}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="highlight"
                    disabled={
                      pending !== null || !generated || !generatedCurrent || !basicsValidation.ok
                    }
                    onClick={() => void saveDraft()}
                  >
                    <Save aria-hidden="true" />
                    {automationId ? 'Save changes' : 'Create inactive draft'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={
                      pending !== null || !generated || !generatedCurrent || !basicsValidation.ok
                    }
                    onClick={() => void saveAndOpen()}
                  >
                    Save &amp; open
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
                </div>

                <p
                  role="status"
                  aria-live="polite"
                  className="text-xs leading-5 text-muted-foreground"
                >
                  {pending === 'generate' || pending === 'patch'
                    ? pending === 'patch'
                      ? 'Preparing patch…'
                      : 'Generating…'
                    : pending === 'save'
                      ? 'Saving…'
                      : pending === 'enable'
                        ? 'Enabling…'
                        : pending === 'pause'
                          ? 'Pausing…'
                          : dirty
                            ? 'Unsaved changes. Save the exact generated plan to issue approval.'
                            : automationId
                              ? `Draft revision ${savedRevision} is saved.${
                                  activeSame ? ' This revision is enabled.' : ''
                                }`
                              : 'Not saved yet.'}
                </p>

                {preview ? (
                  <div className="space-y-2 rounded-lg border border-highlight/40 bg-highlight/10 p-3">
                    <label className="flex items-start gap-2.5 text-xs leading-5">
                      <input
                        type="checkbox"
                        checked={approvalConfirmed}
                        disabled={pending !== null}
                        onChange={(event) =>
                          setConfirmedToken(event.target.checked ? preview.approvalToken : null)
                        }
                        className="mt-0.5 size-4 accent-primary"
                      />
                      <span>
                        I approve running exactly the steps shown for revision {preview.revision}{' '}
                        for {chosenSiteLabel}.
                        {activeRevision !== null && !activeSame
                          ? ` Revision ${activeRevision} stays enabled until this succeeds.`
                          : ''}
                      </span>
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      disabled={pending !== null || !approvalConfirmed}
                      onClick={() => void enableRevision()}
                    >
                      <Play aria-hidden="true" /> Approve &amp; enable
                    </Button>
                  </div>
                ) : automationId && savedRevision > 0 && !dirty ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    Approval is unavailable until the saved plan and its connections validate.
                    Generate again after reconnecting.
                  </p>
                ) : null}

                {automationId ? (
                  <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                    <CircleDot aria-hidden="true" className="size-4 text-muted-foreground" />
                    <p className="text-xs text-muted-foreground">
                      The draft is isolated from every other automation.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="ml-auto"
                      onClick={() =>
                        void navigate({
                          to: '/workflows/$automationId',
                          params: { automationId },
                        })
                      }
                    >
                      Open automation <ArrowRight aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </section>
            </CardContent>
          </Card>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending !== null || wizardStepBefore(step) === null}
            onClick={back}
          >
            <ArrowLeft aria-hidden="true" /> Back
          </Button>
          <div className="flex items-center gap-2">
            {attempted && !currentValid ? (
              <p role="alert" className="text-xs text-destructive">
                Complete this step to continue.
              </p>
            ) : null}
            {wizardStepAfter(step) ? (
              <Button
                type="button"
                variant="highlight"
                size="sm"
                disabled={pending !== null}
                onClick={next}
              >
                Continue <ArrowRight aria-hidden="true" />
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending !== null}
                onClick={next}
              >
                Review complete
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
