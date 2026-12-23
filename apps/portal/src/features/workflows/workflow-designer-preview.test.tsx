import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { buildWorkflowPlan, workflowPlanFlow } from '../../../convex/automations/workflowPlan';
import {
  WorkflowCodeModePanel,
  WorkflowDesignerPreview,
  WorkflowSimulationPanel,
} from './workflow-designer-preview';
import type { WorkflowDesignerPreviewProps } from './workflow-designer-preview';

const planResult = buildWorkflowPlan({
  instruction: 'Continue only for a reproducible problem.',
  modelConnectionId: 'model-1',
  read: {
    connectionId: 'read-1',
    toolName: 'search_records',
    arguments: [{ name: 'query', source: { kind: 'input' } }],
  },
  write: {
    connectionId: 'write-1',
    toolName: 'create_record',
    arguments: [
      { name: 'title', source: { kind: 'input' } },
      { name: 'summary', source: { kind: 'result_text', stepId: 's0' } },
    ],
  },
});
if (!planResult.ok) throw new Error(planResult.message);
const plan = planResult.value;

const noop = () => {};

function renderPreview(props: Partial<WorkflowDesignerPreviewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(WorkflowDesignerPreview, {
      plan,
      onSelectStep: noop,
      ...props,
    }),
  );
}

describe('workflow designer preview', () => {
  it('shows a compact empty state when neither a plan nor outline exists', () => {
    const markup = renderPreview({ plan: null });

    expect(markup).toContain('Workflow preview');
    expect(markup).toContain('Describe the workflow to see its plan.');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('role="tablist"');
    expect(markup).not.toContain('Live outline');
    expect(markup).not.toContain('Code Mode script');
  });

  it('renders the live partial outline with accessible unresolved indicators', () => {
    const markup = renderPreview({
      plan: null,
      outline: [
        { label: 'Read the issue tracker', unresolved: false },
        { label: 'Decide whether to create a report', unresolved: true },
      ],
    });

    expect(markup).toContain('Live outline');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain('Read the issue tracker');
    expect(markup).toContain('Decide whether to create a report');
    expect(markup).toContain('1 unresolved');
    expect(markup).toContain('data-outline-unresolved="true"');
    expect(markup).toContain('data-outline-unresolved="false"');
    expect(markup).toContain('Unresolved');
    expect(markup).toContain('Resolved');
    expect(markup).toContain('Resolve remaining items before this plan can run.');
    expect(markup).toContain('The interactive preview appears once the plan is complete.');
    expect(markup).not.toContain('Updates as the plan takes shape');
    expect(markup).not.toContain('Unresolved items still need');
    expect(markup).not.toContain('role="tablist"');
  });

  it('shows an empty outline placeholder for an empty outline array', () => {
    const markup = renderPreview({ plan: null, outline: [] });

    expect(markup).toContain('No outline steps yet.');
    expect(markup).toContain('All resolved');
    expect(markup).not.toContain('Unresolved items still need');
  });

  it('renders the complete interactive flowchart with compact accessible tabs', () => {
    const markup = renderPreview({ outline: [{ label: 'Read records', unresolved: false }] });

    expect(markup).toContain('Live outline');
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('aria-label="Workflow preview views"');
    expect(markup).toContain('role="tab"');
    expect(markup).toContain('aria-selected="true"');
    expect(markup).toContain('aria-controls=');
    expect(markup).toContain('Flowchart');
    expect(markup).toContain('Code Mode');
    expect(markup).toContain('Simulation');
    expect(markup).toContain('Read-only');
    expect(markup).not.toContain('Read-only preview · nothing runs');
    expect(markup).not.toContain('Select any step with a click or keyboard');
    expect(markup).toContain('data-workflow-node-id="s0"');
    expect(markup).toContain('data-workflow-node-id="s5"');
    expect(markup).toContain('Session processed');
    expect(markup).toContain('Read search_records');
    expect(markup).toContain('Tool-free model judgment');
    expect(markup).toContain('Write create_record');
    expect(markup).toContain('6 steps');
    expect(markup).toContain('role="tabpanel"');
  });

  it('disables step targeting when disabled is set', () => {
    const markup = renderPreview({ disabled: true });

    expect(markup).toContain('role="tablist"');
    expect(markup).toMatch(/data-preview-tab="flowchart"[^>]*disabled=""/);
    expect(markup).toMatch(/data-workflow-node-id="s0"[^>]*disabled=""/);
    expect(markup).toMatch(/data-workflow-node-id="s1"[^>]*disabled=""/);
  });

  it('retains connection labels from supplied generated steps in the flowchart', () => {
    const steps = workflowPlanFlow(
      plan,
      new Map([
        ['model-1', 'Review model'],
        ['read-1', 'Search'],
        ['write-1', 'Tracker'],
      ]),
    );
    const markup = renderPreview({ steps });

    expect(markup).toContain('Search. query ← recording text');
    expect(markup).toContain('Tracker. title ← recording text · summary ← text from s0');
    expect(markup).not.toContain('read-1. query');
    expect(markup).not.toContain('write-1. title');
  });
});

describe('workflow code mode preview', () => {
  it('renders canonical compiled source as a compact, read-only, not executed display', () => {
    const markup = renderToStaticMarkup(createElement(WorkflowCodeModePanel, { plan }));

    expect(markup).toContain('Compiled Code Mode script');
    expect(markup).toContain('Not executed');
    expect(markup).toContain('Compiled from this plan by the canonical workflow compiler');
    expect(markup).toContain('Nothing runs here');
    expect(markup).toContain('aria-label="Compiled Code Mode script"');
    expect(markup).toContain('const text = typeof input.text');
    expect(markup).toContain('tools.step');
    expect(markup).not.toContain('The script is display-only');
    expect(markup).not.toContain('Read-only Code Mode script');
  });
});

describe('workflow simulation panel', () => {
  it('renders synthetic input, mock controls, concise limitations, and a local result', () => {
    const markup = renderToStaticMarkup(createElement(WorkflowSimulationPanel, { plan }));

    expect(markup).toContain('Simulation limitations');
    expect(markup).toContain('Local only.');
    expect(markup).toContain(
      'Never calls MCP tools, models, the broker, frames, or session context',
    );
    expect(markup).not.toContain('It walks this plan with local mocks');
    expect(markup).toContain('Synthetic recording text');
    expect(markup).toContain('Reset mocks');
    expect(markup).toContain('Mock read response');
    expect(markup).toContain('search_records');
    expect(markup).toContain('Mock judgment');
    expect(markup).toContain('Mock reason');
    expect(markup).not.toContain('feeds judge_reason bindings');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('Simulation result');
    expect(markup).toContain('Completed');
    expect(markup).toContain('Completed at s4.');
    expect(markup).toContain('Mock read response used');
    expect(markup).toContain('Mock judgment: true');
    expect(markup).toContain('Mock output');
    expect(markup).toContain('Mock arguments');
    expect(markup).not.toContain('Resolved mock arguments');
    expect(markup).toContain('data-simulation-step-id="s0"');
    expect(markup).toContain('data-simulation-step-id="s4"');
  });

  it('disables simulation controls when disabled is set', () => {
    const markup = renderToStaticMarkup(
      createElement(WorkflowSimulationPanel, { plan, disabled: true }),
    );

    expect(markup).toMatch(/<textarea[^>]*disabled=""/);
    expect(markup).toMatch(/<button[^>]*disabled=""/);
    expect(markup).toMatch(/<input[^>]*disabled=""/);
  });
});
