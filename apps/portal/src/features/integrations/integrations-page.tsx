import { useAction, useMutation, useQuery_experimental } from 'convex/react';
import { ArrowRight, LockKeyhole, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { ConnectionForm } from '@/features/integrations/connection-form';
import type { ConnectionSaveInput } from '@/features/integrations/connection-form';
import { ConnectionRow } from '@/features/integrations/connection-row';
import type {
  IntegrationConnection,
  IntegrationProvider,
  IntegrationTestOutcome,
} from '@/features/integrations/types';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';

interface EditorState {
  provider: IntegrationProvider;
  connection: IntegrationConnection | null;
}

function OverviewSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-7 w-36" />
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-8 w-28 rounded-md" />
          <Skeleton className="h-8 w-24 rounded-md" />
        </div>
      </div>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {[0, 1].map((index) => (
          <li key={index} className="p-4 sm:p-5">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
              <div className="flex min-w-0 items-start gap-3">
                <Skeleton className="size-9 shrink-0 rounded-lg" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Skeleton className="h-5 w-40 max-w-full" />
                    <Skeleton className="h-5 w-20 rounded-full" />
                  </div>
                  <Skeleton className="h-3 w-56 max-w-full" />
                  <Skeleton className="h-3 w-64 max-w-full" />
                </div>
              </div>
              <div className="flex items-center gap-1 sm:justify-end">
                <Skeleton className="h-8 w-16 rounded-md" />
                <Skeleton className="size-8 rounded-md" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddProviderMenu({
  label,
  providers,
  disabled,
  onSelect,
}: {
  label: string;
  providers: readonly IntegrationProvider[];
  disabled: boolean;
  onSelect: (provider: IntegrationProvider) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || providers.length === 0}
        >
          <Plus aria-hidden="true" className="size-4" />
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {providers.map((provider) => (
          <DropdownMenuItem key={provider.id} onSelect={() => onSelect(provider)}>
            {provider.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function IntegrationsPanelBody({
  expectedOrgId,
  onRetry,
}: {
  expectedOrgId: string;
  onRetry: () => void;
}) {
  const overviewResult = useQuery_experimental({
    query: api.integrations.overview,
    args: { expectedOrgId },
  });
  const connect = useAction(api.integrations.connect);
  const testConnection = useAction(api.integrations.test);
  const rotateSecret = useAction(api.integrations.rotateSecret);
  const update = useMutation(api.integrations.update);
  const setEnabled = useMutation(api.integrations.setEnabled);
  const disconnect = useMutation(api.integrations.disconnect);

  const [editor, setEditor] = useState<EditorState | null>(null);

  if (overviewResult.status === 'error') {
    if (toPortalError(overviewResult.error).code === 'workspace_changed') {
      return <WorkspaceSwitching />;
    }
    return (
      <ErrorNotice
        title="Couldn’t load integrations"
        description={toPortalError(overviewResult.error).message}
        onRetry={onRetry}
      />
    );
  }

  if (overviewResult.status === 'success' && overviewResult.data === null) {
    return <WorkspaceSwitching />;
  }

  if (overviewResult.status === 'pending') {
    return (
      <div role="status" aria-live="polite" aria-busy="true">
        <span className="sr-only">Loading integrations</span>
        <OverviewSkeleton />
      </div>
    );
  }

  const overview = overviewResult.data;
  if (!overview) return null;
  const providers = overview.providers;
  const connectableProviders = providers.filter((provider) => provider.connectable);
  const modelProviders = connectableProviders.filter(
    (provider) => !provider.capabilities.includes('tools.mcp'),
  );
  const mcpTools = connectableProviders.filter((provider) =>
    provider.capabilities.includes('tools.mcp'),
  );

  function providerFor(connection: IntegrationConnection): IntegrationProvider | null {
    return providers.find((provider) => provider.id === connection.providerId) ?? null;
  }

  async function handleSave(input: ConnectionSaveInput) {
    if (!editor) return;
    if (editor.connection === null) {
      await connect({
        expectedOrgId,
        providerId: editor.provider.id,
        label: input.label,
        config: input.config,
        secret: input.secret,
      });
    } else {
      await update({
        id: editor.connection._id,
        expectedOrgId,
        label: input.label,
        config: input.config,
      });
      if (Object.keys(input.secret).length > 0) {
        await rotateSecret({
          id: editor.connection._id,
          expectedOrgId,
          secret: input.secret,
        });
      }
    }
    setEditor(null);
  }

  async function handleTest(connection: IntegrationConnection): Promise<IntegrationTestOutcome> {
    return await testConnection({ id: connection._id, expectedOrgId });
  }

  function handleEdit(connection: IntegrationConnection) {
    const provider = providerFor(connection);
    if (provider) {
      setEditor({ provider, connection });
    }
  }

  return (
    <>
      <div className="min-w-0 space-y-8">
        {!overview.secretStorageConfigured ? (
          <Alert variant="destructive">
            <LockKeyhole aria-hidden="true" />
            <AlertTitle>Integration credential storage is not configured</AlertTitle>
            <AlertDescription>
              Set <code className="font-mono text-xs">HIGHLITE_INTEGRATION_SECRET_KEY</code> to
              enable connections.
            </AlertDescription>
          </Alert>
        ) : null}

        <section aria-labelledby="connections-heading" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              id="connections-heading"
              className="font-serif text-xl font-semibold text-foreground"
            >
              Connections
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <AddProviderMenu
                label="Add provider"
                providers={modelProviders}
                disabled={!overview.secretStorageConfigured}
                onSelect={(provider) => setEditor({ provider, connection: null })}
              />
              <AddProviderMenu
                label="Add MCP"
                providers={mcpTools}
                disabled={!overview.secretStorageConfigured}
                onSelect={(provider) => setEditor({ provider, connection: null })}
              />
            </div>
          </div>

          {overview.connections.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No connections yet. Use Add provider or Add MCP to connect one.
            </p>
          ) : (
            <ul className="divide-y overflow-hidden rounded-xl border bg-card">
              {overview.connections.map((connection) => {
                const provider = providerFor(connection);
                if (!provider) return null;
                return (
                  <ConnectionRow
                    key={connection._id}
                    connection={connection}
                    provider={provider}
                    onTest={handleTest}
                    onEdit={handleEdit}
                    onRotateSecret={(target, secret) =>
                      rotateSecret({ id: target._id, expectedOrgId, secret })
                    }
                    onSetEnabled={(target, enabled) =>
                      setEnabled({ id: target._id, expectedOrgId, enabled })
                    }
                    onRemove={async (target) => {
                      await disconnect({ id: target._id, expectedOrgId });
                      if (editor?.connection?._id === target._id) {
                        setEditor(null);
                      }
                    }}
                  />
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
      >
        <DialogContent className="max-h-[min(90vh,48rem)] overflow-y-auto sm:max-w-lg">
          {editor ? (
            <>
              <div className="space-y-1 pr-8">
                <DialogTitle className="font-serif text-xl leading-tight">
                  {editor.connection
                    ? `Edit ${editor.provider.name}`
                    : `Connect ${editor.provider.name}`}
                </DialogTitle>
                <DialogDescription className="leading-5">
                  {editor.provider.description}
                </DialogDescription>
              </div>
              <ConnectionForm
                key={`${editor.provider.id}-${editor.connection?._id ?? 'new'}`}
                provider={editor.provider}
                connection={editor.connection}
                secretStorageConfigured={overview.secretStorageConfigured}
                onSave={handleSave}
                onCancel={() => setEditor(null)}
              />
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function IntegrationsAccessDenied({ workspaceName }: { workspaceName: string }) {
  return (
    <div className="space-y-8">
      <PageHeading
        eyebrow={workspaceName}
        title="Integrations"
        description="Owners and admins only."
      />
      <StatePanel
        icon={LockKeyhole}
        titleAs="h2"
        title="You have member access"
        description="Ask an owner or admin for access."
        action={
          <Button asChild>
            <Link to="/sessions">
              View sessions
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          </Button>
        }
      />
    </div>
  );
}

export function IntegrationsPage({
  expectedOrgId,
  workspaceName,
  isAdmin,
}: {
  expectedOrgId: string;
  workspaceName: string;
  isAdmin: boolean;
}) {
  if (!isAdmin) return <IntegrationsAccessDenied workspaceName={workspaceName} />;

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow={workspaceName}
        title="Integrations"
        description="Connect AI models and MCP tools for your workspace automations."
      />
      <IntegrationsPanel key={expectedOrgId} expectedOrgId={expectedOrgId} />
    </div>
  );
}

export function IntegrationsPanel({ expectedOrgId }: { expectedOrgId: string }) {
  const [queryAttempt, setQueryAttempt] = useState(0);
  return (
    <IntegrationsPanelBody
      key={`${expectedOrgId}-${queryAttempt}`}
      expectedOrgId={expectedOrgId}
      onRetry={() => setQueryAttempt((attempt) => attempt + 1)}
    />
  );
}
