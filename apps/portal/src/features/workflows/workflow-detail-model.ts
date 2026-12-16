import type { Id } from '@/features/backend/api';
import type {
  AutomationLifecycle,
  SessionAutomationDetail,
  SessionAutomationSummary,
  SiteOption,
} from './types';

export type AutomationStatusPresentation = {
  label: 'Enabled' | 'Paused' | 'Draft';
  variant: 'success' | 'warning' | 'outline';
};

export const AUTOMATION_STATUS: Record<AutomationLifecycle, AutomationStatusPresentation> = {
  enabled: { label: 'Enabled', variant: 'success' },
  paused: { label: 'Paused', variant: 'warning' },
  draft: { label: 'Draft', variant: 'outline' },
};

export function automationStatusPresentation(
  status: AutomationLifecycle,
): AutomationStatusPresentation {
  return AUTOMATION_STATUS[status];
}

/** In-progress execution is a separate operation state, never a lifecycle status. */
export function automationRunInProgressLabel(runInProgress: boolean): string | null {
  return runInProgress ? 'Run in progress' : null;
}

export type AutomationDetailProjection = {
  status: AutomationStatusPresentation;
  operation: string | null;
  canvasSource: 'active' | 'draft' | null;
  runCount: number;
  runs: SessionAutomationDetail['runs'];
  /** Enabling is offered only for a saved draft with a server approval. */
  canApprove: boolean;
  canPause: boolean;
};

/**
 * Project one detail DTO. This deliberately reads only the caller's detail
 * object: another automation's runs, revision, or status can never be mixed in.
 */
export function projectAutomationDetail(
  detail: SessionAutomationDetail,
): AutomationDetailProjection {
  return {
    status: automationStatusPresentation(detail.status),
    operation: automationRunInProgressLabel(detail.runInProgress),
    canvasSource: detail.canvas?.source ?? null,
    runCount: detail.runs.length,
    runs: detail.runs,
    canApprove:
      (detail.activeRevision === null || detail.activeRevision !== detail.draft.revision) &&
      detail.draft.plan !== undefined &&
      detail.draft.revision > 0 &&
      detail.planPreview !== undefined &&
      detail.planPreview.revision === detail.draft.revision,
    canPause: detail.status === 'enabled' && detail.activeRevision !== null,
  };
}

export function automationSummaryStatus(summary: SessionAutomationSummary) {
  return {
    status: automationStatusPresentation(summary.status),
    operation: automationRunInProgressLabel(summary.runInProgress),
  };
}

export const ALL_SITES_LABEL = 'All sites';
export const REMOVED_SITE_LABEL = 'Site removed';

export type SiteTargetResolution = {
  label: string;
  site: SiteOption | null;
  /** True when the target id is set but no longer belongs to the workspace. */
  missing: boolean;
};

/** Resolve a saved site id against the workspace's current site options. */
export function resolveSiteTarget(
  embedId: Id<'embeds'> | null | undefined,
  sites: readonly SiteOption[],
): SiteTargetResolution {
  if (embedId === null || embedId === undefined) {
    return { label: ALL_SITES_LABEL, site: null, missing: false };
  }
  const site = sites.find((entry) => entry.id === embedId) ?? null;
  return site
    ? { label: site.name, site, missing: false }
    : { label: REMOVED_SITE_LABEL, site: null, missing: true };
}

export function siteTargetLabel(
  embedId: Id<'embeds'> | null | undefined,
  sites: readonly SiteOption[],
): string {
  return resolveSiteTarget(embedId, sites).label;
}

/**
 * The list shows the enabled revision's target when one is active, otherwise
 * the saved draft target.
 */
export function automationSummarySiteId(
  summary: SessionAutomationSummary,
): Id<'embeds'> | null | undefined {
  return summary.status === 'enabled' && summary.activeRevision !== null
    ? summary.activeEmbedId
    : summary.embedId;
}

export function automationSummarySiteTarget(
  summary: SessionAutomationSummary,
  sites: readonly SiteOption[],
): SiteTargetResolution {
  return resolveSiteTarget(automationSummarySiteId(summary), sites);
}

export type AutomationDetailSiteTargets = {
  draft: SiteTargetResolution;
  /** Present only when a revision is active. */
  active: SiteTargetResolution | null;
  activeDiffers: boolean;
};

export function automationDetailSiteTargets(
  detail: SessionAutomationDetail,
  sites: readonly SiteOption[],
): AutomationDetailSiteTargets {
  const draft = resolveSiteTarget(detail.draft.embedId, sites);
  const active =
    detail.activeRevision !== null ? resolveSiteTarget(detail.activeEmbedId, sites) : null;
  const draftId = detail.draft.embedId ?? null;
  const activeId = detail.activeEmbedId ?? null;
  return { draft, active, activeDiffers: active !== null && activeId !== draftId };
}
