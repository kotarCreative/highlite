import { LoaderCircle, Save } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toPortalError } from '@/features/backend/errors';
import type {
  IntegrationConfigField,
  IntegrationConnection,
  IntegrationProvider,
} from '@/features/integrations/types';

export type ConnectionSaveInput = {
  label: string;
  config: Record<string, string>;
  secret: Record<string, string>;
};

const SELECT_CLASS =
  'h-9 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60';
const CUSTOM_OPTION = '__custom__';

interface ConnectionFormProps {
  provider: IntegrationProvider;
  connection: IntegrationConnection | null;
  secretStorageConfigured: boolean;
  onSave: (input: ConnectionSaveInput) => Promise<void>;
  onCancel: () => void;
}

function initialConfig(
  provider: IntegrationProvider,
  connection: IntegrationConnection | null,
): Record<string, string> {
  const config: Record<string, string> = {};
  for (const field of provider.configFields) {
    const saved = connection?.config[field.key];
    const legacyPermission =
      field.key === 'permission' &&
      (saved === 'write' || (saved === undefined && connection?.config.allowWrites === 'true'));
    config[field.key] = legacyPermission ? '' : (saved ?? field.defaultValue ?? '');
  }
  return config;
}

function ConfigField({
  field,
  value,
  disabled,
  onChange,
}: {
  field: IntegrationConfigField;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = `integration-${field.key}`;
  const descriptionId = `${id}-help`;
  const offersSuggestions = field.kind === 'text' && field.options.length > 0;
  const [manualEntry, setManualEntry] = useState(false);
  const usesCustomValue =
    offersSuggestions &&
    (manualEntry || (value !== '' && !field.options.some((option) => option.value === value)));

  if (field.kind === 'select' || offersSuggestions) {
    return (
      <div className="space-y-2">
        <Label htmlFor={id}>
          {field.label}
          {field.required ? <span className="text-destructive"> *</span> : null}
        </Label>
        <select
          id={id}
          name={usesCustomValue ? undefined : field.key}
          value={usesCustomValue ? CUSTOM_OPTION : value}
          onChange={(event) => {
            const selected = event.target.value;
            const isCustom = offersSuggestions && selected === CUSTOM_OPTION;
            setManualEntry(isCustom);
            onChange(isCustom ? '' : selected);
          }}
          disabled={disabled}
          className={SELECT_CLASS}
          aria-describedby={field.help ? descriptionId : undefined}
        >
          {offersSuggestions ? (
            <option value="">Use provider default</option>
          ) : value === '' ? (
            <option value="">Choose…</option>
          ) : null}
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
          {offersSuggestions ? (
            <option value={CUSTOM_OPTION}>Enter a custom model ID</option>
          ) : null}
        </select>
        {usesCustomValue ? (
          <div className="space-y-2">
            <Label htmlFor={`${id}-custom`}>Custom model ID</Label>
            <Input
              id={`${id}-custom`}
              name={field.key}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              placeholder={field.placeholder ?? undefined}
              disabled={disabled}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={field.help ? descriptionId : undefined}
            />
          </div>
        ) : null}
        {field.help ? (
          <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
            {field.help}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {field.label}
        {field.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      <Input
        id={id}
        name={field.key}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={field.placeholder ?? undefined}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        aria-describedby={field.help ? descriptionId : undefined}
      />
      {field.help ? (
        <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
          {field.help}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Create or edit one provider connection.
 *
 * The credential input is write-only. It starts empty even when editing and is
 * never populated from the saved connection. Editing settings without typing a
 * new credential keeps the existing one; a separate rotate action is available
 * from the connection card.
 */
export function ConnectionForm({
  provider,
  connection,
  secretStorageConfigured,
  onSave,
  onCancel,
}: ConnectionFormProps) {
  const isEdit = connection !== null;
  const isMcp = provider.capabilities.includes('tools.mcp');
  const [label, setLabel] = useState(connection?.label ?? provider.name);
  const [config, setConfig] = useState(() => initialConfig(provider, connection));
  const [secret, setSecret] = useState<Record<string, string>>(() =>
    Object.fromEntries(provider.secretFields.map((field) => [field.key, ''])),
  );
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  function updateConfig(key: string, value: string) {
    setConfig((current) => ({ ...current, [key]: value }));
    setError(null);
  }

  function updateSecret(key: string, value: string) {
    setSecret((current) => ({ ...current, [key]: value }));
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const nextErrors: Record<string, string> = {};
    if (provider.allowCustomLabel !== false && !label.trim()) {
      nextErrors.label = 'Enter a name for this connection.';
    }
    for (const field of provider.configFields) {
      if (field.key === 'permission' && isMcp && !config[field.key]) {
        nextErrors[field.key] = 'Choose Read-only or Full access.';
      } else if (field.required && !config[field.key]?.trim()) {
        nextErrors[field.key] = `${field.label} is required.`;
      }
    }

    const submittedSecret: Record<string, string> = {};
    for (const field of provider.secretFields) {
      const value = secret[field.key]?.trim() ?? '';
      if (value.length > 0) {
        submittedSecret[field.key] = value;
      } else if (!isEdit) {
        nextErrors[field.key] = `${field.label} is required.`;
      }
    }

    setFieldErrors(nextErrors);
    setError(null);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    setPending(true);
    try {
      await onSave({
        label: label.trim(),
        config: Object.fromEntries(
          Object.entries(config).map(([key, value]) => [key, value.trim()]),
        ),
        secret: submittedSecret,
      });
    } catch (caught) {
      const mapped = toPortalError(caught);
      setError(
        mapped.code === 'workspace_changed'
          ? 'Workspace changed. Nothing was saved.'
          : mapped.message,
      );
      setPending(false);
    }
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit} noValidate>
      {provider.allowCustomLabel !== false ? (
        <div className="space-y-2">
          <Label htmlFor="integration-label">
            Connection name<span className="text-destructive"> *</span>
          </Label>
          <Input
            id="integration-label"
            value={label}
            onChange={(event) => {
              setLabel(event.target.value);
              setError(null);
            }}
            placeholder={provider.name}
            autoComplete="off"
            disabled={pending}
            aria-invalid={fieldErrors.label ? true : undefined}
            aria-describedby={fieldErrors.label ? 'integration-label-error' : undefined}
          />
          {fieldErrors.label ? (
            <p id="integration-label-error" className="text-xs text-destructive">
              {fieldErrors.label}
            </p>
          ) : null}
        </div>
      ) : null}

      {provider.configFields.map((field) => (
        <div key={field.key} className="space-y-1">
          <ConfigField
            field={field}
            value={config[field.key] ?? ''}
            disabled={pending}
            onChange={(value) => updateConfig(field.key, value)}
          />
          {field.key === 'permission' && isEdit && config[field.key] === '' ? (
            <p className="text-xs text-muted-foreground">
              This connection uses the legacy non-destructive write permission: reads and
              non-destructive writes are allowed. Choose a new permission to save changes.
            </p>
          ) : null}
          {fieldErrors[field.key] ? (
            <p className="text-xs text-destructive">{fieldErrors[field.key]}</p>
          ) : null}
        </div>
      ))}

      {isEdit ? (
        <div className="rounded-lg border border-border bg-muted/30 p-3">
          <p className="text-sm font-medium text-foreground">Credential</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Use <span className="font-medium">Rotate key</span> to replace it.
          </p>
        </div>
      ) : (
        <div className="space-y-4 rounded-lg border border-border bg-muted/30 p-3">
          <div>
            <p className="text-sm font-medium text-foreground">Credential</p>
          </div>

          {provider.secretFields.map((field) => (
            <div key={field.key} className="space-y-2">
              <Label htmlFor={`integration-secret-${field.key}`}>
                {field.label}
                <span className="text-destructive"> *</span>
              </Label>
              <Input
                id={`integration-secret-${field.key}`}
                type={field.kind === 'email' ? 'email' : 'password'}
                value={secret[field.key] ?? ''}
                onChange={(event) => updateSecret(field.key, event.target.value)}
                placeholder={field.placeholder ?? undefined}
                autoComplete={field.kind === 'email' ? 'off' : 'new-password'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={pending}
                aria-invalid={fieldErrors[field.key] ? true : undefined}
                aria-describedby={
                  fieldErrors[field.key]
                    ? `integration-secret-${field.key}-error`
                    : field.help
                      ? `integration-secret-${field.key}-help`
                      : undefined
                }
              />
              {fieldErrors[field.key] ? (
                <p
                  id={`integration-secret-${field.key}-error`}
                  className="text-xs text-destructive"
                >
                  {fieldErrors[field.key]}
                </p>
              ) : field.help ? (
                <p
                  id={`integration-secret-${field.key}-help`}
                  className="text-xs leading-5 text-muted-foreground"
                >
                  {field.help}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {!secretStorageConfigured ? (
        <Alert variant="destructive">
          <AlertTitle>Credential storage is not configured</AlertTitle>
          <AlertDescription>
            Set <code className="font-mono text-xs">HIGHLITE_INTEGRATION_SECRET_KEY</code>.
          </AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t save the connection</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="highlight"
          disabled={pending || (!secretStorageConfigured && !isEdit)}
        >
          {pending ? (
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          ) : (
            <Save aria-hidden="true" className="size-4" />
          )}
          {pending
            ? 'Saving…'
            : isEdit
              ? 'Save settings'
              : provider.allowMultiple
                ? 'Add server'
                : isMcp
                  ? 'Connect tool'
                  : 'Connect provider'}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
