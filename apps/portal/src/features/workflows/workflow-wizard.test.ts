import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import { emptyBuilder } from './plan-workflow-model';
import {
  advanceWizard,
  canContinue,
  MAX_AUTOMATION_NAME,
  validateBasics,
  validateTools,
  WIZARD_STEPS,
  wizardStepAfter,
  wizardStepBefore,
} from './workflow-wizard';
import type { WizardContext } from './workflow-wizard';

const modelId = 'model-1' as Id<'integrations'>;
const toolId = 'tool-1' as Id<'integrations'>;

function context(overrides: Partial<WizardContext> = {}): WizardContext {
  return {
    basics: { name: 'Triage follow-up', prompt: 'Create one issue when the bug repeats.' },
    builder: {
      prompt: 'Create one issue when the bug repeats.',
      modelId,
      judgeModelId: null,
      connectionIds: [toolId],
    },
    availableConnectionIds: [toolId],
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

  it('requires a connected model and at least one connected MCP tool', () => {
    expect(
      validateTools({
        builder: emptyBuilder(),
        availableConnectionIds: [toolId],
      }),
    ).toBe(false);
    expect(
      validateTools({
        builder: { prompt: 'Do it.', modelId, judgeModelId: null, connectionIds: [toolId] },
        availableConnectionIds: [],
      }),
    ).toBe(false);
    expect(
      validateTools({
        builder: { prompt: 'Do it.', modelId, judgeModelId: null, connectionIds: [toolId] },
        availableConnectionIds: [toolId],
      }),
    ).toBe(true);
    expect(canContinue('tools', context())).toBe(true);
    expect(
      canContinue(
        'tools',
        context({
          builder: { prompt: 'Do it.', modelId, judgeModelId: null, connectionIds: [toolId] },
          availableConnectionIds: [],
        }),
      ),
    ).toBe(false);
  });

  it('does not advance to review without a current generated plan', () => {
    expect(canContinue('review', context({ generated: false }))).toBe(false);
    expect(canContinue('review', context({ generatedCurrent: false }))).toBe(false);
    expect(canContinue('review', context())).toBe(true);
  });
});
