import { useAction, useMutation, useQuery_experimental } from 'convex/react';
import { ArrowRight, Check, LockKeyhole, Plug, Plus, Sparkles, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { ConnectionCard } from '@/features/integrations/connection-card';
import { ConnectionForm } from '@/features/integrations/connection-form';
import type { ConnectionSaveInput } from '@/features/integrations/connection-form';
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
    <div className="space-y-4" aria-hidden="true">
      {[0, 1].map((index) => (
        <Card key={index} className="gap-4">
          <CardHeader className="gap-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-56" />
          </CardHeader>
          <CardContent className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-8 w-32" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function ProviderGlyph({ category }: { category: string }) {
  return (
    <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
      {category === 'ai' ? (
        <Sparkles aria-hidden="true" className="size-5" />
      ) : category === 'tools' ? (
        <Wrench aria-hidden="true" className="size-5" />
      ) : (
        <Plug aria-hidden="true" className="size-5" />
      )}
    </div>
  );
}

function ProviderCard({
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
    <Card key={provider.id} className="gap-4">
      <CardHeader className="gap-2">
        <div className="flex items-start justify-between gap-2">
          <ProviderGlyph category={provider.category} />
          {connection ? (
            <Badge variant="success" className="font-normal">
              <Check aria-hidden="true" />
              Connected
            </Badge>
          ) : isMcp ? (
            <Badge variant="secondary" className="font-normal">
              MCP
            </Badge>
          ) : provider.connectable ? null : (
            <Badge variant="secondary" className="font-normal">
              Legacy
            </Badge>
          )}
        </div>
        <CardTitle className="font-serif text-lg font-semibold">{provider.name}</CardTitle>
        <CardDescription>{provider.description}</CardDescription>
      </CardHeader>
      <CardContent>
        {connection ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => onManage(connection)}>
            Manage connection
          </Button>
        ) : provider.connectable ? (
          <Button
            type="button"
            size="sm"
            onClick={() => onSelect(provider)}
            disabled={!secretStorageConfigured}
          >
            <Plus aria-hidden="true" className="size-4" />
            {isMcp ? 'Connect tool' : 'Connect'}
          </Button>
        ) : (
          <p className="text-xs leading-5 text-muted-foreground">New connections unavailable.</p>
        )}
      </CardContent>
    </Card>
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
  const mcpProviders = overview.providers.filter((provider) =>
    provider.capabilities.includes('tools.mcp'),
  );
  const modelProviders = overview.providers.filter(
    (provider) => provider.connectable && !provider.capabilities.includes('tools.mcp'),
  );
  const legacyProviders = overview.providers.filter((provider) => !provider.connectable);
  const groups = [
    {
      id: 'model-providers',
      title: 'Model providers',
      description: 'OpenAI or Anthropic.',
      providers: modelProviders,
      empty: null,
    },
    {
      id: 'mcp-tools',
      title: 'MCP tools',
      description: 'Add a server by URL and token.',
      providers: mcpProviders,
      empty: 'No MCP servers yet.',
    },
    ...(legacyProviders.length > 0
      ? [
          {
            id: 'legacy-providers',
            title: 'Legacy providers',
            description: 'Read-only.',
            providers: legacyProviders,
            empty: null,
          },
        ]
      : []),
  ];

  return (
    <section aria-labelledby="providers-heading" className="space-y-6">
      <div>
        <h2 id="providers-heading" className="font-serif text-xl font-semibold text-foreground">
          Available connections
        </h2>
      </div>

      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`${group.id}-heading`} className="space-y-3">
          <div>
            <h3
              id={`${group.id}-heading`}
              className="font-serif text-lg font-semibold text-foreground"
            >
              {group.title}
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">{group.description}</p>
          </div>
          {group.providers.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {group.providers.map((provider) => (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  connection={byProvider.get(provider.id) ?? null}
                  secretStorageConfigured={overview.secretStorageConfigured}
                  onSelect={onSelect}
                  onManage={onManage}
                />
              ))}
            </div>
          ) : group.empty !== null ? (
            <Card className="border-dashed">
              <CardContent className="py-4 text-sm leading-6 text-muted-foreground">
                {group.empty}
              </CardContent>
            </Card>
          ) : null}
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
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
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
            <div className="space-y-4">
              {overview.connections.map((connection) => {
                const provider = providerFor(connection);
                if (!provider) return null;
                return (
                  <ConnectionCard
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
            </div>
          )}
        </section>

        <ProviderCatalog
          overview={overview}
          onSelect={(provider) => setEditor({ provider, connection: null })}
          onManage={handleEdit}
        />
      </div>

      <aside className="min-w-0 lg:sticky lg:top-24">
        {editor ? (
          <ConnectionForm
            key={`${editor.provider.id}-${editor.connection?._id ?? 'new'}`}
            provider={editor.provider}
            connection={editor.connection}
            secretStorageConfigured={overview.secretStorageConfigured}
            onSave={handleSave}
            onCancel={() => setEditor(null)}
          />
        ) : (
          <Card className="gap-4" id="integration-help">
            <CardHeader className="gap-2">
              <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
                <Plug aria-hidden="true" className="size-5" />
              </div>
              <CardTitle className="font-serif text-xl">How connections work</CardTitle>
            </CardHeader>
          </Card>
        )}
      </aside>
    </div>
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
  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow={workspaceName}
        title="Integrations"
        description="Model providers and MCP tools."
      />
      {isAdmin ? (
        <IntegrationsPanel key={expectedOrgId} expectedOrgId={expectedOrgId} />
      ) : (
        <IntegrationsAccessDenied workspaceName={workspaceName} />
      )}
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
