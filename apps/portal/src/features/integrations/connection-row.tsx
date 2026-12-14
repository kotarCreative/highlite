import {
  CircleCheck,
  Ellipsis,
  FlaskConical,
  KeyRound,
  LoaderCircle,
  Pencil,
  Power,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toPortalError } from '@/features/backend/errors';
import type {
  IntegrationConnection,
  IntegrationProvider,
  IntegrationTestOutcome,
} from '@/features/integrations/types';
import { formatIntegrationDate } from '@/features/integrations/types';

interface ConnectionRowProps {
  connection: IntegrationConnection;
  provider: IntegrationProvider;
  onTest: (connection: IntegrationConnection) => Promise<IntegrationTestOutcome>;
  onEdit: (connection: IntegrationConnection) => void;
  onRotateSecret: (
    connection: IntegrationConnection,
    secret: Record<string, string>,
  ) => Promise<unknown>;
  onSetEnabled: (connection: IntegrationConnection, enabled: boolean) => Promise<unknown>;
  onRemove: (connection: IntegrationConnection) => Promise<unknown>;
}

const STATE_COPY: Record<
  IntegrationConnection['state'],
  { label: string; variant: 'success' | 'destructive' | 'warning' | 'secondary' }
> = {
  connected: { label: 'Connected', variant: 'success' },
  error: { label: 'Needs attention', variant: 'destructive' },
  unverified: { label: 'Not tested', variant: 'warning' },
  disabled: { label: 'Disabled', variant: 'secondary' },
};

const ERROR_COPY: Record<string, string> = {
  credential_rejected: 'Credential rejected.',
  rate_limited: 'Rate limited. Try again.',
  provider_unavailable: 'Could not reach the server.',
  invalid_response: 'Unexpected response.',
};

function ProviderGlyph() {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-foreground"
    >
      <KeyRound className="size-4" />
    </span>
  );
}

export function ConnectionRow({
  connection,
  provider,
  onTest,
  onEdit,
  onRotateSecret,
  onSetEnabled,
  onRemove,
}: ConnectionRowProps) {
  const [pendingAction, setPendingAction] = useState<
    'test' | 'rotate' | 'toggle' | 'remove' | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [testOutcome, setTestOutcome] = useState<IntegrationTestOutcome | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotatedSecret, setRotatedSecret] = useState<Record<string, string>>(() =>
    Object.fromEntries(provider.secretFields.map((field) => [field.key, ''])),
  );

  const isMcp = provider.capabilities.includes('tools.mcp');
  const state = STATE_COPY[connection.state];
  const details = [
    provider.allowCustomLabel === false ? null : provider.name,
    ...provider.configFields.map((field) => {
      const legacyPermission =
        field.key === 'permission' && connection.config.allowWrites === 'true'
          ? 'write'
          : undefined;
      const value =
        connection.config[field.key] ??
        legacyPermission ??
        (field.key === 'permission' ? field.defaultValue : undefined);
      if (!value) return null;
      const display =
        field.key === 'permission' && value === 'write'
          ? 'Non-destructive writes (legacy)'
          : (field.options.find((option) => option.value === value)?.label ?? value);
      return `${field.label}: ${display}`;
    }),
  ]
    .filter(Boolean)
    .join(' · ');

  async function run(
    action: 'test' | 'rotate' | 'toggle' | 'remove',
    operation: () => Promise<unknown>,
  ) {
    if (pendingAction !== null) return;
    setPendingAction(action);
    setError(null);
    try {
      await operation();
    } catch (caught) {
      const mapped = toPortalError(caught);
      setError(
        mapped.code === 'workspace_changed'
          ? 'Workspace changed. Nothing was written.'
          : mapped.message,
      );
    } finally {
      setPendingAction(null);
    }
  }

  async function handleTest() {
    setTestOutcome(null);
    await run('test', async () => {
      const outcome = await onTest(connection);
      setTestOutcome(outcome);
    });
  }

  async function handleRotate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const secret: Record<string, string> = {};
    for (const field of provider.secretFields) {
      const value = (rotatedSecret[field.key] ?? '').trim();
      if (value.length > 0) secret[field.key] = value;
    }
    if (Object.keys(secret).length !== provider.secretFields.length) {
      setError('Enter the replacement credential.');
      return;
    }

    await run('rotate', async () => {
      await onRotateSecret(connection, secret);
      setRotatedSecret(Object.fromEntries(provider.secretFields.map((field) => [field.key, ''])));
      setRotating(false);
      setTestOutcome(null);
    });
  }

  return (
    <li className="p-4 sm:p-5">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="flex min-w-0 items-start gap-3">
          <ProviderGlyph />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="font-serif text-base font-semibold break-words text-foreground">
                {connection.label}
              </h3>
              <Badge variant={state.variant} className="font-normal">
                {connection.state === 'connected' ? (
                  <CircleCheck aria-hidden="true" />
                ) : connection.state === 'error' ? (
                  <TriangleAlert aria-hidden="true" />
                ) : null}
                {state.label}
              </Badge>
            </div>
            {details.length > 0 ? (
              <p className="text-xs text-muted-foreground break-words">{details}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {connection.lastCheckedAt === null
                ? 'Not tested yet'
                : `Last tested ${formatIntegrationDate(connection.lastCheckedAt)}`}
              {connection.lastErrorCode ? (
                <>
                  {' · '}
                  {ERROR_COPY[connection.lastErrorCode] ?? 'The connection needs attention.'}
                </>
              ) : null}
              {isMcp ? ' · Checks reachability and tool count.' : null}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void handleTest();
            }}
            disabled={pendingAction !== null || connection.state === 'disabled'}
          >
            {pendingAction === 'test' ? (
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <FlaskConical aria-hidden="true" className="size-4" />
            )}
            {pendingAction === 'test' ? 'Testing…' : 'Test'}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="More connection actions"
                disabled={pendingAction !== null}
              >
                {pendingAction === 'toggle' ? (
                  <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                ) : (
                  <Ellipsis aria-hidden="true" className="size-4" />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={() => onEdit(connection)}>
                <Pencil aria-hidden="true" />
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  setRotating((current) => !current);
                  setError(null);
                }}
              >
                <KeyRound aria-hidden="true" />
                Rotate key
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  void run('toggle', () =>
                    onSetEnabled(connection, connection.state === 'disabled'),
                  );
                }}
              >
                <Power aria-hidden="true" />
                {connection.state === 'disabled' ? 'Enable' : 'Disable'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setConfirmingRemove(true);
                  setError(null);
                }}
              >
                <Trash2 aria-hidden="true" />
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {testOutcome ? (
        <div className="mt-4">
          <Alert variant={testOutcome.ok ? 'success' : 'destructive'}>
            {testOutcome.ok ? (
              <CircleCheck aria-hidden="true" />
            ) : (
              <TriangleAlert aria-hidden="true" />
            )}
            <AlertTitle>{testOutcome.ok ? 'Connection works' : 'Connection failed'}</AlertTitle>
            <AlertDescription>{testOutcome.message}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {rotating ? (
        <form
          className="mt-4 space-y-3 rounded-lg border border-border bg-muted/30 p-3"
          onSubmit={handleRotate}
          noValidate
        >
          <p className="text-sm font-medium text-foreground">Replace credential</p>
          <p className="text-xs leading-5 text-muted-foreground">Then test the connection.</p>
          {provider.secretFields.map((field) => (
            <div key={field.key} className="space-y-2">
              <Label htmlFor={`rotate-${connection._id}-${field.key}`}>{field.label}</Label>
              <Input
                id={`rotate-${connection._id}-${field.key}`}
                type={field.kind === 'email' ? 'email' : 'password'}
                value={rotatedSecret[field.key] ?? ''}
                onChange={(event) =>
                  setRotatedSecret((current) => ({
                    ...current,
                    [field.key]: event.target.value,
                  }))
                }
                placeholder={field.placeholder ?? undefined}
                autoComplete={field.kind === 'email' ? 'off' : 'new-password'}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={pendingAction !== null}
              />
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pendingAction !== null}>
              {pendingAction === 'rotate' ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <KeyRound aria-hidden="true" className="size-4" />
              )}
              {pendingAction === 'rotate' ? 'Saving…' : 'Replace credential'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRotating(false)}
              disabled={pendingAction !== null}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      {confirmingRemove ? (
        <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
          <p className="text-sm font-medium text-foreground">Remove this connection?</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">This can’t be undone.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                void run('remove', async () => {
                  await onRemove(connection);
                });
              }}
              disabled={pendingAction !== null}
            >
              {pendingAction === 'remove' ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" className="size-4" />
              )}
              {pendingAction === 'remove' ? 'Removing…' : 'Remove connection'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingRemove(false)}
              disabled={pendingAction !== null}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="mt-4">
          <Alert variant="destructive">
            <AlertTitle>Couldn’t update the connection</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      ) : null}
    </li>
  );
}
