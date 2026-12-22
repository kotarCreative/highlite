import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { buildWorkflowPlan, workflowPlanFlow } from '../../../convex/automations/workflowPlan';
import { WorkflowCanvas } from './workflow-canvas';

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
const steps = workflowPlanFlow(
  plan,
  new Map([
    ['model-1', 'Review model'],
    ['read-1', 'Search'],
    ['write-1', 'Tracker'],
  ]),
);

function render(): string {
  return renderToStaticMarkup(createElement(WorkflowCanvas, { plan, steps }));
}

describe('workflow canvas', () => {
  it('renders the fixed trigger, every step, and the pan and zoom controls', () => {
    const markup = render();

    expect(markup).toContain('Session processed');
    expect(markup).toContain('Read search_records');
    expect(markup).toContain('Tool-free model judgment');
    expect(markup).toContain('Write create_record');
    expect(markup).toContain('aria-label="Zoom in"');
    expect(markup).toContain('aria-label="Zoom out"');
    expect(markup).toContain('aria-label="Fit workflow to canvas"');
    expect(markup).toContain('aria-roledescription="pan and zoom workflow canvas"');
  });

  it('keeps the true and false branch labels in the rendered canvas', () => {
    const markup = render();

    expect(markup).toContain('>True</text>');
    expect(markup).toContain('>False</text>');
  });

  it('exposes full step details and approved write arguments as text', () => {
    const markup = render();

    expect(markup).toContain('Read the flow as a list');
    expect(markup).toContain('Search. query ← recording text');
    expect(markup).toContain('Tracker. title ← recording text · summary ← text from s0');
    expect(markup).toContain('Approved write arguments:');
  });

  it('accepts step-target callbacks and disables node selection when disabled', () => {
    const markup = renderToStaticMarkup(
      createElement(WorkflowCanvas, {
        plan,
        steps,
        disabled: true,
        onSelectStep: () => {},
      }),
    );

    expect(markup).toMatch(/<button[^>]*data-workflow-node-id="s0"[^>]*disabled=""/);
    expect(markup).toMatch(/<button[^>]*data-workflow-node-id="s1"[^>]*disabled=""/);
  });
});
