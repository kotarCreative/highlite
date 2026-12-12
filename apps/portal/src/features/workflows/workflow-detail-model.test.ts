import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { WorkflowPlan } from '../../../convex/automations/workflowPlan';
import {
  automationRunInProgressLabel,
  automationStatusPresentation,
  automationSummaryStatus,
  projectAutomationDetail,
} from './workflow-detail-model';
import type {
  SessionAutomationDetail,
  SessionAutomationRun,
  SessionAutomationSummary,
} from './types';

const stopPlan: WorkflowPlan = {
  version: 1,
  start: 's0',
  steps: [{ id: 's0', type: 'stop', outcome: 'completed', reason: 'Done.' }],
};

function run(id: string, createdAt: number): SessionAutomationRun {
  return {
    id: id as Id<'sessionAutomationRuns'>,
    sessionId: `session-${id}`,
    status: 'completed',
    toolCalls: 1,
    createdAt,
  };
}

function detail(overrides: Partial<SessionAutomationDetail> = {}): SessionAutomationDetail {
  return {
    id: 'automation-1' as Id<'sessionAutomations'>,
    name: 'Triage follow-up',
    status: 'draft',
    activeRevision: null,
    ready: false,
    rateLimited: false,
    runInProgress: false,
    updatedAt: 10,
    draft: { revision: 1, prompt: 'Do the thing.', modelId: null, toolIds: [] },
    planConnections: [],
    runs: [],
    ...overrides,
  };
}

describe('automation detail projection', () => {
  it('maps lifecycle states to distinct labels', () => {
    expect(automationStatusPresentation('enabled')).toMatchObject({ label: 'Enabled' });
    expect(automationStatusPresentation('paused')).toMatchObject({ label: 'Paused' });
    expect(automationStatusPresentation('draft')).toMatchObject({ label: 'Draft' });
    expect(automationRunInProgressLabel(true)).toBe('Run in progress');
    expect(automationRunInProgressLabel(false)).toBeNull();
  });

  it('projects only the runs, revision, and status from the given automation', () => {
    const first = detail({
      status: 'enabled',
      activeRevision: 2,
      runInProgress: true,
      runs: [run('first-run', 20)],
      planPreview: {
        revision: 2,
        steps: [],
        approvalToken: 'token-first',
      },
    });
    const second = detail({
      id: 'automation-2' as Id<'sessionAutomations'>,
      name: 'Escalate blocker',
      status: 'paused',
      runs: [run('second-run-1', 30), run('second-run-2', 40)],
    });

    const firstProjection = projectAutomationDetail(first);
    const secondProjection = projectAutomationDetail(second);

    expect(firstProjection.status.label).toBe('Enabled');
    expect(firstProjection.runs.map((entry) => entry.id)).toEqual(['first-run']);
    expect(firstProjection.operation).toBe('Run in progress');
    expect(secondProjection.status.label).toBe('Paused');
    expect(secondProjection.runs.map((entry) => entry.id)).toEqual([
      'second-run-1',
      'second-run-2',
    ]);
    expect(secondProjection.operation).toBeNull();
    expect(firstProjection.runCount).toBe(1);
    expect(secondProjection.runCount).toBe(2);
  });

  it('offers approval only for a saved plan with a matching fresh preview', () => {
    const noPreview = projectAutomationDetail(detail());
    expect(noPreview.canApprove).toBe(false);

    const matching = projectAutomationDetail(
      detail({
        draft: { revision: 1, prompt: 'Do the thing.', modelId: null, toolIds: [], plan: stopPlan },
        planPreview: { revision: 1, steps: [], approvalToken: 'token' },
      }),
    );
    expect(matching.canApprove).toBe(true);

    const stale = projectAutomationDetail(
      detail({
        draft: { revision: 2, prompt: 'Do the thing.', modelId: null, toolIds: [] },
        planPreview: { revision: 1, steps: [], approvalToken: 'token' },
      }),
    );
    expect(stale.canApprove).toBe(false);

    const enabled = projectAutomationDetail(
      detail({
        status: 'enabled',
        activeRevision: 1,
        planPreview: { revision: 1, steps: [], approvalToken: 'token' },
      }),
    );
    expect(enabled.canApprove).toBe(false);
    expect(enabled.canPause).toBe(true);

    const replacement = projectAutomationDetail(
      detail({
        status: 'enabled',
        activeRevision: 1,
        draft: { revision: 2, prompt: 'Do the thing.', modelId: null, toolIds: [], plan: stopPlan },
        planPreview: { revision: 2, steps: [], approvalToken: 'next-token' },
      }),
    );
    expect(replacement.canApprove).toBe(true);
    expect(replacement.canPause).toBe(true);
  });

  it('keeps list status and in-progress operation separate', () => {
    const summary: SessionAutomationSummary = {
      id: 'automation-1' as Id<'sessionAutomations'>,
      name: 'Triage follow-up',
      status: 'enabled',
      activeRevision: 2,
      ready: true,
      runInProgress: true,
      lastRunAt: 50,
      updatedAt: 40,
    };
    expect(automationSummaryStatus(summary)).toMatchObject({
      status: { label: 'Enabled' },
      operation: 'Run in progress',
    });
  });
});
