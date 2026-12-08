import type {
  AutomationLifecycle,
  SessionAutomationDetail,
  SessionAutomationSummary,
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
