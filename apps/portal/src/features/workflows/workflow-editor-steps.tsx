import { Link } from '@tanstack/react-router';
import { Check, ChevronDown, WandSparkles } from 'lucide-react';
import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Id } from '@/features/backend/api';
import { cn } from '@/lib/utils';
import { MAX_AUTOMATION_PROMPT } from './automation-model';
import { SELECT_CLASS } from './workflow-setup';
import type { SiteOption } from './types';
import type { DesignerPatchSummary } from './workflow-designer-model';
import {
  canNavigateToWizardStep,
  isWizardStepComplete,
  MAX_AUTOMATION_NAME,
  WIZARD_STEPS,
  wizardStepIndex,
} from './workflow-wizard';
import type { WizardContext, WizardStepId } from './workflow-wizard';

export function AutomationWizardNav({
  currentStep,
  context,
  disabled,
  onJump,
}: {
  currentStep: WizardStepId;
  context: WizardContext;
  disabled: boolean;
  onJump: (step: WizardStepId) => void;
}) {
  return (
    <nav aria-label="Automation steps">
      <ol className="space-y-0.5">
        {WIZARD_STEPS.map((entry, index) => {
          const current = entry.id === currentStep;
          const complete = !current && isWizardStepComplete(entry.id, context);
          const reachable = canNavigateToWizardStep(entry.id, context);
          return (
            <li key={entry.id}>
              <button
                type="button"
                aria-current={current ? 'step' : undefined}
                aria-disabled={!reachable || disabled}
                disabled={disabled}
                onClick={() => onJump(entry.id)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60',
                  current
                    ? 'border-highlight-foreground/15 bg-highlight/15 text-foreground shadow-xs'
                    : reachable
                      ? 'border-transparent text-foreground hover:bg-muted/60'
                      : 'border-transparent text-muted-foreground hover:bg-muted/30',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-[11px] font-semibold',
                    current
                      ? 'border-highlight-foreground/20 bg-highlight text-highlight-foreground'
                      : complete
                        ? 'border-success/25 bg-success/15 text-success'
                        : 'border-border bg-background text-muted-foreground',
                  )}
                >
                  {complete ? <Check className="size-3" /> : index + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{entry.title}</span>
                  {current ? (
                    <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">
                      {entry.description}
                    </span>
                  ) : null}
                </span>
                {current ? (
                  <span className="sr-only">Current step</span>
                ) : complete ? (
                  <span className="sr-only">Completed</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function AutomationBasicsFields({
  disabled,
  showErrors,
  name,
  onNameChange,
  nameError,
  prompt,
  onPromptChange,
  promptError,
  embedId,
  onEmbedIdChange,
  sites,
  siteError,
  siteMissing,
}: {
  disabled: boolean;
  showErrors: boolean;
  name: string;
  onNameChange: (value: string) => void;
  nameError: string | null;
  prompt: string;
  onPromptChange: (value: string) => void;
  promptError: string | null;
  embedId: Id<'embeds'> | null;
  onEmbedIdChange: (id: Id<'embeds'> | null) => void;
  sites: readonly SiteOption[];
  siteError: string | null;
  siteMissing: boolean;
}) {
  const nameInvalid = showErrors && nameError !== null;
  const promptInvalid = showErrors && promptError !== null;
  const siteInvalid = siteMissing || (showErrors && siteError !== null);

  return (
    <div className="space-y-5">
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
          disabled={disabled}
          aria-invalid={nameInvalid}
          aria-describedby="automation-name-error"
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="Create a follow-up when a checkout bug repeats"
        />
        <p id="automation-name-error" role="alert" className="min-h-4 text-xs text-destructive">
          {nameInvalid ? nameError : ''}
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Label htmlFor="automation-prompt">Workflow prompt</Label>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {prompt.length} / {MAX_AUTOMATION_PROMPT}
          </span>
        </div>
        <Textarea
          id="automation-prompt"
          value={prompt}
          rows={6}
          maxLength={MAX_AUTOMATION_PROMPT}
          disabled={disabled}
          aria-invalid={promptInvalid}
          aria-describedby="automation-prompt-help automation-prompt-error"
          onChange={(event) => onPromptChange(event.target.value)}
          placeholder="When a recording shows a repeated checkout failure, look up an existing report and create a new one only if none is found."
        />
        <p id="automation-prompt-help" className="text-xs leading-5 text-muted-foreground">
          Describe what the plan should do. The authoring model sees this prompt and eligible tool
          metadata, never the recording.
        </p>
        <p id="automation-prompt-error" role="alert" className="min-h-4 text-xs text-destructive">
          {promptInvalid ? promptError : ''}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="automation-site">Assigned site</Label>
        <select
          id="automation-site"
          value={embedId ?? ''}
          disabled={disabled}
          aria-invalid={siteInvalid}
          aria-describedby="automation-site-help automation-site-error"
          className={SELECT_CLASS}
          onChange={(event) => {
            const next = event.target.value;
            onEmbedIdChange(next === '' ? null : (next as Id<'embeds'>));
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
          Only processed captures from the assigned site start this automation. All sites allows any
          registered site.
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
        <p id="automation-site-error" role="alert" className="min-h-4 text-xs text-destructive">
          {siteInvalid ? siteError : ''}
        </p>
      </div>
    </div>
  );
}

export function SavedPlanPatchPanel({
  savedRevision,
  open,
  onOpenChange,
  instruction,
  onInstructionChange,
  canPatch,
  blockedReason,
  pending,
  patchedSteps,
  onPreviewPatch,
}: {
  savedRevision: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instruction: string;
  onInstructionChange: (value: string) => void;
  canPatch: boolean;
  blockedReason: string | null;
  pending: boolean;
  patchedSteps: DesignerPatchSummary | null;
  onPreviewPatch: () => void;
}) {
  const panelId = useId();
  const patchId = useId();
  const helpId = `${patchId}-help`;

  return (
    <section
      aria-label="Patch saved plan"
      className="overflow-hidden rounded-lg border bg-background"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        disabled={pending}
        onClick={() => onOpenChange(!open)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium">Patch saved plan</span>
          <span className="text-xs text-muted-foreground">Revision {savedRevision}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>

      <div id={panelId} hidden={!open} className="space-y-2 border-t px-3 py-2.5">
        {open ? (
          <>
            <Label htmlFor={patchId}>Patch plan</Label>
            <p id={helpId} className="text-xs leading-5 text-muted-foreground">
              Change only the saved plan. Your prompt and enabled revision stay unchanged.
              {patchedSteps ? ' Previewing again replaces this unsaved patch.' : ''}
            </p>
            <Textarea
              id={patchId}
              aria-describedby={helpId}
              rows={2}
              value={instruction}
              maxLength={MAX_AUTOMATION_PROMPT}
              placeholder="Use a specific issue title based on what failed in the recording."
              disabled={pending || !canPatch}
              onChange={(event) => onInstructionChange(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending || !canPatch || instruction.trim().length === 0}
                onClick={onPreviewPatch}
              >
                <WandSparkles aria-hidden="true" />
                Preview patch
              </Button>
              {!canPatch && blockedReason ? (
                <p className="text-xs leading-5 text-muted-foreground">{blockedReason}</p>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {patchedSteps ? (
        <div role="status" className="space-y-0.5 border-t px-3 py-2 text-xs">
          <p className="font-medium">Unsaved patch</p>
          {Object.entries(patchedSteps).map(([change, ids]) =>
            ids.length ? (
              <p key={change} className="break-words text-muted-foreground">
                <span className="capitalize">{change}</span>: {ids.join(', ')}
              </p>
            ) : null,
          )}
        </div>
      ) : null}
    </section>
  );
}

export function stepPositionLabel(step: WizardStepId): string {
  return `Step ${wizardStepIndex(step) + 1} of ${WIZARD_STEPS.length}`;
}
