import type { Id } from '@/features/backend/api';
import type { AutomationRunOutcome } from '../../../convex/automations/runOutcome';
import type { AutomationRunTraceEntry } from '../../../convex/automations/runTrace';
import type { WorkflowPlan, WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';

/**
 * DTOs returned by the named-automation queries.
 *
 * The list and detail queries are the only source of saved configuration.
 * Draft fields are never pre-filled with examples or workspace data, and one
 * automation's runs never appear on another.
 */
/** Bounded workspace site option for assigning an automation target. */
export type SiteOption = {
  id: Id<'embeds'>;
  name: string;
  origin: string;
};

export type SessionAutomationDraft = {
  revision: number;
  prompt: string;
  modelId: Id<'integrations'> | null;
  /** Specific authoring model for `modelId`; absent on legacy rows. */
  model?: string;
  /** Runtime model provider and specific model; absent on legacy rows. */
  judgeModelId?: Id<'integrations'> | null;
  judgeModel?: string;
  toolIds: Id<'integrations'>[];
  /** Saved draft site target. Absent means all sites / legacy. */
  embedId?: Id<'embeds'>;
  /** Canonical generic plan for the current draft. Absent on retired rows. */
  plan?: WorkflowPlan;
};

export type WorkflowPlanPreview = {
  revision: number;
  steps: WorkflowPlanFlowStep[];
  /** Server-issued, automation/revision/connection-pin-bound approval. */
  approvalToken: string;
};

export type WorkflowPlanConnectionTools = {
  connectionId: Id<'integrations'>;
  connectionName: string;
  tools: Array<{ name: string; mode: 'read' | 'write' }>;
};

export type SessionAutomationRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'uncertain'
  | 'stopped'
  | 'skipped';

export type SessionAutomationRun = {
  id: Id<'sessionAutomationRuns'>;
  sessionId: string;
  status: SessionAutomationRunStatus;
  toolCalls: number;
  createdAt: number;
  outcome?: AutomationRunOutcome;
  trace?: AutomationRunTraceEntry[];
};

export type AutomationLifecycle = 'draft' | 'enabled' | 'paused';

export type SessionAutomationSummary = {
  id: Id<'sessionAutomations'>;
  name: string;
  status: AutomationLifecycle;
  activeRevision: number | null;
  /** Saved draft site target. Absent means all sites / legacy. */
  embedId?: Id<'embeds'>;
  /** Enabled revision site target when active. Absent means all sites. */
  activeEmbedId?: Id<'embeds'>;
  ready: boolean;
  runInProgress: boolean;
  lastRunAt: number | null;
  updatedAt: number | null;
};

export type SessionAutomationList = {
  configured: boolean;
  automations: SessionAutomationSummary[];
};

export type SessionAutomationCanvas = {
  source: 'active' | 'draft';
  plan: WorkflowPlan;
  steps: WorkflowPlanFlowStep[];
};

export type SessionAutomationDetail = {
  id: Id<'sessionAutomations'>;
  name: string;
  status: AutomationLifecycle;
  activeRevision: number | null;
  /** Enabled revision site target when active. Absent means all sites. */
  activeEmbedId?: Id<'embeds'>;
  ready: boolean;
  rateLimited: boolean;
  runInProgress: boolean;
  updatedAt: number | null;
  draft: SessionAutomationDraft;
  planPreview?: WorkflowPlanPreview;
  planConnections: WorkflowPlanConnectionTools[];
  canvas?: SessionAutomationCanvas;
  runs: SessionAutomationRun[];
};

export type SessionAutomationSaved = {
  id: Id<'sessionAutomations'>;
  name: string;
  status: AutomationLifecycle;
  revision: number;
  /** Saved site target. Absent means all sites. */
  embedId?: Id<'embeds'>;
  plan?: WorkflowPlan;
  planPreview?: WorkflowPlanPreview;
};

/** Compatibility shape for the pre-multi-automation singleton overview. */
export type SessionAutomationOverview = {
  configured: boolean;
  draft: SessionAutomationDraft;
  activeRevision: number | null;
  ready: boolean;
  rateLimited: boolean;
  runs: SessionAutomationRun[];
  planConnections: WorkflowPlanConnectionTools[];
  planPreview?: WorkflowPlanPreview;
};
