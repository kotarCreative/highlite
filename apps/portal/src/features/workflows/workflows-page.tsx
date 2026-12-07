import { Link } from '@tanstack/react-router';
import { useMutation, useQuery_experimental } from 'convex/react';
import { ArrowRight, Check, LockKeyhole, Pause, Play, Plug, Save, Workflow } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import type {
  IntegrationConnection,
  IntegrationProvider,
  IntegrationsOverview,
} from '@/features/integrations/types';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import { cn } from '@/lib/utils';
import {
  AI_PROVIDER_IDS,
  automationDraftReady,
  connectedAiConnections,
  isConnected,
  MAX_ALLOWED_MCP_CONNECTIONS,
  MAX_AUTOMATION_PROMPT,
  mcpConnections,
  providerName,
  RUN_STATUS,
  sameIdSet,
  selectedAiConnection,
  toolSelectionLabel,
} from './automation-model';
import type { RunStatusTone } from './automation-model';
import {
  REVIEWED_ISSUE_DISCLOSURE,
  REVIEWED_ISSUE_FLOW_STEPS,
  reviewedIssueConnections,
  reviewedIssueDraftDirty,
  reviewedIssuePreviewFor,
  reviewedIssueSavedConnectionIds,
  reviewedIssueSelectionReady,
  savedAutomationMode,
} from './reviewed-issue-model';
import type { AutomationMode } from './reviewed-issue-model';
import type {
  ReviewedIssuePreview,
  SessionAutomationDraft,
  SessionAutomationOverview,
  SessionAutomationRun,
} from './types';

const formatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const CONNECTION_STATE_LABEL: Record<IntegrationConnection['state'], string> = {
  connected: 'Connected',
  unverified: 'Not verified',
  error: 'Connection error',
  disabled: 'Disabled',
};

function formatRunDate(timestamp: number): string {
  return formatter.format(new Date(timestamp));
}

function runBadgeVariant(
  tone: RunStatusTone,
): 'outline' | 'secondary' | 'success' | 'destructive' | 'warning' {
  switch (tone) {
    case 'active':
      return 'secondary';
    case 'success':
      return 'success';
    case 'danger':
      return 'destructive';
    case 'warning':
      return 'warning';
    case 'neutral':
      return 'outline';
    default:
      return 'outline';
  }
}

function ConnectionStateBadge({ connection }: { connection: IntegrationConnection }) {
  if (isConnected(connection)) {
    return (
      <Badge variant="success" className="font-normal">
        <Check aria-hidden="true" />
        Connected
      </Badge>
    );
  }
  return (
    <Badge
      variant={connection.state === 'error' ? 'destructive' : 'outline'}
      className="font-normal"
    >
      {CONNECTION_STATE_LABEL[connection.state]}
    </Badge>
  );
}

function FixedTrigger() {
  return (
    <section aria-labelledby="automation-trigger-heading">
      <Card className="gap-0 py-0">
        <div className="flex flex-wrap items-start gap-4 p-5">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-highlight text-highlight-foreground">
            <Workflow aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              Trigger
            </p>
            <h2 id="automation-trigger-heading" className="font-serif text-xl font-semibold">
              Session processed
            </h2>
          </div>
          <Badge variant="outline" className="ml-auto shrink-0 font-normal">
            <LockKeyhole aria-hidden="true" />
            Fixed trigger
          </Badge>
        </div>
      </Card>
    </section>
  );
}

const AUTOMATION_MODES: {
  id: AutomationMode;
  title: string;
  description: string;
}[] = [
  {
    id: 'prompt',
    title: 'Prompt with a model',
    description: 'Run an AI prompt with optional MCP tools after each processed recording.',
  },
  {
    id: 'reviewed',
    title: 'Reviewed issue creation',
    description: 'Create one issue with a reviewed Code Mode action. No model is called.',
  },
];

function AutomationModePicker({
  mode,
  disabled,
  onChange,
}: {
  mode: AutomationMode;
  disabled: boolean;
  onChange: (mode: AutomationMode) => void;
}) {
  return (
    <Card className="gap-4">
      <CardHeader className="gap-2">
        <h2 id="automation-mode-heading" className="font-serif text-xl font-semibold">
          Mode
        </h2>
        <CardDescription>
          Each enabled revision uses exactly one mode. Saving replaces the other mode’s saved
          fields.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <fieldset disabled={disabled} aria-describedby="automation-mode-heading">
          <legend className="sr-only">Automation mode</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {AUTOMATION_MODES.map((option) => {
              const checked = option.id === mode;
              return (
                <label
                  key={option.id}
                  className={cn(
                    'flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors',
                    checked ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40',
                  )}
                >
                  <input
                    type="radio"
                    name="automation-mode"
                    value={option.id}
                    checked={checked}
                    onChange={() => onChange(option.id)}
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{option.title}</span>
                      {option.id === 'reviewed' ? (
                        <Badge variant="outline" className="font-normal">
                          No model
                        </Badge>
                      ) : null}
                    </span>
                    <span className="block text-xs leading-5 text-muted-foreground">
                      {option.description}
                    </span>
                  </span>
                  {checked ? (
                    <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                  ) : null}
                </label>
              );
            })}
          </div>
        </fieldset>
      </CardContent>
    </Card>
  );
}

export function ReviewedIssueFlowchart() {
  return (
    <Card className="gap-4">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="automation-reviewed-flow-heading" className="font-serif text-xl font-semibold">
            Reviewed issue flow
          </h2>
          <Badge variant="outline" className="font-normal">
            Fixed steps
          </Badge>
        </div>
        <CardDescription id="automation-reviewed-flow-summary">
          Every processed capture follows the same three steps. The connector, tool, and destination
          are fixed in the saved revision and shown in the approval preview.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <figure
          aria-labelledby="automation-reviewed-flow-heading"
          aria-describedby="automation-reviewed-flow-summary"
        >
          <figcaption className="sr-only">
            Processed capture, then a blank check over bounded captions and narration, then one
            issue created through the exact reviewed connector, tool, and pinned destination.
          </figcaption>
          <ol className="grid gap-3 md:grid-cols-3">
            {REVIEWED_ISSUE_FLOW_STEPS.map((step, index) => (
              <li
                key={step.title}
                className="relative rounded-lg border border-border bg-background p-3"
              >
                <span
                  aria-hidden="true"
                  className="grid size-6 place-items-center rounded-full bg-highlight text-xs font-semibold text-highlight-foreground"
                >
                  {index + 1}
                </span>
                <p className="mt-2 text-sm font-medium">{step.title}</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{step.detail}</p>
                {index < REVIEWED_ISSUE_FLOW_STEPS.length - 1 ? (
                  <ArrowRight
                    aria-hidden="true"
                    className="absolute top-1/2 -right-2.5 hidden size-4 -translate-y-1/2 text-muted-foreground md:block"
                  />
                ) : null}
              </li>
            ))}
          </ol>
        </figure>

        <div className="rounded-lg border border-border bg-muted/30 p-4">
          <p className="text-sm font-medium">What leaves Highlite</p>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {REVIEWED_ISSUE_DISCLOSURE}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function ReviewedIssueConnector({
  connections,
  providers,
  connectionId,
  disabled,
  onChange,
}: {
  connections: readonly IntegrationConnection[];
  providers: readonly IntegrationProvider[];
  connectionId: Id<'integrations'> | null;
  disabled: boolean;
  onChange: (id: Id<'integrations'>) => void;
}) {
  const mcp = reviewedIssueConnections(connections);
  const selected = mcp.find((connection) => connection._id === connectionId) ?? null;
  const missing = connectionId !== null && selected === null;

  return (
    <Card className="gap-4">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id="automation-reviewed-connection-heading"
            className="font-serif text-xl font-semibold"
          >
            Issue connector
          </h2>
          <Badge variant="outline" className="font-normal">
            Exactly one
          </Badge>
        </div>
        <CardDescription id="automation-reviewed-connection-description">
          The reviewed action calls only this connection. The exact tool and pinned destination
          appear in the approval preview after saving.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {mcp.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No operator-pinned issue connector yet. Ask the operator to pin an MCP server with a
            reviewed issue action, then test the connection in Integrations.
          </p>
        ) : (
          <fieldset
            disabled={disabled}
            aria-labelledby="automation-reviewed-connection-heading"
            aria-describedby="automation-reviewed-connection-description"
          >
            <legend className="sr-only">Issue connector</legend>
            <ul className="divide-y rounded-lg border">
              {mcp.map((connection) => {
                const checked = connection._id === connectionId;
                const connected = isConnected(connection);
                return (
                  <li key={connection._id}>
                    <label
                      className={cn(
                        'flex items-start gap-3 p-3',
                        disabled || !connected ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
                      )}
                    >
                      <input
                        type="radio"
                        name="automation-reviewed-connection"
                        value={connection._id}
                        checked={checked}
                        disabled={!connected}
                        onChange={() => onChange(connection._id)}
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="block truncate text-sm font-medium">
                          {connection.label}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {providerName(providers, connection.providerId)}
                        </span>
                      </span>
                      <ConnectionStateBadge connection={connection} />
                    </label>
                    {!connected ? (
                      <p className="px-3 pb-3 text-xs text-muted-foreground">
                        Reconnect in Integrations first.
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}

        {missing ? (
          <p role="status" className="text-sm text-muted-foreground">
            The saved connector is no longer available. Choose a connected MCP connection and save
            the reviewed action again.
          </p>
        ) : null}

        <p className="text-sm text-muted-foreground">
          <Link
            to="/integrations"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Manage connections
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}

export function ReviewedIssueApproval({
  preview,
  revision,
  confirmed,
  disabled,
  onConfirm,
}: {
  preview: ReviewedIssuePreview;
  revision: number;
  confirmed: boolean;
  disabled: boolean;
  onConfirm: (confirmed: boolean) => void;
}) {
  return (
    <div
      role="group"
      aria-labelledby="automation-reviewed-approval-heading"
      className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="automation-reviewed-approval-heading" className="font-serif text-lg font-semibold">
          Exact action preview
        </h3>
        <Badge variant="outline" className="font-normal">
          Revision {revision}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        This preview belongs to the saved revision. Edit anything and save again to issue a new
        preview.
      </p>
      <dl className="grid gap-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-4">
        <dt className="text-muted-foreground">Connection</dt>
        <dd className="font-medium break-words">{preview.connectionName}</dd>
        <dt className="text-muted-foreground">Pinned destination</dt>
        <dd className="font-mono text-xs break-all">{preview.destination}</dd>
        <dt className="text-muted-foreground">Tool</dt>
        <dd className="font-mono text-xs break-all">{preview.toolName}</dd>
        <dt className="text-muted-foreground">Action version</dt>
        <dd className="font-mono text-xs">v{preview.version}</dd>
      </dl>
      <label
        className={cn(
          'flex items-start gap-2.5 rounded-md border border-border bg-background p-3',
          disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
        )}
      >
        <input
          type="checkbox"
          checked={confirmed}
          disabled={disabled}
          onChange={(event) => onConfirm(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-primary"
          aria-describedby="automation-reviewed-approval-help"
        />
        <span className="min-w-0 text-sm">
          I approve creating one issue with exactly this connector, tool, and destination for
          revision {revision}.
        </span>
      </label>
      <p id="automation-reviewed-approval-help" className="text-xs text-muted-foreground">
        Approval applies only while this saved revision stays unchanged.
      </p>
    </div>
  );
}

function AiConnectionPicker({
  connections,
  providers,
  modelId,
  disabled,
  onChange,
}: {
  connections: readonly IntegrationConnection[];
  providers: readonly IntegrationProvider[];
  modelId: Id<'integrations'> | null;
  disabled: boolean;
  onChange: (id: Id<'integrations'>) => void;
}) {
  const available = connectedAiConnections(connections);
  const selected = selectedAiConnection(connections, modelId);

  return (
    <Card className="gap-4">
      <CardHeader className="gap-2">
        <h2 id="automation-ai-heading" className="font-serif text-xl font-semibold">
          AI connection
        </h2>
        <CardDescription>OpenAI or Anthropic.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <fieldset disabled={disabled}>
          <legend className="sr-only">AI connection</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {AI_PROVIDER_IDS.map((providerId) => {
              const options = available.filter(
                (connection) => connection.providerId === providerId,
              );
              return (
                <div key={providerId} className="space-y-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">
                      {providerName(providers, providerId)}
                    </span>
                    {options.length > 0 ? (
                      <Badge variant="success" className="font-normal">
                        Connected
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="font-normal">
                        Not connected
                      </Badge>
                    )}
                  </div>
                  {options.length === 0 ? (
                    <p className="text-xs leading-5 text-muted-foreground">
                      No connected {providerName(providers, providerId)} connection.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {options.map((connection) => {
                        const checked = connection._id === modelId;
                        return (
                          <label
                            key={connection._id}
                            className={cn(
                              'flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors',
                              checked
                                ? 'border-primary bg-primary/5'
                                : 'border-border hover:bg-muted/40',
                            )}
                          >
                            <input
                              type="radio"
                              name="automation-ai-connection"
                              value={connection._id}
                              checked={checked}
                              onChange={() => onChange(connection._id)}
                              className="mt-0.5 size-4 shrink-0 accent-primary"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {connection.label}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {providerName(providers, connection.providerId)}
                              </span>
                            </span>
                            {checked ? (
                              <Check
                                aria-hidden="true"
                                className="mt-0.5 size-4 shrink-0 text-primary"
                              />
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>

        {modelId !== null && selected === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            Saved AI connection is disconnected.
          </p>
        ) : null}
        {available.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No connected AI provider yet.{' '}
            <Link
              to="/integrations"
              className="font-medium text-foreground underline underline-offset-4"
            >
              Connect OpenAI or Anthropic
            </Link>
            .
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function McpToolList({
  connections,
  providers,
  toolIds,
  disabled,
  onChange,
}: {
  connections: readonly IntegrationConnection[];
  providers: readonly IntegrationProvider[];
  toolIds: readonly Id<'integrations'>[];
  disabled: boolean;
  onChange: (ids: Id<'integrations'>[]) => void;
}) {
  const mcp = mcpConnections(connections);
  const known = new Set(mcp.map((connection) => connection._id));
  const unavailable = toolIds.filter((id) => !known.has(id));
  const limitReached = toolIds.length >= MAX_ALLOWED_MCP_CONNECTIONS;

  function toggle(connection: IntegrationConnection) {
    if (toolIds.includes(connection._id)) {
      onChange(toolIds.filter((id) => id !== connection._id));
      return;
    }
    if (limitReached) return;
    onChange([...toolIds, connection._id]);
  }

  return (
    <Card className="gap-4">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="automation-mcp-heading" className="font-serif text-xl font-semibold">
            Allowed MCP connections
          </h2>
          <Badge variant="outline" className="font-normal">
            Optional
          </Badge>
        </div>
        <CardDescription>Only selected connections.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          {toolSelectionLabel(toolIds.length)}
          {limitReached ? ` · Maximum ${MAX_ALLOWED_MCP_CONNECTIONS}` : null}
        </p>
        {mcp.length === 0 ? (
          <p className="text-sm text-muted-foreground">No MCP connections.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {mcp.map((connection) => {
              const checked = toolIds.includes(connection._id);
              const connected = isConnected(connection);
              const inputDisabled =
                disabled || (!connected && !checked) || (!checked && limitReached);
              return (
                <li key={connection._id}>
                  <label
                    className={cn(
                      'flex items-start gap-3 p-3',
                      inputDisabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={inputDisabled}
                      onChange={() => toggle(connection)}
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                    />
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block truncate text-sm font-medium">{connection.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {providerName(providers, connection.providerId)}
                      </span>
                    </span>
                    <ConnectionStateBadge connection={connection} />
                  </label>
                  {!connected ? (
                    <p className="px-3 pb-3 text-xs text-muted-foreground">
                      Reconnect in Integrations first.
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {unavailable.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning/10 p-3">
            <p className="text-sm text-muted-foreground">
              {unavailable.length === 1
                ? 'One saved MCP connection is no longer available.'
                : `${unavailable.length} saved MCP connections are no longer available.`}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onChange(toolIds.filter((id) => known.has(id)))}
            >
              Remove unavailable
            </Button>
          </div>
        ) : null}
        <p className="text-sm text-muted-foreground">
          <Link
            to="/integrations"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Manage connections
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}

function RecentRuns({ runs }: { runs: readonly SessionAutomationRun[] }) {
  return (
    <section aria-labelledby="automation-runs-heading" className="space-y-3">
      <div>
        <h2 id="automation-runs-heading" className="font-serif text-xl font-semibold">
          Recent runs
        </h2>
      </div>
      {runs.length === 0 ? (
        <StatePanel
          compact
          title="No runs yet"
          description="New processed sessions will appear here after this automation is enabled."
        />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {runs.map((run) => {
            const status = RUN_STATUS[run.status];
            return (
              <li
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5 text-sm"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Badge variant={runBadgeVariant(status.tone)} className="font-normal">
                    {status.label}
                  </Badge>
                  <span className="max-w-[14rem] truncate font-mono text-xs text-muted-foreground sm:max-w-sm">
                    {run.sessionId}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                  <span>
                    {run.toolCalls} tool call{run.toolCalls === 1 ? '' : 's'}
                  </span>
                  <time dateTime={new Date(run.createdAt).toISOString()}>
                    {formatRunDate(run.createdAt)}
                  </time>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * The reviewed-mode fields are part of the backend contract in progress. These
 * narrow shapes keep the page on those documented fields while generated
 * Convex types catch up; no other value shape is accepted.
 */
type SaveAutomationArgs = {
  expectedOrgId: string;
  revision: number;
  prompt: string;
  modelId: Id<'integrations'> | null;
  toolIds: Id<'integrations'>[];
  reviewedIssue?: boolean;
  connectionIds?: Id<'integrations'>[];
};

type EnableAutomationArgs = {
  expectedOrgId: string;
  revision: number;
  expectedActiveRevision: number | null;
  approvalToken?: string;
};

function AutomationEditor({
  expectedOrgId,
  initial,
  overview,
  integrations,
}: {
  expectedOrgId: string;
  initial: SessionAutomationDraft;
  overview: SessionAutomationOverview;
  integrations: IntegrationsOverview;
}) {
  const saveMutation = useMutation(api.sessionAutomation.save);
  const enableMutation = useMutation(api.sessionAutomation.enable);
  const pause = useMutation(api.sessionAutomation.pause);

  const save = saveMutation as unknown as (
    args: SaveAutomationArgs,
  ) => Promise<SessionAutomationDraft>;
  const enable = enableMutation as unknown as (args: EnableAutomationArgs) => Promise<null>;

  const [saved, setSaved] = useState<SessionAutomationDraft>(initial);
  const [mode, setMode] = useState<AutomationMode>(() => savedAutomationMode(initial));
  const [prompt, setPrompt] = useState(initial.prompt);
  const [modelId, setModelId] = useState<Id<'integrations'> | null>(initial.modelId);
  const [toolIds, setToolIds] = useState<Id<'integrations'>[]>(
    initial.reviewedIssue === true ? [] : initial.toolIds,
  );
  const [reviewedConnectionId, setReviewedConnectionId] = useState<Id<'integrations'> | null>(
    initial.reviewedIssue === true ? (reviewedIssueSavedConnectionIds(initial)[0] ?? null) : null,
  );
  const [confirmedApprovalToken, setConfirmedApprovalToken] = useState<string | null>(null);
  const [pending, setPending] = useState<'save' | 'enable' | 'pause' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remoteChanged = overview.draft.revision > saved.revision;
  const savedMode = savedAutomationMode(saved);
  const modeChanged = mode !== savedMode;
  const reviewedConnectionIds: Id<'integrations'>[] =
    reviewedConnectionId === null ? [] : [reviewedConnectionId];
  const reviewedReady = reviewedIssueSelectionReady(
    reviewedConnectionIds,
    integrations.connections,
  );
  const promptDraftReady = automationDraftReady(prompt, modelId, toolIds, integrations.connections);
  const promptReady = prompt.trim().length > 0;
  const dirty =
    mode === 'reviewed'
      ? modeChanged || reviewedIssueDraftDirty(reviewedConnectionIds, saved)
      : modeChanged ||
        prompt !== saved.prompt ||
        modelId !== saved.modelId ||
        !sameIdSet(toolIds, saved.toolIds);
  const saveReady = mode === 'reviewed' ? reviewedReady : promptReady;
  const activeSame = overview.activeRevision !== null && overview.activeRevision === saved.revision;
  const activeNeedsAttention = overview.activeRevision !== null && !overview.ready;
  const showEnable = !(activeSame && overview.ready);
  const preview =
    mode === 'reviewed'
      ? reviewedIssuePreviewFor({
          draft: saved,
          preview: overview.reviewedIssuePreview ?? null,
          connectionIds: reviewedConnectionIds,
          observedRevision: overview.draft.revision,
          dirty,
          remoteChanged,
          connections: integrations.connections,
        })
      : null;
  const approvalConfirmed = preview !== null && confirmedApprovalToken === preview.approvalToken;
  const canEnable =
    overview.configured &&
    !pending &&
    !dirty &&
    !remoteChanged &&
    (mode === 'reviewed' ? preview !== null && approvalConfirmed : promptDraftReady || activeSame);

  function markEdited() {
    setConfirmedApprovalToken(null);
    setError(null);
  }

  function describeFailure(failure: unknown): string {
    const problem = toPortalError(failure);
    switch (problem.code) {
      case 'workspace_changed':
        return 'Workspace changed. Nothing was written.';
      case 'workflow_conflict':
        return mode === 'reviewed'
          ? 'The saved revision or its approval changed. Reload it and approve again.'
          : 'Newer draft exists. Reload first.';
      case 'workflow_connections_required':
        return mode === 'reviewed'
          ? 'Select one operator-approved issue connection from this workspace.'
          : 'Select a connected connection.';
      case 'workflow_not_configured':
        return 'Operator setup required.';
      case 'invalid_workflow':
        return mode === 'reviewed'
          ? 'Choose one approved issue connection and no model.'
          : 'Check the prompt and MCP connections.';
      default:
        return problem.message;
    }
  }

  async function saveDraft() {
    if (!dirty || pending || remoteChanged || !saveReady) return;
    setPending('save');
    setError(null);
    setConfirmedApprovalToken(null);
    try {
      const args: SaveAutomationArgs = {
        expectedOrgId,
        revision: saved.revision,
        prompt: mode === 'reviewed' ? '' : prompt,
        modelId: mode === 'reviewed' ? null : modelId,
        toolIds: mode === 'reviewed' ? [] : toolIds,
        reviewedIssue: mode === 'reviewed',
        connectionIds: mode === 'reviewed' ? reviewedConnectionIds : [],
      };
      const next = (await save(args)) as SessionAutomationDraft;
      const applied: SessionAutomationDraft = {
        ...next,
        reviewedIssue: next.reviewedIssue ?? args.reviewedIssue,
        connectionIds: next.connectionIds ?? args.connectionIds,
      };
      setSaved(applied);
      setPrompt(applied.prompt);
      setModelId(applied.modelId);
      setToolIds(applied.reviewedIssue === true ? [] : applied.toolIds);
      setReviewedConnectionId(
        applied.reviewedIssue === true
          ? (reviewedIssueSavedConnectionIds(applied)[0] ?? null)
          : reviewedConnectionId,
      );
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setPending(null);
    }
  }

  async function enableRevision() {
    if (!canEnable) return;
    const approvalToken = mode === 'reviewed' ? preview?.approvalToken : undefined;
    if (mode === 'reviewed' && !approvalToken) return;
    setPending('enable');
    setError(null);
    try {
      const args: EnableAutomationArgs = {
        expectedOrgId,
        revision: saved.revision,
        expectedActiveRevision: overview.activeRevision,
      };
      if (approvalToken) args.approvalToken = approvalToken;
      await enable(args);
      setConfirmedApprovalToken(null);
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setPending(null);
    }
  }

  async function pauseAutomation() {
    if (pending || overview.activeRevision === null) return;
    setPending('pause');
    setError(null);
    try {
      await pause({
        expectedOrgId,
        expectedActiveRevision: overview.activeRevision,
      });
      setConfirmedApprovalToken(null);
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setPending(null);
    }
  }

  function reload() {
    setSaved(overview.draft);
    setPrompt(overview.draft.prompt);
    setModelId(overview.draft.modelId);
    setToolIds(overview.draft.reviewedIssue === true ? [] : overview.draft.toolIds);
    setMode(savedAutomationMode(overview.draft));
    setReviewedConnectionId(
      overview.draft.reviewedIssue === true
        ? (reviewedIssueSavedConnectionIds(overview.draft)[0] ?? null)
        : null,
    );
    setConfirmedApprovalToken(null);
    setError(null);
  }

  const status = pending
    ? pending === 'save'
      ? 'Saving…'
      : pending === 'enable'
        ? 'Enabling…'
        : 'Pausing…'
    : remoteChanged
      ? 'Newer draft saved'
      : dirty
        ? 'Unsaved changes'
        : savedMode === 'reviewed' && saved.revision > 0
          ? showEnable
            ? 'Reviewed action saved · approval required'
            : 'Reviewed action enabled'
          : saved.revision > 0
            ? 'Draft saved'
            : 'Not saved yet';

  const activation = activeSame
    ? overview.ready
      ? { label: `Enabled · revision ${saved.revision}`, variant: 'success' as const }
      : { label: 'Needs attention', variant: 'warning' as const }
    : overview.activeRevision === null
      ? { label: 'Off', variant: 'outline' as const }
      : overview.ready
        ? { label: `Revision ${overview.activeRevision} active`, variant: 'outline' as const }
        : {
            label: `Revision ${overview.activeRevision} needs attention`,
            variant: 'warning' as const,
          };

  const readinessMessage = !overview.configured
    ? null
    : mode === 'reviewed'
      ? !reviewedReady
        ? 'Choose exactly one connected MCP connection.'
        : savedMode !== 'reviewed'
          ? 'Save the reviewed action to generate its exact preview.'
          : !dirty && !remoteChanged && preview === null
            ? 'Exact approval preview isn’t available for this connector. The operator must pin its issue action, or choose another reviewed connector.'
            : null
      : activeSame && !overview.ready
        ? 'A connection changed. Re-enable to resume.'
        : activeNeedsAttention
          ? 'A connection changed. Enable a saved revision.'
          : !promptDraftReady
            ? 'Choose a connected AI provider.'
            : null;

  return (
    <div className="space-y-5">
      {remoteChanged ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 p-3">
          <p role="status" className="text-sm">
            A newer draft was saved. Reloading discards unsaved changes.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending !== null}
            onClick={reload}
          >
            Reload saved draft
          </Button>
        </div>
      ) : error ? (
        <ErrorNotice title="Couldn’t update the automation" description={error} />
      ) : null}

      <form
        className="space-y-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void saveDraft();
        }}
      >
        <FixedTrigger />

        <AutomationModePicker
          mode={mode}
          disabled={pending !== null}
          onChange={(next) => {
            setMode(next);
            markEdited();
          }}
        />

        {mode === 'prompt' ? (
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
            <Card className="gap-4">
              <CardHeader className="gap-2">
                <h2 id="automation-prompt-heading" className="font-serif text-xl font-semibold">
                  Prompt
                </h2>
                <CardDescription id="automation-prompt-description">
                  The model sees captions and narration, not screenshots or audio.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Label htmlFor="automation-prompt" className="sr-only">
                  Automation prompt
                </Label>
                <Textarea
                  id="automation-prompt"
                  value={prompt}
                  rows={9}
                  maxLength={MAX_AUTOMATION_PROMPT}
                  disabled={pending !== null}
                  onChange={(event) => {
                    setPrompt(event.target.value);
                    markEdited();
                  }}
                  aria-labelledby="automation-prompt-heading"
                  aria-describedby="automation-prompt-description"
                  placeholder="Describe what the AI should produce from each processed session."
                />
                {!promptReady ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Enter a prompt before saving this automation.
                  </p>
                ) : null}
              </CardContent>
            </Card>

            <div className="grid min-w-0 gap-5">
              <AiConnectionPicker
                connections={integrations.connections}
                providers={integrations.providers}
                modelId={modelId}
                disabled={pending !== null}
                onChange={(id) => {
                  setModelId(id);
                  markEdited();
                }}
              />
              <McpToolList
                connections={integrations.connections}
                providers={integrations.providers}
                toolIds={toolIds}
                disabled={pending !== null}
                onChange={(ids) => {
                  setToolIds(ids);
                  markEdited();
                }}
              />
            </div>
          </div>
        ) : (
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,1fr)]">
            <ReviewedIssueFlowchart />
            <ReviewedIssueConnector
              connections={integrations.connections}
              providers={integrations.providers}
              connectionId={reviewedConnectionId}
              disabled={pending !== null}
              onChange={(id) => {
                setReviewedConnectionId(id);
                markEdited();
              }}
            />
          </div>
        )}

        <Card className="gap-4">
          <CardHeader className="gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-serif text-xl font-semibold">Activation</h2>
              <Badge variant={activation.variant} className="font-normal">
                {activation.label}
              </Badge>
            </div>
            <CardDescription>
              {mode === 'reviewed'
                ? 'Saving a reviewed action doesn’t change what runs. Approve its exact preview and enable it when ready.'
                : 'Saving a draft doesn’t change what runs. Enable it when you’re ready.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!overview.configured ? (
              <Alert variant="warning">
                <AlertTitle>Automations aren’t configured</AlertTitle>
                <AlertDescription>Operator setup required to enable automations.</AlertDescription>
              </Alert>
            ) : null}

            {readinessMessage ? (
              <p role="status" className="text-sm text-muted-foreground">
                {readinessMessage}
              </p>
            ) : null}

            {overview.rateLimited ? (
              <p className="text-sm text-muted-foreground">Hourly run limit reached.</p>
            ) : null}

            {mode === 'reviewed' && showEnable && preview ? (
              <ReviewedIssueApproval
                preview={preview}
                revision={saved.revision}
                confirmed={approvalConfirmed}
                disabled={pending !== null}
                onConfirm={(checked) =>
                  setConfirmedApprovalToken(checked ? preview.approvalToken : null)
                }
              />
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                disabled={!dirty || !saveReady || pending !== null || remoteChanged}
              >
                <Save aria-hidden="true" />
                {mode === 'reviewed' ? 'Save reviewed action' : 'Save draft'}
              </Button>
              {showEnable ? (
                <Button type="button" disabled={!canEnable} onClick={() => void enableRevision()}>
                  <Play aria-hidden="true" />
                  {activeSame
                    ? mode === 'reviewed'
                      ? 'Re-approve & enable saved revision'
                      : 'Re-enable saved revision'
                    : overview.activeRevision === null
                      ? mode === 'reviewed'
                        ? 'Approve & enable reviewed action'
                        : 'Enable automation'
                      : mode === 'reviewed'
                        ? 'Approve & enable saved revision'
                        : 'Enable saved revision'}
                </Button>
              ) : null}
              {overview.activeRevision !== null ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending !== null}
                  onClick={() => void pauseAutomation()}
                >
                  <Pause aria-hidden="true" />
                  Pause
                </Button>
              ) : null}
              <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
                {status}
              </p>
            </div>

            {dirty && !remoteChanged ? (
              <p className="text-xs text-muted-foreground">
                {mode === 'reviewed'
                  ? 'Save the reviewed action first; its exact preview appears after saving.'
                  : 'Save the draft first.'}
              </p>
            ) : null}
            {overview.activeRevision !== null && !activeSame ? (
              <p className="text-xs text-muted-foreground">
                Revision {overview.activeRevision} stays active.
              </p>
            ) : null}
          </CardContent>
        </Card>
      </form>

      <RecentRuns runs={overview.runs} />
    </div>
  );
}

function AutomationData({
  expectedOrgId,
  onRetry,
}: {
  expectedOrgId: string;
  onRetry: () => void;
}) {
  const automation = useQuery_experimental({
    query: api.sessionAutomation.overview,
    args: { expectedOrgId },
  });
  const integrations = useQuery_experimental({
    query: api.integrations.overview,
    args: { expectedOrgId },
  });

  if (automation.status === 'error' || integrations.status === 'error') {
    const error = toPortalError(
      automation.status === 'error'
        ? automation.error
        : integrations.status === 'error'
          ? integrations.error
          : null,
    );
    return error.code === 'workspace_changed' ? (
      <WorkspaceSwitching />
    ) : (
      <ErrorNotice
        title="Couldn’t load automations"
        description={
          error.code === 'forbidden'
            ? 'Only workspace owners and admins can manage automations.'
            : error.message
        }
        onRetry={onRetry}
      />
    );
  }

  if (automation.status === 'pending' || integrations.status === 'pending') {
    return (
      <div role="status" aria-busy="true" aria-live="polite" className="space-y-4">
        <span className="sr-only">Loading automations</span>
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-12 rounded-xl" />
      </div>
    );
  }

  if (!automation.data || !integrations.data) return <WorkspaceSwitching />;

  return (
    <AutomationEditor
      expectedOrgId={expectedOrgId}
      initial={automation.data.draft}
      overview={automation.data}
      integrations={integrations.data}
    />
  );
}

export function WorkflowsPage({
  expectedOrgId,
  workspaceName,
  isAdmin,
}: {
  expectedOrgId: string;
  workspaceName: string;
  isAdmin: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow={workspaceName}
        title="Automations"
        description="Run a prompt or create one reviewed issue after each processed recording."
        actions={
          isAdmin ? (
            <Button variant="outline" asChild>
              <Link to="/integrations">
                <Plug aria-hidden="true" /> Manage integrations
              </Link>
            </Button>
          ) : undefined
        }
      />
      {isAdmin ? (
        <AutomationData
          key={`${expectedOrgId}-${attempt}`}
          expectedOrgId={expectedOrgId}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      ) : (
        <StatePanel
          icon={LockKeyhole}
          title="Automations are admin-only"
          description="Ask an owner or admin for access."
        />
      )}
    </div>
  );
}
