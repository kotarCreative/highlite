import {
  Braces,
  Check,
  CircleAlert,
  CircleDashed,
  Code2,
  FlaskConical,
  ListTree,
  MousePointerClick,
  Play,
  RotateCcw,
  ShieldAlert,
  Workflow,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  compileWorkflowPlanSource,
  workflowPlanFlow,
} from '../../../convex/automations/workflowPlan';
import type { WorkflowPlan, WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
import { WorkflowCanvas } from './workflow-canvas';
import { defaultSimulationMocks, simulateWorkflowPlan } from './workflow-simulation';
import type {
  WorkflowSimulationMocks,
  WorkflowSimulationResult,
  WorkflowSimulationTraceEntry,
} from './workflow-simulation';

export type WorkflowDesignerOutlineItem = {
  label: string;
  unresolved: boolean;
};

export type WorkflowDesignerPreviewProps = {
  /** The same canonical plan type rendered by the existing workflow flowchart. */
  plan: WorkflowPlan | null;
  /**
   * Exact flow steps supplied by the caller, including resolved connection
   * labels. Recomputed from the plan only when omitted.
   */
  steps?: readonly WorkflowPlanFlowStep[];
  /** Live, possibly partial outline; omit it when no outline is being streamed. */
  outline?: Array<{ label: string; unresolved: boolean }>;
  /** Called with a plan step id when the user targets a step for edits. */
  onSelectStep: (id: string) => void;
  disabled?: boolean;
};

type PreviewTabId = 'flowchart' | 'code' | 'simulation';

const PREVIEW_TABS: readonly { id: PreviewTabId; label: string; icon: LucideIcon }[] = [
  { id: 'flowchart', label: 'Flowchart', icon: Workflow },
  { id: 'code', label: 'Code Mode', icon: Code2 },
  { id: 'simulation', label: 'Simulation', icon: FlaskConical },
];

function OutlinePreview({ items }: { items: readonly WorkflowDesignerOutlineItem[] }) {
  const headingId = useId();
  const unresolvedCount = items.filter((item) => item.unresolved).length;

  return (
    <section
      aria-labelledby={headingId}
      aria-live="polite"
      className="overflow-hidden rounded-xl border bg-card shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-highlight text-highlight-foreground">
            <ListTree aria-hidden="true" className="size-3.5" />
          </span>
          <h3 id={headingId} className="text-sm font-semibold">
            Live outline
          </h3>
          <Badge
            variant={unresolvedCount > 0 ? 'warning' : 'success'}
            className="font-normal"
            data-outline-status={unresolvedCount > 0 ? 'unresolved' : 'resolved'}
          >
            {unresolvedCount > 0 ? `${unresolvedCount} unresolved` : 'All resolved'}
          </Badge>
        </div>
        <span className="text-[11px] text-muted-foreground">Updates as the plan takes shape</span>
      </div>

      {items.length === 0 ? (
        <p className="px-4 py-4 text-sm leading-6 text-muted-foreground">
          No outline steps yet. They will appear here as the workflow is described.
        </p>
      ) : (
        <ol className="divide-y" aria-label="Plan outline">
          {items.map((item, index) => (
            <li
              key={`${index}-${item.label}`}
              data-outline-unresolved={item.unresolved ? 'true' : 'false'}
              className={cn(
                'flex items-start gap-3 px-4 py-2.5',
                item.unresolved && 'bg-warning/5',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full',
                  item.unresolved ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success',
                )}
              >
                {item.unresolved ? (
                  <CircleDashed className="size-3.5" />
                ) : (
                  <Check className="size-3.5" />
                )}
              </span>
              <span className="min-w-0 flex-1 text-sm leading-5 break-words">{item.label}</span>
              {item.unresolved ? (
                <Badge variant="warning" className="shrink-0 gap-1 font-normal">
                  <CircleAlert aria-hidden="true" className="size-3" />
                  Unresolved
                </Badge>
              ) : (
                <span className="sr-only">Resolved</span>
              )}
            </li>
          ))}
        </ol>
      )}

      {unresolvedCount > 0 ? (
        <p className="border-t bg-muted/20 px-4 py-2 text-xs leading-5 text-muted-foreground">
          Unresolved items still need exact tools, arguments, or connections before this plan can
          run.
        </p>
      ) : null}
    </section>
  );
}

function updateMockState(
  draft: { plan: WorkflowPlan; mocks: WorkflowSimulationMocks },
  plan: WorkflowPlan,
  updater: (mocks: WorkflowSimulationMocks) => WorkflowSimulationMocks,
): { plan: WorkflowPlan; mocks: WorkflowSimulationMocks } {
  const current = draft.plan === plan ? draft.mocks : defaultSimulationMocks(plan);
  return { plan, mocks: updater(current) };
}

const SIMULATION_LIMITATIONS =
  'Local simulation only. It walks this plan with local mocks and never calls MCP tools, models, the Convex broker, or selected frames/session context. It does not enforce live schemas, permissions, or write budgets and creates no run history.';

const SIMULATION_STATUS_PRESENTATION: Record<
  WorkflowSimulationResult['status'],
  { label: string; variant: 'success' | 'outline' | 'destructive'; tone: string }
> = {
  completed: {
    label: 'Completed',
    variant: 'success',
    tone: 'border-success/30 bg-success/5',
  },
  skipped: {
    label: 'Skipped',
    variant: 'outline',
    tone: 'border-border bg-muted/30',
  },
  failed: {
    label: 'Failed',
    variant: 'destructive',
    tone: 'border-destructive/30 bg-destructive/5',
  },
};

function TraceEntry({ entry, index }: { entry: WorkflowSimulationTraceEntry; index: number }) {
  const argumentEntries = entry.arguments ? Object.entries(entry.arguments) : [];
  return (
    <li data-simulation-step-id={entry.stepId} className="rounded-lg border bg-background/60 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-secondary font-mono text-[10px] font-semibold text-secondary-foreground">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1 text-sm font-medium break-words">{entry.title}</span>
        <Badge variant="outline" className="font-mono text-[10px] font-normal">
          {entry.stepId}
        </Badge>
      </div>
      <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{entry.summary}</p>
      {argumentEntries.length > 0 ? (
        <div className="mt-2">
          <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            Resolved mock arguments
          </p>
          <pre className="mt-1 max-h-40 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap break-words">
            {argumentEntries.map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join('\n')}
          </pre>
        </div>
      ) : null}
      {entry.output ? (
        <div className="mt-2">
          <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            {entry.decision !== null ? 'Mock reason' : 'Mock output'}
          </p>
          <p className="mt-1 rounded-md border bg-muted/30 p-2 text-xs leading-5 break-words whitespace-pre-wrap">
            {entry.output}
          </p>
        </div>
      ) : null}
      {entry.nextStepId ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {entry.branch ? `${entry.branch} branch → ` : 'Next → '}
          <span className="font-mono">{entry.nextStepId}</span>
        </p>
      ) : null}
    </li>
  );
}

export function WorkflowCodeModePanel({ plan }: { plan: WorkflowPlan }) {
  const compiled = useMemo(() => {
    try {
      return { ok: true as const, source: compileWorkflowPlanSource(plan) };
    } catch {
      return { ok: false as const, source: '' };
    }
  }, [plan]);

  return (
    <div className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <Braces aria-hidden="true" className="size-3.5" />
            Read-only Code Mode script
          </h3>
          <p className="max-w-2xl text-xs leading-5 text-muted-foreground">
            Compiled from this exact plan by the canonical workflow compiler. This preview never
            evaluates or executes the script; approved runs use the isolated executor.
          </p>
        </div>
        <Badge variant="outline" className="font-normal">
          Not executed
        </Badge>
      </div>
      <pre
        tabIndex={0}
        aria-label="Compiled Code Mode script"
        className="max-h-[28rem] overflow-auto rounded-lg border bg-muted/30 p-4 font-mono text-xs leading-5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <code>
          {compiled.ok ? compiled.source : 'This plan could not be compiled for preview.'}
        </code>
      </pre>
      <p className="text-[11px] leading-5 text-muted-foreground">
        The script is display-only: no eval, no network, no broker calls, and no writes occur from
        this tab.
      </p>
    </div>
  );
}

export function WorkflowSimulationPanel({
  plan,
  disabled = false,
}: {
  plan: WorkflowPlan;
  disabled?: boolean;
}) {
  const baseId = useId();
  const [draft, setDraft] = useState(() => ({
    plan,
    mocks: defaultSimulationMocks(plan),
  }));
  const mocks = draft.plan === plan ? draft.mocks : defaultSimulationMocks(plan);
  const result = useMemo(() => simulateWorkflowPlan(plan, mocks), [plan, mocks]);

  function update(updater: (current: WorkflowSimulationMocks) => WorkflowSimulationMocks) {
    setDraft((current) => updateMockState(current, plan, updater));
  }

  const mcpSteps = plan.steps.filter((step) => step.type === 'mcp');
  const judgeSteps = plan.steps.filter((step) => step.type === 'judge');
  const agentSteps = plan.steps.filter((step) => step.type === 'agent');
  const hasMockControls = mcpSteps.length > 0 || judgeSteps.length > 0 || agentSteps.length > 0;
  const presentation = SIMULATION_STATUS_PRESENTATION[result.status];
  const inputId = `${baseId}-input`;
  const inputHelpId = `${baseId}-input-help`;
  const resultHeadingId = `${baseId}-result`;
  const statusText = result.emptyInput
    ? 'Stopped before any step by the empty-input guard.'
    : result.status === 'completed'
      ? result.stopStepId
        ? `Completed at ${result.stopStepId}.`
        : 'Completed.'
      : result.status === 'skipped'
        ? result.stopStepId
          ? `Skipped at ${result.stopStepId}.`
          : 'Skipped.'
        : 'Simulation stopped with a failure.';

  return (
    <div className="space-y-4 p-3 sm:p-4">
      <div
        role="note"
        aria-label="Simulation limitations"
        className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2.5"
      >
        <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
        <p className="text-xs leading-5 text-muted-foreground">{SIMULATION_LIMITATIONS}</p>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor={inputId}>Synthetic recording text</Label>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => setDraft({ plan, mocks: defaultSimulationMocks(plan) })}
          >
            <RotateCcw aria-hidden="true" />
            Reset mocks
          </Button>
        </div>
        <Textarea
          id={inputId}
          rows={3}
          value={mocks.input}
          disabled={disabled}
          aria-describedby={inputHelpId}
          onChange={(event) => update((current) => ({ ...current, input: event.target.value }))}
        />
        <p id={inputHelpId} className="text-xs leading-5 text-muted-foreground">
          Used only by this local simulation; nothing is saved or sent to a model or tool. Clear it
          to test the empty-input guard.
        </p>
      </div>

      {hasMockControls ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {mcpSteps.map((step) => {
            const fieldId = `${baseId}-tool-${step.id}`;
            return (
              <div key={step.id} className="space-y-1.5 rounded-lg border bg-background/60 p-3">
                <Label htmlFor={fieldId} className="text-xs font-medium">
                  Mock {step.mode} response · {step.toolName}{' '}
                  <span className="font-mono text-[10px] text-muted-foreground">({step.id})</span>
                </Label>
                <Textarea
                  id={fieldId}
                  rows={2}
                  disabled={disabled}
                  className="font-mono text-xs"
                  value={mocks.toolResults[step.id] ?? ''}
                  onChange={(event) =>
                    update((current) => ({
                      ...current,
                      toolResults: {
                        ...current.toolResults,
                        [step.id]: event.target.value,
                      },
                    }))
                  }
                />
                <p className="text-[11px] leading-4 text-muted-foreground">
                  Returned as mock step text. `result_field` reads JSON scalar fields from this
                  text.
                </p>
              </div>
            );
          })}

          {judgeSteps.map((step) => {
            const decisionLabelId = `${baseId}-judge-${step.id}-label`;
            const reasonId = `${baseId}-judge-${step.id}-reason`;
            const judgment = mocks.judgments[step.id] ?? {
              decision: true,
              reason: '',
            };
            return (
              <div key={step.id} className="space-y-2 rounded-lg border bg-background/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label id={decisionLabelId} className="text-xs font-medium">
                    Mock judgment · {step.id}
                  </Label>
                  <div
                    role="group"
                    aria-labelledby={decisionLabelId}
                    className="flex items-center gap-1"
                  >
                    <Button
                      type="button"
                      size="xs"
                      variant={judgment.decision ? 'highlight' : 'outline'}
                      aria-pressed={judgment.decision}
                      disabled={disabled}
                      onClick={() =>
                        update((current) => ({
                          ...current,
                          judgments: {
                            ...current.judgments,
                            [step.id]: { ...judgment, decision: true },
                          },
                        }))
                      }
                    >
                      True
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant={!judgment.decision ? 'highlight' : 'outline'}
                      aria-pressed={!judgment.decision}
                      disabled={disabled}
                      onClick={() =>
                        update((current) => ({
                          ...current,
                          judgments: {
                            ...current.judgments,
                            [step.id]: { ...judgment, decision: false },
                          },
                        }))
                      }
                    >
                      False
                    </Button>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor={reasonId}
                    className="text-[11px] font-normal text-muted-foreground"
                  >
                    Mock reason (feeds judge_reason bindings)
                  </Label>
                  <Input
                    id={reasonId}
                    value={judgment.reason}
                    disabled={disabled}
                    onChange={(event) =>
                      update((current) => ({
                        ...current,
                        judgments: {
                          ...current.judgments,
                          [step.id]: { ...judgment, reason: event.target.value },
                        },
                      }))
                    }
                  />
                </div>
              </div>
            );
          })}

          {agentSteps.map((step) => {
            const fieldId = `${baseId}-agent-${step.id}`;
            return (
              <div key={step.id} className="space-y-1.5 rounded-lg border bg-background/60 p-3">
                <Label htmlFor={fieldId} className="text-xs font-medium">
                  Mock agent final text · {step.id}
                </Label>
                <Textarea
                  id={fieldId}
                  rows={2}
                  disabled={disabled}
                  value={mocks.agentResults[step.id] ?? ''}
                  onChange={(event) =>
                    update((current) => ({
                      ...current,
                      agentResults: {
                        ...current.agentResults,
                        [step.id]: event.target.value,
                      },
                    }))
                  }
                />
                <p className="text-[11px] leading-4 text-muted-foreground">
                  Instruction: {step.instruction}
                </p>
              </div>
            );
          })}
        </div>
      ) : null}

      <section aria-labelledby={resultHeadingId} aria-live="polite" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 id={resultHeadingId} className="flex items-center gap-1.5 text-sm font-semibold">
              <Play aria-hidden="true" className="size-3.5" />
              Simulation result
            </h4>
            <Badge variant={presentation.variant} className="font-normal">
              {presentation.label}
            </Badge>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {result.trace.length} step{result.trace.length === 1 ? '' : 's'} visited
          </span>
        </div>

        <div className={cn('rounded-lg border px-3 py-2.5', presentation.tone)}>
          <p className="text-sm font-medium">{statusText}</p>
          {result.reason ? (
            <p className="mt-1 text-xs leading-5 break-words whitespace-pre-wrap text-muted-foreground">
              {result.reason}
            </p>
          ) : null}
        </div>

        {result.trace.length > 0 ? (
          <ol className="space-y-2" aria-label="Simulation trace">
            {result.trace.map((entry, index) => (
              <TraceEntry key={`${entry.stepId}-${index}`} entry={entry} index={index} />
            ))}
          </ol>
        ) : (
          <p className="text-xs leading-5 text-muted-foreground">
            No steps ran during this simulation.
          </p>
        )}
      </section>
    </div>
  );
}

export function WorkflowDesignerPreview({
  plan,
  steps,
  outline,
  onSelectStep,
  disabled = false,
}: WorkflowDesignerPreviewProps) {
  const baseId = useId();
  const [activeTab, setActiveTab] = useState<PreviewTabId>('flowchart');
  const flowSteps = useMemo(
    () => (plan ? (steps && steps.length > 0 ? steps : workflowPlanFlow(plan)) : []),
    [plan, steps],
  );

  const tabId = (tab: PreviewTabId) => `${baseId}-tab-${tab}`;
  const panelId = (tab: PreviewTabId) => `${baseId}-panel-${tab}`;

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % PREVIEW_TABS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + PREVIEW_TABS.length) % PREVIEW_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = PREVIEW_TABS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = PREVIEW_TABS[nextIndex]!;
    setActiveTab(nextTab.id);
    const tablist = event.currentTarget.closest('[role="tablist"]');
    tablist?.querySelector<HTMLButtonElement>(`[data-preview-tab="${nextTab.id}"]`)?.focus();
  }

  if (!plan && outline === undefined) {
    return (
      <section
        role="status"
        aria-label="Workflow preview"
        className="rounded-xl border border-dashed bg-muted/20 px-6 py-10 text-center"
      >
        <span className="mx-auto grid size-11 place-items-center rounded-full bg-highlight text-highlight-foreground">
          <Workflow aria-hidden="true" className="size-5" />
        </span>
        <h3 className="mt-3 font-serif text-xl font-semibold tracking-tight">Workflow preview</h3>
        <p className="mx-auto mt-1.5 max-w-md text-sm leading-6 text-muted-foreground">
          Describe the workflow to see a live outline, the exact interactive flowchart, the compiled
          Code Mode script, and a local simulation.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      {outline !== undefined ? <OutlinePreview items={outline} /> : null}

      {plan ? (
        <section
          aria-label="Workflow designer preview"
          className="overflow-hidden rounded-xl border bg-card shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-2 sm:px-4">
            <div
              role="tablist"
              aria-label="Workflow preview views"
              className="flex flex-wrap items-center gap-1"
            >
              {PREVIEW_TABS.map((tab, index) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <Button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={tabId(tab.id)}
                    data-preview-tab={tab.id}
                    aria-selected={selected}
                    aria-controls={panelId(tab.id)}
                    tabIndex={selected ? 0 : -1}
                    variant={selected ? 'secondary' : 'ghost'}
                    size="sm"
                    disabled={disabled}
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                    className={cn(selected && 'shadow-xs ring-1 ring-border')}
                  >
                    <Icon aria-hidden="true" />
                    {tab.label}
                  </Button>
                );
              })}
            </div>
            <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <ShieldAlert aria-hidden="true" className="size-3.5" />
              Read-only preview · nothing runs
            </span>
          </div>

          {activeTab === 'flowchart' ? (
            <div
              role="tabpanel"
              id={panelId('flowchart')}
              aria-labelledby={tabId('flowchart')}
              tabIndex={0}
              className="space-y-3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 sm:px-4">
                <p className="flex items-center gap-1.5 text-xs leading-5 text-muted-foreground">
                  <MousePointerClick aria-hidden="true" className="size-3.5 shrink-0" />
                  Select any step with a click or keyboard (Enter or Space) to target it for edits.
                </p>
                <Badge variant="outline" className="font-normal">
                  {flowSteps.length} step{flowSteps.length === 1 ? '' : 's'}
                </Badge>
              </div>
              <WorkflowCanvas
                plan={plan}
                steps={flowSteps}
                disabled={disabled}
                onSelectStep={onSelectStep}
              />
            </div>
          ) : null}

          {activeTab === 'code' ? (
            <div
              role="tabpanel"
              id={panelId('code')}
              aria-labelledby={tabId('code')}
              tabIndex={0}
              className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
            >
              <WorkflowCodeModePanel plan={plan} />
            </div>
          ) : null}

          {activeTab === 'simulation' ? (
            <div
              role="tabpanel"
              id={panelId('simulation')}
              aria-labelledby={tabId('simulation')}
              tabIndex={0}
              className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
            >
              <WorkflowSimulationPanel plan={plan} disabled={disabled} />
            </div>
          ) : null}
        </section>
      ) : outline !== undefined ? (
        <p className="rounded-lg border border-dashed bg-muted/20 px-4 py-3 text-center text-xs leading-5 text-muted-foreground">
          The interactive flowchart, read-only Code Mode script, and local simulation appear once
          the workflow plan is complete.
        </p>
      ) : null}
    </div>
  );
}
