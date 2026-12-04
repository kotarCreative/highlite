import { useAction, useMutation, useQuery_experimental } from 'convex/react';
import { ArrowRight, LockKeyhole, Plug, Plus, Sparkles, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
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
  IntegrationsOverview,
} from '@/features/integrations/types';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';

interface EditorState {
  provider: IntegrationProvider;
  connection: IntegrationConnection | null;
}

function OverviewSkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
      <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-hidden="true">
        {[0, 1].map((index) => (
          <li key={index} className="space-y-3 p-4 sm:p-5">
            <div className="flex items-center gap-3">
              <Skeleton className="size-9 rounded-lg" />
              <div className="space-y-2">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3 w-56" />
              </div>
            </div>
            <Skeleton className="h-8 w-64" />
          </li>
        ))}
      </ul>
      <div className="space-y-3" aria-hidden="true">
        <Skeleton className="h-6 w-48" />
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {[0, 1, 2].map((index) => (
            <li key={index} className="flex items-center gap-3 px-4 py-3.5">
              <Skeleton className="size-9 rounded-lg" />
              <div className="space-y-2">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-44" />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ProviderGlyph({ category }: { category: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary text-foreground"
    >
      {category === 'ai' ? (
        <Sparkles className="size-4" />
      ) : category === 'tools' ? (
        <Wrench className="size-4" />
      ) : (
        <Plug className="size-4" />
      )}
    </span>
  );
}

function ProviderRow({
  provider,
  connection,
  secretStorageConfigured,
  onSelect,
  onManage,
}: {
  provider: IntegrationProvider;
  connection: IntegrationConnection | null;
  secretStorageConfigured: boolean;
  onSelect: (provider: IntegrationProvider) => void;
  onManage: (connection: IntegrationConnection) => void;
}) {
  const isMcp = provider.capabilities.includes('tools.mcp');
  return (
    <li className="grid gap-3 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
      <div className="flex min-w-0 items-start gap-3">
        <ProviderGlyph category={provider.category} />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="text-sm font-semibold text-foreground">{provider.name}</h4>
            {isMcp ? (
              <Badge variant="secondary" className="font-normal">
                MCP
              </Badge>
            ) : null}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">{provider.description}</p>
        </div>
      </div>
      <div className="flex sm:justify-end">
        {connection ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onManage(connection)}>
            Manage
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={() => onSelect(provider)}
            disabled={!secretStorageConfigured}
          >
            <Plus aria-hidden="true" className="size-4" />
            {provider.allowMultiple ? 'Add server' : isMcp ? 'Connect tool' : 'Connect'}
          </Button>
        )}
      </div>
    </li>
  );
}

function ProviderCatalog({
  overview,
  onSelect,
  onManage,
}: {
  overview: IntegrationsOverview;
  onSelect: (provider: IntegrationProvider) => void;
  onManage: (connection: IntegrationConnection) => void;
}) {
  const byProvider = new Map(
    overview.connections.map((connection) => [connection.providerId, connection]),
  );
  const connectable = overview.providers.filter((provider) => provider.connectable);
  const groups = [
    {
      id: 'model-providers',
      title: 'Model providers',
      description: 'Choose the AI model your automation runs on.',
      providers: connectable.filter((provider) => !provider.capabilities.includes('tools.mcp')),
      empty: null,
    },
    {
      id: 'mcp-tools',
      title: 'MCP tools',
      description: 'Connect a server to give automations access to its tools.',
      providers: connectable.filter((provider) => provider.capabilities.includes('tools.mcp')),
      empty: 'No MCP servers yet.',
    },
  ];

  return (
    <section aria-labelledby="providers-heading" className="space-y-6">
      <div>
        <h2 id="providers-heading" className="font-serif text-xl font-semibold text-foreground">
          Available connections
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Add a provider or tool to this workspace.
        </p>
      </div>

      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`${group.id}-heading`} className="space-y-2">
          <div>
            <h3
              id={`${group.id}-heading`}
              className="font-serif text-base font-semibold text-foreground"
            >
              {group.title}
            </h3>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{group.description}</p>
          </div>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {group.providers.length > 0 ? (
              group.providers.map((provider) => (
                <ProviderRow
                  key={provider.id}
                  provider={provider}
                  connection={provider.allowMultiple ? null : (byProvider.get(provider.id) ?? null)}
                  secretStorageConfigured={overview.secretStorageConfigured}
                  onSelect={onSelect}
                  onManage={onManage}
                />
              ))
            ) : (
              <li className="px-4 py-3 text-sm text-muted-foreground">{group.empty}</li>
            )}
          </ul>
        </section>
      ))}
    </section>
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
  const firstConnectable =
    providers.find(
      (provider) => provider.connectable && !provider.capabilities.includes('tools.mcp'),
    ) ?? providers.find((provider) => provider.connectable);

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
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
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
            <div>
              <h2
                id="connections-heading"
                className="font-serif text-xl font-semibold text-foreground"
              >
                Connections
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Model providers and MCP tools connected to this workspace.
              </p>
            </div>

            {overview.connections.length === 0 ? (
              <EmptyState
                icon={Plug}
                titleAs="h3"
                title="No connections yet"
                description="Add a model provider or an MCP server."
                action={
                  firstConnectable && overview.secretStorageConfigured ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setEditor({ provider: firstConnectable, connection: null })}
                    >
                      <Plus aria-hidden="true" className="size-4" />
                      Connect {firstConnectable.name}
                    </Button>
                  ) : null
                }
              />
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

        <aside className="min-w-0 lg:sticky lg:top-24" aria-label="Available connections">
          <ProviderCatalog
            overview={overview}
            onSelect={(provider) => setEditor({ provider, connection: null })}
            onManage={handleEdit}
          />
        </aside>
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
