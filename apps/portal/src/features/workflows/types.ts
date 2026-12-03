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
};
