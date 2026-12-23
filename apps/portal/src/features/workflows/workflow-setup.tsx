import { Link } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

import { Label } from '@/components/ui/label';
import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import { cn } from '@/lib/utils';
import {
  aiConnectionChoices,
  connectionChoiceText,
  defaultModelForConnection,
  isConnected,
  MAX_ALLOWED_MCP_CONNECTIONS,
  mcpConnectionChoices,
  modelChoicesForConnection,
} from './automation-model';
import type { ConnectionChoice, ModelChoice } from './automation-model';

export const SELECT_CLASS =
  'h-9 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive aria-invalid:ring-destructive/20';

function ProviderSelect({
  id,
  label,
  choices,
  value,
  optional,
  unavailableLabel,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  choices: readonly ConnectionChoice[];
  value: Id<'integrations'> | null;
  optional?: boolean;
  unavailableLabel: string | null;
  disabled: boolean;
  onChange: (id: Id<'integrations'> | null) => void;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value ?? ''}
        disabled={disabled || choices.length === 0}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next === '' ? null : (next as Id<'integrations'>));
        }}
        className={cn(SELECT_CLASS, optional && 'bg-muted/40')}
      >
        {optional ? (
          <option value="">Off</option>
        ) : value === null && choices.length > 0 ? (
          <option value="" disabled>
            Choose a provider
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
    </div>
  );
}

function ModelSelect({
  id,
  label,
  options,
  value,
  placeholder,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  options: readonly ModelChoice[];
  value: string | null;
  placeholder: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const current = value ?? '';
  const hasCurrent = current !== '' && options.some((option) => option.value === current);
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={current}
        disabled={disabled || options.length === 0}
        onChange={(event) => onChange(event.target.value)}
        className={SELECT_CLASS}
      >
        {!hasCurrent ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ModelsAndToolsFields({
  modelId,
  model,
  onModelChange,
  onModelSelect,
  judgeModelId,
  judgeModel,
  onJudgeChange,
  onJudgeModelSelect,
  connections,
  providers,
  connectionIds,
  onConnectionIdsChange,
  disabled,
  idPrefix = 'workflow',
}: {
  modelId: Id<'integrations'> | null;
  model: string | null;
  onModelChange: (id: Id<'integrations'> | null, model: string | null) => void;
  onModelSelect: (model: string) => void;
  judgeModelId: Id<'integrations'> | null;
  judgeModel: string | null;
  onJudgeChange: (id: Id<'integrations'> | null, model: string | null) => void;
  onJudgeModelSelect: (model: string) => void;
  connections: readonly IntegrationConnection[];
  providers: readonly IntegrationProvider[];
  connectionIds: readonly Id<'integrations'>[];
  onConnectionIdsChange: (ids: Id<'integrations'>[]) => void;
  disabled: boolean;
  idPrefix?: string;
}) {
  const baseId = useId();
  const authoringProviderId = `${idPrefix}-authoring-provider-${baseId}`;
  const authoringModelId = `${idPrefix}-authoring-model-${baseId}`;
  const runtimeProviderId = `${idPrefix}-runtime-provider-${baseId}`;
  const runtimeModelId = `${idPrefix}-runtime-model-${baseId}`;
  const runtimePanelId = `${idPrefix}-runtime-panel-${baseId}`;
  const modelChoices = aiConnectionChoices(connections, providers);
  const mcp = mcpConnectionChoices(connections, providers);
  const limitReached = connectionIds.length >= MAX_ALLOWED_MCP_CONNECTIONS;
  const runtimeConfigured = judgeModelId !== null;
  const [runtimeOpen, setRuntimeOpen] = useState(runtimeConfigured);
  const authoringConnection =
    (modelId ? connections.find((connection) => connection._id === modelId) : null) ?? null;
  const runtimeConnection =
    (judgeModelId ? connections.find((connection) => connection._id === judgeModelId) : null) ??
    null;
  const authoringModels = authoringConnection
    ? modelChoicesForConnection(providers, authoringConnection, model)
    : [];
  const runtimeModels = runtimeConnection
    ? modelChoicesForConnection(providers, runtimeConnection, judgeModel)
    : [];

  useEffect(() => {
    if (runtimeConfigured) setRuntimeOpen(true);
  }, [runtimeConfigured]);

  function savedLabel(id: Id<'integrations'> | null): string | null {
    if (id === null || modelChoices.some((choice) => choice.connection._id === id)) {
      return null;
    }
    return connections.find((connection) => connection._id === id)?.label ?? 'Saved model';
  }

  function defaultModelFor(id: Id<'integrations'> | null): string | null {
    if (id === null) return null;
    const connection = connections.find((candidate) => candidate._id === id);
    return connection ? defaultModelForConnection(providers, connection) : null;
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
      {modelChoices.length === 0 &&
      savedLabel(modelId) === null &&
      savedLabel(judgeModelId) === null ? (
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
        <div className="@container space-y-4">
          <div className="space-y-2.5">
            <div className="space-y-1">
              <h3 className="text-sm font-medium">Generation</h3>
              <p className="text-xs leading-5 text-muted-foreground">
                Drafts the plan from your prompt and tool metadata, not recordings.
              </p>
            </div>
            <div className="grid gap-3 @lg:grid-cols-2">
              <ProviderSelect
                id={authoringProviderId}
                label="Provider"
                choices={modelChoices}
                value={modelId}
                unavailableLabel={savedLabel(modelId)}
                disabled={disabled}
                onChange={(id) => onModelChange(id, defaultModelFor(id))}
              />
              <ModelSelect
                id={authoringModelId}
                label="Model"
                options={authoringModels}
                value={model}
                placeholder={modelId === null ? 'Choose a provider first' : 'Choose a model'}
                disabled={disabled || modelId === null}
                onChange={onModelSelect}
              />
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-muted/20">
            <button
              type="button"
              aria-expanded={runtimeOpen}
              aria-controls={runtimePanelId}
              onClick={() => setRuntimeOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="min-w-0 text-sm font-medium">
                Runtime analysis{' '}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                {runtimeConfigured ? 'On' : 'Off'}
                <ChevronDown
                  aria-hidden="true"
                  className={cn('size-4 transition-transform', runtimeOpen && 'rotate-180')}
                />
              </span>
            </button>
            <div
              id={runtimePanelId}
              hidden={!runtimeOpen}
              className="space-y-3 border-t border-border/70 px-3 py-3"
            >
              <p className="text-xs leading-5 text-muted-foreground">
                Judges and agents use this model to analyze recordings or include screenshots. Off
                keeps runs deterministic.
              </p>
              <div className="@container">
                <div className="grid gap-3 @lg:grid-cols-2">
                  <ProviderSelect
                    id={runtimeProviderId}
                    label="Runtime provider"
                    choices={modelChoices}
                    value={judgeModelId}
                    optional
                    unavailableLabel={savedLabel(judgeModelId)}
                    disabled={disabled}
                    onChange={(id) => onJudgeChange(id, defaultModelFor(id))}
                  />
                  <ModelSelect
                    id={runtimeModelId}
                    label="Runtime model"
                    options={runtimeModels}
                    value={judgeModel}
                    placeholder={judgeModelId === null ? 'Off' : 'Choose a model'}
                    disabled={disabled || judgeModelId === null}
                    onChange={onJudgeModelSelect}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-sm font-medium">MCP connections</h3>
          <p className="text-xs text-muted-foreground tabular-nums">
            {connectionIds.length} of {MAX_ALLOWED_MCP_CONNECTIONS} selected.
            {limitReached ? ' Remove one to choose another.' : ''}
          </p>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          Only tools allowed by each connection’s permission are offered.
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
            <ul className="divide-y">
              {mcp.map(({ connection, label, detail }) => {
                const checked = connectionIds.includes(connection._id);
                const connected = isConnected(connection);
                const inputDisabled =
                  disabled || (!connected && !checked) || (limitReached && !checked);
                return (
                  <li key={connection._id}>
                    <label
                      className={cn(
                        'flex min-w-0 items-start gap-2.5 py-2',
                        inputDisabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={inputDisabled}
                        onChange={() => toggleConnection(connection)}
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium">{label}</span>
                        {connected ? (
                          detail ? (
                            <span className="block text-xs text-muted-foreground">{detail}</span>
                          ) : null
                        ) : (
                          <span className="block text-xs text-muted-foreground">
                            Reconnect to use
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        )}
      </div>
    </div>
  );
}
