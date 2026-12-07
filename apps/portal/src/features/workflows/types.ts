import type { Id } from '@/features/backend/api';

/**
 * Nullable snapshots returned by `sessionAutomation.overview`.
 *
 * The page treats this DTO as the only source of saved configuration. Draft
 * fields are never pre-filled with examples or workspace data.
 */
export type SessionAutomationDraft = {
  revision: number;
  prompt: string;
  modelId: Id<'integrations'> | null;
  toolIds: Id<'integrations'>[];
  /**
   * Reviewed Code Mode mode. Optional while the backend contract is being
   * rolled out; a missing value means the existing prompt mode.
   */
  reviewedIssue?: boolean;
  /** Exactly one connection when `reviewedIssue` is true. */
  connectionIds?: Id<'integrations'>[];
};

/**
 * Server-issued approval for one exact reviewed issue action.
 *
 * The token is bound to the saved revision's connector, tool, and pinned
 * destination. It is never constructed in the browser; the page only displays
 * the returned details and passes the token back on enable.
 */
export type ReviewedIssuePreview = {
  connectionId: Id<'integrations'>;
  destination: string;
  toolName: string;
  version: number;
  connectionName: string;
  approvalToken: string;
};

export type SessionAutomationRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'uncertain'
  | 'stopped';

export type SessionAutomationRun = {
  id: Id<'sessionAutomationRuns'>;
  sessionId: string;
  status: SessionAutomationRunStatus;
  toolCalls: number;
  createdAt: number;
};

export type SessionAutomationOverview = {
  configured: boolean;
  draft: SessionAutomationDraft;
  activeRevision: number | null;
  ready: boolean;
  rateLimited: boolean;
  runs: SessionAutomationRun[];
  /**
   * Present only for the current saved reviewed draft when the backend can
   * issue an exact approval. Optional while the backend contract lands.
   */
  reviewedIssuePreview?: ReviewedIssuePreview | null;
};
