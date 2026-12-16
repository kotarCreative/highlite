import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { WorkflowPlan } from '../../../convex/automations/workflowPlan';
import {
  ALL_SITES_LABEL,
  automationDetailSiteTargets,
  automationRunInProgressLabel,
  automationStatusPresentation,
  automationSummarySiteId,
  automationSummarySiteTarget,
  automationSummaryStatus,
  projectAutomationDetail,
  REMOVED_SITE_LABEL,
  resolveSiteTarget,
  siteTargetLabel,
} from './workflow-detail-model';
import type {
  SessionAutomationDetail,
  SessionAutomationRun,
  SessionAutomationSummary,
  SiteOption,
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

const siteA: SiteOption = {
  id: 'site-a' as Id<'embeds'>,
  name: 'Storefront',
  origin: 'https://shop.example.com',
};

const siteB: SiteOption = {
  id: 'site-b' as Id<'embeds'>,
  name: 'Docs',
  origin: 'https://docs.example.com',
};

describe('automation site target labels', () => {
  it('resolves all-sites, known, and removed site targets', () => {
    expect(resolveSiteTarget(undefined, [siteA])).toEqual({
      label: ALL_SITES_LABEL,
      site: null,
      missing: false,
    });
    expect(resolveSiteTarget(null, [siteA]).label).toBe('All sites');
    expect(siteTargetLabel(siteA.id, [siteA, siteB])).toBe('Storefront');
    expect(resolveSiteTarget(siteA.id, [siteA])).toMatchObject({
      label: 'Storefront',
      site: siteA,
      missing: false,
    });
    expect(resolveSiteTarget('missing' as Id<'embeds'>, [siteA])).toEqual({
      label: REMOVED_SITE_LABEL,
      site: null,
      missing: true,
    });
  });

  it('uses the enabled revision target in list summaries when active', () => {
    const summary = (
      overrides: Partial<SessionAutomationSummary> = {},
    ): SessionAutomationSummary => ({
      id: 'automation-1' as Id<'sessionAutomations'>,
      name: 'Triage follow-up',
      status: 'enabled',
      activeRevision: 2,
      embedId: siteB.id,
      activeEmbedId: siteA.id,
      ready: true,
      runInProgress: false,
      lastRunAt: null,
      updatedAt: 10,
      ...overrides,
    });

    expect(automationSummarySiteId(summary())).toBe(siteA.id);
    expect(automationSummarySiteTarget(summary(), [siteA, siteB]).label).toBe('Storefront');

    expect(automationSummarySiteId(summary({ activeRevision: null }))).toBe(siteB.id);
    expect(
      automationSummarySiteTarget(
        summary({ status: 'paused', activeRevision: null, embedId: undefined }),
        [siteA],
      ).label,
    ).toBe('All sites');

    expect(
      automationSummarySiteTarget(summary({ activeEmbedId: 'removed' as Id<'embeds'> }), [siteA])
        .missing,
    ).toBe(true);
    expect(
      automationSummarySiteTarget(summary({ activeEmbedId: 'removed' as Id<'embeds'> }), [siteA])
        .label,
    ).toBe('Site removed');
  });

  it('projects draft and differing active site targets for detail', () => {
    const withSites = detail({
      status: 'enabled',
      activeRevision: 2,
      activeEmbedId: siteB.id,
      draft: {
        revision: 1,
        prompt: 'Do the thing.',
        modelId: null,
        toolIds: [],
        embedId: siteA.id,
      },
    });
    const targets = automationDetailSiteTargets(withSites, [siteA, siteB]);
    expect(targets.draft.label).toBe('Storefront');
    expect(targets.draft.missing).toBe(false);
    expect(targets.active?.label).toBe('Docs');
    expect(targets.activeDiffers).toBe(true);

    const sameSite = detail({
      status: 'enabled',
      activeRevision: 1,
      activeEmbedId: siteA.id,
      draft: {
        revision: 2,
        prompt: 'Do the thing.',
        modelId: null,
        toolIds: [],
        embedId: siteA.id,
      },
    });
    const sameTargets = automationDetailSiteTargets(sameSite, [siteA]);
    expect(sameTargets.activeDiffers).toBe(false);

    const removed = detail({
      status: 'enabled',
      activeRevision: 2,
      activeEmbedId: siteB.id,
      draft: {
        revision: 3,
        prompt: 'Do the thing.',
        modelId: null,
        toolIds: [],
        embedId: 'removed' as Id<'embeds'>,
      },
    });
    const removedTargets = automationDetailSiteTargets(removed, [siteA]);
    expect(removedTargets.draft).toMatchObject({ label: 'Site removed', missing: true });
    expect(removedTargets.active).toMatchObject({ label: 'Site removed', missing: true });
    expect(removedTargets.activeDiffers).toBe(true);

    const inactive = automationDetailSiteTargets(
      detail({ activeRevision: null, activeEmbedId: siteB.id }),
      [siteA, siteB],
    );
    expect(inactive.active).toBeNull();
    expect(inactive.activeDiffers).toBe(false);
  });
});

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
