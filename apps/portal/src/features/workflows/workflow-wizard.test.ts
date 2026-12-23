import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import { emptyBuilder } from './plan-workflow-model';
import {
  advanceWizard,
  canContinue,
  canNavigateToWizardStep,
  isWizardStepComplete,
  wizardStartStep,
  MAX_AUTOMATION_NAME,
  toolsValidationMessage,
  validateBasics,
  validateTools,
  WIZARD_STEPS,
  wizardStepAfter,
  wizardStepBefore,
} from './workflow-wizard';
import type { WizardContext } from './workflow-wizard';

const modelId = 'model-1' as Id<'integrations'>;
const toolId = 'tool-1' as Id<'integrations'>;
const siteId = 'site-1' as Id<'embeds'>;

function context(overrides: Partial<WizardContext> = {}): WizardContext {
  return {
    basics: { name: 'Triage follow-up', prompt: 'Create one issue when the bug repeats.' },
    builder: {
      prompt: 'Create one issue when the bug repeats.',
      modelId,
      model: 'gpt-test',
      judgeModelId: null,
      judgeModel: null,
      connectionIds: [toolId],
    },
    availableConnectionIds: [toolId],
    availableSiteIds: [siteId],
    generated: true,
    generatedCurrent: true,
    ...overrides,
  };
}

describe('guided automation wizard', () => {
  it('orders the three walkthrough steps and navigates both directions', () => {
    expect(WIZARD_STEPS.map((step) => step.title)).toEqual([
      'Name & prompt',
      'Models & tools',
      'Generate, review & save',
    ]);
    expect(wizardStepAfter('basics')).toBe('tools');
    expect(wizardStepAfter('tools')).toBe('review');
    expect(wizardStepAfter('review')).toBeNull();
    expect(wizardStepBefore('review')).toBe('tools');
    expect(wizardStepBefore('basics')).toBeNull();
  });

  it('validates the current name and prompt step before continuing', () => {
    expect(validateBasics({ name: '', prompt: 'Do something.' }).ok).toBe(false);
    expect(validateBasics({ name: 'x'.repeat(MAX_AUTOMATION_NAME + 1), prompt: 'Do it.' }).ok).toBe(
      false,
    );
    expect(validateBasics({ name: 'ok', prompt: '   ' }).ok).toBe(false);
    const invalid = advanceWizard('basics', context({ basics: { name: '', prompt: '' } }));
    expect(invalid).toEqual({ step: 'basics', advanced: false });
    const valid = advanceWizard('basics', context());
    expect(valid).toEqual({ step: 'tools', advanced: true });
  });

  it('validates an optional site assignment against the available sites', () => {
    const base = { name: 'Triage follow-up', prompt: 'Do the thing.' };
    expect(validateBasics(base).ok).toBe(true);
    expect(validateBasics({ ...base, embedId: null }, []).ok).toBe(true);
    expect(validateBasics({ ...base, embedId: undefined }, []).ok).toBe(true);

    // Without a supplied option list, any non-empty saved id is left to the backend.
    expect(validateBasics({ ...base, embedId: siteId }).ok).toBe(true);

    const valid = validateBasics({ ...base, embedId: siteId }, [siteId]);
    expect(valid).toMatchObject({ ok: true, siteError: null });
    expect(validateBasics({ ...base, embedId: null }, [siteId])).toMatchObject({
      ok: true,
      siteError: null,
    });

    const missing = validateBasics({ ...base, embedId: 'removed-site' }, [siteId]);
    expect(missing.ok).toBe(false);
    expect(missing.siteError).toBe('Choose an available site.');
    expect(
      advanceWizard('basics', context({ basics: { ...base, embedId: 'removed-site' } })),
    ).toEqual({ step: 'basics', advanced: false });
    expect(canContinue('review', context({ basics: { ...base, embedId: 'removed-site' } }))).toBe(
      false,
    );
    expect(canContinue('basics', context({ basics: { ...base, embedId: siteId } }))).toBe(true);
    expect(canContinue('review', context({ basics: { ...base, embedId: siteId } }))).toBe(true);
  });

  it('requires a connected model and at least one connected MCP tool', () => {
    expect(
      validateTools({
        builder: emptyBuilder(),
        availableConnectionIds: [toolId],
      }),
    ).toBe(false);
    const base = {
      prompt: 'Do it.',
      modelId,
      model: 'gpt-test',
      judgeModelId: null,
      judgeModel: null,
      connectionIds: [toolId],
    };
    expect(
      validateTools({
        builder: base,
        availableConnectionIds: [],
      }),
    ).toBe(false);
    expect(
      validateTools({
        builder: base,
        availableConnectionIds: [toolId],
      }),
    ).toBe(true);
    expect(
      validateTools({
        builder: { ...base, model: null },
        availableConnectionIds: [toolId],
      }),
    ).toBe(false);
    expect(
      validateTools({
        builder: { ...base, judgeModelId: modelId, judgeModel: null },
        availableConnectionIds: [toolId],
      }),
    ).toBe(false);
    expect(
      validateTools({
        builder: { ...base, judgeModelId: modelId, judgeModel: 'runtime-test' },
        availableConnectionIds: [toolId],
      }),
    ).toBe(true);
    expect(canContinue('tools', context())).toBe(true);
    expect(
      canContinue(
        'tools',
        context({
          builder: base,
          availableConnectionIds: [],
        }),
      ),
    ).toBe(false);
  });

  it('allows direct jumps only when each step prerequisite is valid', () => {
    expect(canNavigateToWizardStep('basics', context())).toBe(true);
    expect(canNavigateToWizardStep('tools', context())).toBe(true);
    expect(canNavigateToWizardStep('review', context())).toBe(true);
    expect(canNavigateToWizardStep('tools', context({ basics: { name: '', prompt: '' } }))).toBe(
      false,
    );
    expect(
      canNavigateToWizardStep(
        'review',
        context({
          builder: {
            prompt: 'Do it.',
            modelId,
            model: null,
            judgeModelId: null,
            judgeModel: null,
            connectionIds: [toolId],
          },
        }),
      ),
    ).toBe(false);
    expect(
      advanceWizard(
        'tools',
        context({
          builder: {
            prompt: 'Do it.',
            modelId,
            model: null,
            judgeModelId: null,
            judgeModel: null,
            connectionIds: [toolId],
          },
        }),
      ),
    ).toEqual({ step: 'tools', advanced: false });
  });

  it('reports step completion and opens valid saved plans directly on review', () => {
    expect(isWizardStepComplete('basics', context())).toBe(true);
    expect(isWizardStepComplete('tools', context())).toBe(true);
    expect(isWizardStepComplete('review', context())).toBe(true);
    expect(isWizardStepComplete('review', context({ generated: false }))).toBe(false);
    expect(isWizardStepComplete('review', context({ generatedCurrent: false }))).toBe(false);

    expect(wizardStartStep(context(), false)).toBe('basics');
    expect(wizardStartStep(context(), true)).toBe('review');
    expect(wizardStartStep(context({ basics: { name: '', prompt: '' } }), true)).toBe('basics');
    expect(
      wizardStartStep(
        context({
          builder: {
            prompt: 'Do it.',
            modelId,
            model: null,
            judgeModelId: null,
            judgeModel: null,
            connectionIds: [toolId],
          },
        }),
        true,
      ),
    ).toBe('tools');
  });

  it('does not advance to review without a current generated plan', () => {
    expect(canContinue('review', context({ generated: false }))).toBe(false);
    expect(canContinue('review', context({ generatedCurrent: false }))).toBe(false);
    expect(canContinue('review', context())).toBe(true);
  });

  it('describes the first models-and-tools validation problem', () => {
    const base = {
      prompt: 'Do it.',
      modelId,
      model: 'gpt-test',
      judgeModelId: null,
      judgeModel: null,
      connectionIds: [toolId],
    };
    expect(toolsValidationMessage({ builder: base, availableConnectionIds: [toolId] })).toBeNull();
    expect(
      toolsValidationMessage({
        builder: { ...base, model: null },
        availableConnectionIds: [toolId],
      }),
    ).toContain('generation provider and model');
    expect(toolsValidationMessage({ builder: base, availableConnectionIds: [] })).toContain(
      'Reconnect',
    );
  });
});
