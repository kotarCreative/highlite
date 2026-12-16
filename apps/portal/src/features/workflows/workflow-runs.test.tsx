import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
import { RecentRuns, RunOutcomeDetails } from './workflow-runs';
import type { SessionAutomationRun } from './types';

const steps: WorkflowPlanFlowStep[] = [
  {
    id: 's2',
    type: 'judge',
    title: 'Tool-free model judgment',
    detail: 'Review model. Does the recording show a bug?',
  },
  {
    id: 's3',
    type: 'mcp',
    title: 'Write save_issue',
    detail: 'Linear. team ← literal Engineering · title ← recording text',
  },
  {
    id: 's4',
    type: 'stop',
    title: 'Stop · skipped',
    detail: 'Recording did not show a bug.',
  },
];

function run(overrides: Partial<SessionAutomationRun> = {}): SessionAutomationRun {
  return {
    id: 'run-1' as Id<'sessionAutomationRuns'>,
    sessionId: 'cap_example',
    status: 'failed',
    toolCalls: 1,
    createdAt: Date.UTC(2026, 11, 15, 20, 30),
    ...overrides,
  };
}

describe('run outcome details', () => {
  it('shows a failed tool step, description, trace result, and outcome code', () => {
    const markup = renderToStaticMarkup(
      createElement(RunOutcomeDetails, {
        run: run({
          outcome: { code: 'tool_failed', stepId: 's3' },
          trace: [
            { kind: 'judge', stepId: 's2', status: 'ok', decision: true, reason: 'Shows a bug.' },
            {
              kind: 'tool',
              stepId: 's3',
              status: 'failed',
              text: 'Team is required.',
            },
          ],
        }),
        steps,
      }),
    );

    expect(markup).toContain('A tool call failed.');
    expect(markup).toContain('Write save_issue');
    expect(markup).toContain('Linear. team');
    expect(markup).toContain('tool_failed');
    expect(markup).toContain('Run trace');
    expect(markup).toContain('Shows a bug.');
    expect(markup).toContain('Decision ');
    expect(markup).toContain('Team is required.');
  });

  it('shows the authored stop reason for a skipped run', () => {
    const markup = renderToStaticMarkup(
      createElement(RunOutcomeDetails, {
        run: run({
          status: 'skipped',
          toolCalls: 0,
          outcome: { code: 'stop', reason: 'Recording did not show a bug.', stepId: 's4' },
        }),
        steps,
      }),
    );

    expect(markup).toContain('Recording did not show a bug.');
    expect(markup).toContain('Stop · skipped');
    expect(markup).toContain('s4');
  });

  it('explains older runs and in-progress runs without an outcome', () => {
    const older = renderToStaticMarkup(createElement(RunOutcomeDetails, { run: run() }));
    expect(older).toContain('No result detail was recorded for this run.');
    const running = renderToStaticMarkup(
      createElement(RunOutcomeDetails, { run: run({ status: 'running' }) }),
    );
    expect(running).toContain('This run is still in progress.');
  });
});

describe('recent runs list', () => {
  it('renders expandable rows with entry and detail animation hooks', () => {
    const markup = renderToStaticMarkup(
      createElement(RecentRuns, {
        runs: [run({ outcome: { code: 'tool_failed', stepId: 's3' } })],
        steps,
        defaultOpen: true,
      }),
    );

    expect(markup).toContain('recent-run-enter');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-controls="automation-run-run-1-details"');
    expect(markup).toContain('motion-safe:animate-in');
    expect(markup).toContain('A tool call failed.');
  });
});
