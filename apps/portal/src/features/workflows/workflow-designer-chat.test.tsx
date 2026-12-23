import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { WorkflowDesignerChat } from './workflow-designer-chat';
import type { DesignerChatMessage, DesignQuestion } from './workflow-designer-model';

function render(overrides: {
  messages?: DesignerChatMessage[];
  question?: DesignQuestion | null;
  selectedStep?: { id: string; title: string } | null;
  composerValue?: string;
  turnsCount?: number;
  turnsAtLimit?: boolean;
  pending?: boolean;
  pendingLabel?: string | null;
  disabled?: boolean;
  composerLabel?: string;
  sendLabel?: string;
  canSendWithoutText?: boolean;
}): string {
  return renderToStaticMarkup(
    createElement(WorkflowDesignerChat, {
      messages: overrides.messages ?? [],
      question: overrides.question ?? null,
      selectedStep: overrides.selectedStep ?? null,
      composerValue: overrides.composerValue ?? '',
      onComposerChange: () => undefined,
      onSend: () => undefined,
      onChoice: () => undefined,
      onClearSelectedStep: () => undefined,
      turnsCount: overrides.turnsCount ?? 0,
      turnsAtLimit: overrides.turnsAtLimit ?? false,
      pending: overrides.pending ?? false,
      pendingLabel: overrides.pendingLabel ?? null,
      disabled: overrides.disabled ?? false,
      composerLabel: overrides.composerLabel ?? 'Describe the workflow',
      composerPlaceholder: 'When a recording shows a repeated bug, create an issue.',
      composerHelp: 'The designer sees your prompt and selected tool metadata, not recordings.',
      sendLabel: overrides.sendLabel ?? 'Design plan',
      canSendWithoutText: overrides.canSendWithoutText ?? false,
    }),
  );
}

const question: DesignQuestion = {
  question: 'Which issue tracker should receive the new issue?',
  choices: ['Issue tracker', 'Do not create an issue'],
  outline: [
    { label: 'Find the repeated failure', unresolved: false },
    { label: 'Create the issue', unresolved: true },
  ],
};

describe('workflow designer chat', () => {
  it('renders the empty conversation state and accessible composer', () => {
    const markup = render({});
    expect(markup).toContain('Designer chat');
    expect(markup).toContain('Describe the workflow you want.');
    expect(markup).toContain('0 / 12 replies');
    expect(markup).toContain('Describe the workflow');
    expect(markup).toContain('Design plan');
    expect(markup).toContain('0 / 1000');
    expect(markup).not.toContain('Not saved.');
    expect(markup).not.toContain('Enter adds a line break');
  });

  it('allows prompt-only generation from the primary send action only when requested', () => {
    const empty = render({ sendLabel: 'Generate plan' });
    expect(empty).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);

    const promptOnly = render({ sendLabel: 'Generate plan', canSendWithoutText: true });
    expect(promptOnly).toContain('Generate plan');
    expect(promptOnly).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it('shows suggested replies for the active designer question', () => {
    const markup = render({
      messages: [
        { id: 'u1', role: 'user', kind: 'prompt', text: 'Create an issue for repeated bugs.' },
        {
          id: 'q1',
          role: 'designer',
          kind: 'question',
          text: question.question,
          choices: question.choices,
          outline: question.outline,
        },
      ],
      question,
      composerLabel: 'Your answer',
      sendLabel: 'Send answer',
    });

    expect(markup).toContain('Create an issue for repeated bugs.');
    expect(markup).toContain(question.question);
    expect(markup).toContain('aria-label="Suggested replies"');
    expect(markup).toContain('>Issue tracker</button>');
    expect(markup).toContain('>Do not create an issue</button>');
    expect(markup).toContain('Your answer');
    expect(markup).toContain('Send answer');
  });

  it('keeps archived question choices out of the active reply controls', () => {
    const markup = render({
      messages: [
        { id: 'u1', role: 'user', kind: 'prompt', text: 'Goal' },
        {
          id: 'q1',
          role: 'designer',
          kind: 'question',
          text: question.question,
          choices: question.choices,
        },
        { id: 'a1', role: 'user', kind: 'answer', text: 'Issue tracker' },
        { id: 'd1', role: 'designer', kind: 'ready', text: 'Plan ready for review.' },
      ],
      question: null,
      composerLabel: 'Request a change',
      sendLabel: 'Request change',
    });

    expect(markup).not.toContain('aria-label="Suggested replies"');
    expect(markup).not.toContain('>Issue tracker</button>');
    expect(markup).toContain('>Issue tracker</p>');
    expect(markup).toContain('Plan ready for review.');
  });

  it('shows selected step context, progress, and the reply limit notice', () => {
    const selectedMarkup = render({
      messages: [{ id: 'm1', role: 'user', kind: 'change', text: 'Use a shorter title.' }],
      selectedStep: { id: 's1', title: 'Write create_record' },
      composerValue: 'Also mention the browser.',
      turnsCount: 11,
      composerLabel: 'Request a change',
      sendLabel: 'Request change',
    });

    expect(selectedMarkup).toContain('Editing selected step');
    expect(selectedMarkup).toContain('Write create_record');
    expect(selectedMarkup).toContain('Clear selection');
    expect(selectedMarkup).toContain('Also mention the browser.');
    expect(selectedMarkup).toContain('11 / 12 replies');

    const pendingMarkup = render({
      messages: [],
      pending: true,
      pendingLabel: 'Designing workflow…',
    });
    expect(pendingMarkup).toContain('role="status"');
    expect(pendingMarkup).toContain('Designing workflow…');
    expect(pendingMarkup).toContain('disabled=""');

    const limitMarkup = render({
      messages: [],
      turnsCount: 12,
      turnsAtLimit: true,
    });
    expect(limitMarkup).toContain('12-reply limit');
    expect(limitMarkup).toContain('12 / 12 replies');
  });

  it('shows a selected node badge on a change request message', () => {
    const markup = render({
      messages: [
        {
          id: 'm1',
          role: 'user',
          kind: 'change',
          text: 'Use a shorter title.',
          selectedStep: { id: 's1', title: 'Write create_record' },
        },
      ],
    });
    expect(markup).toContain('Change request');
    expect(markup).toContain('Selected step:');
    expect(markup).toContain('s1');
    expect(markup).toContain('Write create_record');
  });
});
