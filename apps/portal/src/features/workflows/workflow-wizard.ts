import type { BuilderState } from './plan-workflow-model';

export type WizardStepId = 'basics' | 'tools' | 'review';

export type WizardStep = {
  id: WizardStepId;
  title: string;
  description: string;
};

export const WIZARD_STEPS: readonly WizardStep[] = [
  {
    id: 'basics',
    title: 'Name & prompt',
    description:
      'Describe what should happen after a recording is processed and choose which sites can start this automation.',
  },
  {
    id: 'tools',
    title: 'Models & tools',
    description:
      'Choose a model to draft the plan and the tools it can use. A separate runtime model is optional.',
  },
  {
    id: 'review',
    title: 'Generate, review & save',
    description: 'Review each step, then save to enable this revision.',
  },
] as const;

export function wizardStepIndex(step: WizardStepId): number {
  return WIZARD_STEPS.findIndex((entry) => entry.id === step);
}

export function wizardStepBefore(step: WizardStepId): WizardStepId | null {
  const index = wizardStepIndex(step);
  return index > 0 ? WIZARD_STEPS[index - 1]!.id : null;
}

export function wizardStepAfter(step: WizardStepId): WizardStepId | null {
  const index = wizardStepIndex(step);
  return index >= 0 && index < WIZARD_STEPS.length - 1 ? WIZARD_STEPS[index + 1]!.id : null;
}

/** Mirror the backend name bound so the wizard can validate the current step. */
export const MAX_AUTOMATION_NAME = 80;

export type BasicsValues = {
  name: string;
  prompt: string;
  /** Saved site target. Absent or null means all sites. */
  embedId?: string | null;
};

export type FieldError = string | null;

export type BasicsValidation = {
  ok: boolean;
  nameError: FieldError;
  promptError: FieldError;
  siteError: FieldError;
};

export function validateBasics(
  values: BasicsValues,
  availableSiteIds?: readonly string[],
): BasicsValidation {
  const name = values.name.trim();
  let nameError: FieldError = null;
  if (name.length === 0) nameError = 'Enter a name for this automation.';
  else if (name.length > MAX_AUTOMATION_NAME)
    nameError = `Use ${MAX_AUTOMATION_NAME} characters or fewer.`;
  else {
    for (const character of name) {
      const code = character.codePointAt(0)!;
      if (code <= 0x1f || code === 0x7f) {
        nameError = 'Remove control characters from the name.';
        break;
      }
    }
  }

  const promptError =
    values.prompt.trim().length === 0 ? 'Describe what this automation should do.' : null;

  const targetId = typeof values.embedId === 'string' ? values.embedId : null;
  const siteError =
    targetId !== null && availableSiteIds !== undefined && !availableSiteIds.includes(targetId)
      ? 'Choose an available site.'
      : null;

  return {
    ok: nameError === null && promptError === null && siteError === null,
    nameError,
    promptError,
    siteError,
  };
}

export type ToolsValues = {
  builder: BuilderState;
  /** Connected MCP connection ids the form currently offers. */
  availableConnectionIds: readonly string[];
};

export function toolsValidationMessage(values: ToolsValues): string | null {
  const { builder, availableConnectionIds } = values;
  if (builder.prompt.trim().length === 0) return 'Describe the workflow first.';
  if (builder.modelId === null || !builder.model?.trim()) {
    return 'Choose a generation provider and model.';
  }
  if (builder.judgeModelId !== null ? !builder.judgeModel?.trim() : builder.judgeModel !== null) {
    return 'Choose a runtime model or turn runtime judgment off.';
  }
  if (builder.connectionIds.length === 0) return 'Select at least one connected MCP connection.';
  if (builder.connectionIds.length > 5) return 'Select up to five MCP connections.';
  if (new Set(builder.connectionIds).size !== builder.connectionIds.length) {
    return 'Select each MCP connection once.';
  }
  const available = new Set(availableConnectionIds);
  if (!builder.connectionIds.every((id) => available.has(id))) {
    return 'Reconnect the selected MCP connections or choose connected ones.';
  }
  return null;
}

export function validateTools(values: ToolsValues): boolean {
  return toolsValidationMessage(values) === null;
}

export type WizardContext = {
  basics: BasicsValues;
  builder: BuilderState;
  availableConnectionIds: readonly string[];
  availableSiteIds: readonly string[];
  generated: boolean;
  generatedCurrent: boolean;
};

/** Current-step validation. Continue is disabled until this returns true. */
export function canContinue(step: WizardStepId, context: WizardContext): boolean {
  switch (step) {
    case 'basics':
      return validateBasics(context.basics, context.availableSiteIds).ok;
    case 'tools':
      return validateTools({
        builder: context.builder,
        availableConnectionIds: context.availableConnectionIds,
      });
    case 'review':
      return (
        validateBasics(context.basics, context.availableSiteIds).ok &&
        context.generated &&
        context.generatedCurrent
      );
  }
}

/** Advance only when the current step is valid; otherwise stay put. */
export function advanceWizard(
  step: WizardStepId,
  context: WizardContext,
): { step: WizardStepId; advanced: boolean } {
  if (!canContinue(step, context)) return { step, advanced: false };
  const next = wizardStepAfter(step);
  return next === null ? { step, advanced: false } : { step: next, advanced: true };
}
