import { Link } from '@tanstack/react-router';
import { ChevronDown, Settings2, Workflow } from 'lucide-react';
import { useId } from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import { cn } from '@/lib/utils';
import {
  aiConnectionChoices,
  connectionChoiceText,
  defaultModelForConnection,
  isConnected,
  MAX_ALLOWED_MCP_CONNECTIONS,
  MAX_AUTOMATION_PROMPT,
  mcpConnectionChoices,
  modelChoicesForConnection,
} from './automation-model';
import type { ConnectionChoice, ModelChoice } from './automation-model';
import type { SiteOption } from './types';
import { MAX_AUTOMATION_NAME } from './workflow-wizard';

export const SELECT_CLASS =
  'h-9 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60';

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
        className={cn(SELECT_CLASS)}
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
  const modelChoices = aiConnectionChoices(connections, providers);
  const mcp = mcpConnectionChoices(connections, providers);
  const limitReached = connectionIds.length >= MAX_ALLOWED_MCP_CONNECTIONS;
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
        <div className="@container">
          <div className="grid gap-5 @lg:grid-cols-2 @lg:gap-y-3">
            <div className="grid min-w-0 gap-3 @lg:row-span-3 @lg:grid-rows-subgrid">
              <div className="space-y-1">
                <h3 className="text-sm font-medium">Generate with</h3>
                <p className="text-xs leading-5 text-muted-foreground">
                  Drafts the plan once. Runtime judgment is a separate choice.
                </p>
              </div>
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
            <div className="grid min-w-0 gap-3 @lg:row-span-3 @lg:grid-rows-subgrid">
              <div className="space-y-1">
                <h3 className="text-sm font-medium">
                  Runtime model
                  <span className="font-normal text-muted-foreground"> (optional)</span>
                </h3>
                <p className="text-xs leading-5 text-muted-foreground">
                  Off keeps the plan deterministic. Choose a provider and model when the prompt
                  should analyze the recording or include screenshots; judgment and agent steps use
                  it.
                </p>
              </div>
              <ProviderSelect
                id={runtimeProviderId}
                label="Provider"
                choices={modelChoices}
                value={judgeModelId}
                optional
                unavailableLabel={savedLabel(judgeModelId)}
                disabled={disabled}
                onChange={(id) => onJudgeChange(id, defaultModelFor(id))}
              />
              <ModelSelect
                id={runtimeModelId}
                label="Model"
                options={runtimeModels}
                value={judgeModel}
                placeholder={judgeModelId === null ? 'Off' : 'Choose a model'}
                disabled={disabled || judgeModelId === null}
                onChange={onJudgeModelSelect}
              />
            </div>
          </div>
        </div>
      )}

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
            <ul className="divide-y">
              {mcp.map(({ connection, label, detail }) => {
                const checked = connectionIds.includes(connection._id);
                const connected = isConnected(connection);
                const inputDisabled = disabled || (!connected && !checked);
                return (
                  <li key={connection._id}>
                    <label
                      className={cn(
                        'flex items-center gap-2.5 py-2',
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
  summary,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prompt: string;
  onPromptChange: (value: string) => void;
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
            model={model}
            onModelChange={onModelChange}
            onModelSelect={onModelSelect}
            judgeModelId={judgeModelId}
            judgeModel={judgeModel}
            onJudgeChange={onJudgeChange}
            onJudgeModelSelect={onJudgeModelSelect}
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

export type WorkflowDesignerSettingsProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  showErrors: boolean;
  name: string;
  onNameChange: (value: string) => void;
  nameError: string | null;
  embedId: Id<'embeds'> | null;
  onEmbedIdChange: (id: Id<'embeds'> | null) => void;
  sites: readonly SiteOption[];
  siteError: string | null;
  siteMissing: boolean;
  toolsError: string | null;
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
  summary: string;
};

/**
 * Accessible automation settings shared by the conversational designer:
 * name/site validation plus the existing model, runtime model, and MCP choices.
 */
export function WorkflowDesignerSettings({
  open,
  onOpenChange,
  disabled,
  showErrors,
  name,
  onNameChange,
  nameError,
  embedId,
  onEmbedIdChange,
  sites,
  siteError,
  siteMissing,
  toolsError,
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
  summary,
}: WorkflowDesignerSettingsProps) {
  const baseId = useId();
  const panelId = `${baseId}-settings-panel`;
  const nameId = `${baseId}-automation-name`;
  const nameErrorId = `${nameId}-error`;
  const siteId = `${baseId}-automation-site`;
  const siteHelpId = `${siteId}-help`;
  const siteErrorId = `${siteId}-error`;
  const toolsErrorId = `${baseId}-tools-error`;
  const nameInvalid = showErrors && nameError !== null;
  const siteInvalid = siteMissing || (showErrors && siteError !== null);

  return (
    <section
      aria-label="Workflow settings"
      className="overflow-hidden rounded-xl border bg-card shadow-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
        className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border bg-background text-foreground">
            <Settings2 aria-hidden="true" className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block font-serif text-lg font-semibold">Workflow settings</span>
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

      <div id={panelId} hidden={!open} className="border-t px-4 py-4">
        <div className="@container space-y-5">
          <div className="grid gap-4 @lg:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Label htmlFor={nameId}>Automation name</Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {name.length} / {MAX_AUTOMATION_NAME}
                </span>
              </div>
              <Input
                id={nameId}
                value={name}
                maxLength={MAX_AUTOMATION_NAME}
                disabled={disabled}
                aria-invalid={nameInvalid}
                aria-describedby={nameErrorId}
                onChange={(event) => onNameChange(event.target.value)}
                placeholder="Create a follow-up when a checkout bug repeats"
              />
              <p id={nameErrorId} role="alert" className="min-h-4 text-xs text-destructive">
                {nameInvalid ? nameError : ''}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={siteId}>Assigned site</Label>
              <select
                id={siteId}
                value={embedId ?? ''}
                disabled={disabled}
                aria-invalid={siteInvalid}
                aria-describedby={`${siteHelpId} ${siteErrorId}`}
                className={SELECT_CLASS}
                onChange={(event) => {
                  const next = event.target.value;
                  onEmbedIdChange(next === '' ? null : (next as Id<'embeds'>));
                }}
              >
                <option value="">All sites</option>
                {siteMissing && embedId !== null ? (
                  <option value={embedId} disabled>
                    Site removed — choose another
                  </option>
                ) : null}
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name} — {site.origin}
                  </option>
                ))}
              </select>
              <p id={siteHelpId} className="text-xs leading-5 text-muted-foreground">
                Only processed captures from the assigned site start this automation. All sites
                allows any registered site.
                {sites.length === 0 ? (
                  <>
                    {' '}
                    No sites are registered yet.{' '}
                    <Link
                      to="/admin"
                      className="font-medium text-foreground underline underline-offset-4"
                    >
                      Register a site in Admin → Sites
                    </Link>
                    .
                  </>
                ) : null}
              </p>
              <p id={siteErrorId} role="alert" className="min-h-4 text-xs text-destructive">
                {siteInvalid ? siteError : ''}
              </p>
            </div>
          </div>

          {showErrors && toolsError ? (
            <p
              id={toolsErrorId}
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
            >
              {toolsError}
            </p>
          ) : null}

          <ModelsAndToolsFields
            idPrefix="designer"
            modelId={modelId}
            model={model}
            onModelChange={onModelChange}
            onModelSelect={onModelSelect}
            judgeModelId={judgeModelId}
            judgeModel={judgeModel}
            onJudgeChange={onJudgeChange}
            onJudgeModelSelect={onJudgeModelSelect}
            connections={connections}
            providers={providers}
            connectionIds={connectionIds}
            onConnectionIdsChange={onConnectionIdsChange}
            disabled={disabled}
          />
        </div>
      </div>
    </section>
  );
}
