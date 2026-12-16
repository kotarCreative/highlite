import { Link } from '@tanstack/react-router';
import { ChevronDown, Workflow } from 'lucide-react';
import { useId } from 'react';

import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import { cn } from '@/lib/utils';
import {
  aiConnectionChoices,
  connectionChoiceText,
  isConnected,
  MAX_ALLOWED_MCP_CONNECTIONS,
  MAX_AUTOMATION_PROMPT,
  mcpConnectionChoices,
} from './automation-model';
import type { ConnectionChoice } from './automation-model';

export const SELECT_CLASS =
  'h-9 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60';

function ModelSelect({
  id,
  label,
  description,
  choices,
  value,
  optional,
  unavailableLabel,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  choices: readonly ConnectionChoice[];
  value: Id<'integrations'> | null;
  optional?: boolean;
  unavailableLabel: string | null;
  disabled: boolean;
  onChange: (id: Id<'integrations'> | null) => void;
}) {
  const descriptionId = `${id}-description`;
  const empty = choices.length === 0 && unavailableLabel === null;

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>
        {label}
        {optional ? <span className="font-normal text-muted-foreground"> (optional)</span> : null}
      </Label>
      {empty ? (
        <p className="text-sm text-muted-foreground">
          No connected model.{' '}
          <Link
            to="/integrations"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Connect a provider
          </Link>
          .
        </p>
      ) : (
        <select
          id={id}
          value={value ?? ''}
          disabled={disabled || choices.length === 0}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next === '' ? null : (next as Id<'integrations'>));
          }}
          aria-describedby={descriptionId}
          className={cn(SELECT_CLASS, optional && 'bg-muted/40')}
        >
          {optional ? (
            <option value="">Off</option>
          ) : value === null && choices.length > 0 ? (
            <option value="" disabled>
              Choose a model
            </option>
          ) : null}
          {unavailableLabel !== null && value !== null ? (
            <option value={value} disabled>
              {unavailableLabel} — reconnect required
            </option>
          ) : null}
          {choices.map((choice) => (
            <option key={choice.connection._id} value={choice.connection._id}>
              {connectionChoiceText(choice)}
            </option>
          ))}
        </select>
      )}
      <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

export function ModelsAndToolsFields({
  modelId,
  onModelChange,
  judgeModelId,
  onJudgeChange,
  connections,
  providers,
  connectionIds,
  onConnectionIdsChange,
  disabled,
  idPrefix = 'workflow',
}: {
  modelId: Id<'integrations'> | null;
  onModelChange: (id: Id<'integrations'> | null) => void;
  judgeModelId: Id<'integrations'> | null;
  onJudgeChange: (id: Id<'integrations'> | null) => void;
  connections: readonly IntegrationConnection[];
  providers: readonly IntegrationProvider[];
  connectionIds: readonly Id<'integrations'>[];
  onConnectionIdsChange: (ids: Id<'integrations'>[]) => void;
  disabled: boolean;
  idPrefix?: string;
}) {
  const baseId = useId();
  const authoringId = `${idPrefix}-authoring-model-${baseId}`;
  const runtimeId = `${idPrefix}-runtime-model-${baseId}`;
  const modelChoices = aiConnectionChoices(connections, providers);
  const mcp = mcpConnectionChoices(connections, providers);
  const limitReached = connectionIds.length >= MAX_ALLOWED_MCP_CONNECTIONS;

  function savedLabel(id: Id<'integrations'> | null): string | null {
    if (id === null || modelChoices.some((choice) => choice.connection._id === id)) {
      return null;
    }
    return connections.find((connection) => connection._id === id)?.label ?? 'Saved model';
  }

  function toggleConnection(connection: IntegrationConnection) {
    if (connectionIds.includes(connection._id)) {
      onConnectionIdsChange(connectionIds.filter((id) => id !== connection._id));
      return;
    }
    if (limitReached) return;
    onConnectionIdsChange([...connectionIds, connection._id]);
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <ModelSelect
          id={authoringId}
          label="Generate with"
          description="Drafts the plan once. Runtime judgment is a separate choice."
          choices={modelChoices}
          value={modelId}
          unavailableLabel={savedLabel(modelId)}
          disabled={disabled}
          onChange={onModelChange}
        />
        {modelChoices.length > 0 || savedLabel(judgeModelId) !== null ? (
          <ModelSelect
            id={runtimeId}
            label="Runtime model"
            description="Off keeps the plan deterministic. Choose a model when the prompt should analyze the recording or include screenshots; judgment and agent steps use it."
            choices={modelChoices}
            value={judgeModelId}
            optional
            unavailableLabel={savedLabel(judgeModelId)}
            disabled={disabled}
            onChange={onJudgeChange}
          />
        ) : null}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">MCP connections</h3>
        <p className="text-xs leading-5 text-muted-foreground">
          Choose the servers the plan may call. Only tools allowed by each server’s configured
          permission are offered.
        </p>
        {mcp.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No MCP connections yet.{' '}
            <Link
              to="/integrations"
              className="font-medium text-foreground underline underline-offset-4"
            >
              Add a connection
            </Link>
            .
          </p>
        ) : (
          <fieldset disabled={disabled}>
            <legend className="sr-only">Allowed MCP connections</legend>
            <ul className="divide-y rounded-lg border">
              {mcp.map(({ connection, label, detail }) => {
                const checked = connectionIds.includes(connection._id);
                const connected = isConnected(connection);
                const inputDisabled = disabled || (!connected && !checked);
                return (
                  <li key={connection._id}>
                    <label
                      className={cn(
                        'flex items-center gap-2.5 px-3 py-2',
                        inputDisabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={inputDisabled}
                        onChange={() => toggleConnection(connection)}
                        className="size-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
                      {connected ? (
                        detail ? (
                          <span className="shrink-0 text-xs text-muted-foreground">{detail}</span>
                        ) : null
                      ) : (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          Reconnect to use
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}
        <p className="text-xs text-muted-foreground">
          {connectionIds.length} of {MAX_ALLOWED_MCP_CONNECTIONS} selected.
          {limitReached ? ' Remove one to choose another.' : ''}
        </p>
      </div>
    </div>
  );
}

export function WorkflowSetupPanel({
  open,
  onOpenChange,
  prompt,
  onPromptChange,
  modelId,
  onModelChange,
  judgeModelId,
  onJudgeChange,
  connections,
  providers,
  connectionIds,
  onConnectionIdsChange,
  disabled,
  summary,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prompt: string;
  onPromptChange: (value: string) => void;
  modelId: Id<'integrations'> | null;
  onModelChange: (id: Id<'integrations'> | null) => void;
  judgeModelId: Id<'integrations'> | null;
  onJudgeChange: (id: Id<'integrations'> | null) => void;
  connections: readonly IntegrationConnection[];
  providers: readonly IntegrationProvider[];
  connectionIds: readonly Id<'integrations'>[];
  onConnectionIdsChange: (ids: Id<'integrations'>[]) => void;
  disabled: boolean;
  summary: string;
}) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="workflow-setup-panel"
        onClick={() => onOpenChange(!open)}
        className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border bg-background text-foreground">
            <Workflow aria-hidden="true" className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block font-serif text-lg font-semibold">Workflow setup</span>
            <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{summary}</span>
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'mt-1 size-4 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>

      <div id="workflow-setup-panel" hidden={!open}>
        <div className="space-y-2 border-t px-4 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Label htmlFor="automation-prompt">Workflow prompt</Label>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {prompt.length} / {MAX_AUTOMATION_PROMPT}
            </span>
          </div>
          <Textarea
            id="automation-prompt"
            value={prompt}
            rows={4}
            maxLength={MAX_AUTOMATION_PROMPT}
            disabled={disabled}
            onChange={(event) => onPromptChange(event.target.value)}
            aria-describedby="automation-prompt-description"
            placeholder="When a recording shows a repeated problem, look up any existing report and create a new one only if none is found."
          />
          <p id="automation-prompt-description" className="text-xs leading-5 text-muted-foreground">
            Describe what the plan should do. The model sees this prompt and the selected tool
            metadata, not the recording.
          </p>
        </div>

        <div className="border-t px-4 py-4">
          <ModelsAndToolsFields
            modelId={modelId}
            onModelChange={onModelChange}
            judgeModelId={judgeModelId}
            onJudgeChange={onJudgeChange}
            connections={connections}
            providers={providers}
            connectionIds={connectionIds}
            onConnectionIdsChange={onConnectionIdsChange}
            disabled={disabled}
          />
        </div>
      </div>
    </div>
  );
}
