import { useQuery_experimental } from 'convex/react';
import { LockKeyhole } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageBackLink, PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import type { IntegrationsOverview } from '@/features/integrations/types';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import type { SiteOption } from './types';
import { AutomationEditor } from './workflow-editor';

function mapSiteOptions(
  rows: ReadonlyArray<{ _id: Id<'embeds'>; name: string; origin: string }>,
): SiteOption[] {
  return rows.map((row) => ({ id: row._id, name: row.name, origin: row.origin }));
}

function EditorSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className="grid items-start gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]"
    >
      <span className="sr-only">Loading automation editor</span>
      <aside className="space-y-4" aria-hidden="true">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="h-9 w-48 max-w-full" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        </div>
        <div className="space-y-0.5">
          {[0, 1, 2].map((index) => (
            <Skeleton
              key={index}
              className={
                index === 0 ? 'h-8 w-full rounded-md bg-highlight/15' : 'h-8 w-full rounded-md'
              }
            />
          ))}
        </div>
      </aside>

      <div className="space-y-4" aria-hidden="true">
        <div className="flex flex-col gap-6 overflow-hidden rounded-xl border bg-card py-6 shadow-sm">
          <div className="space-y-5 px-6">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-14" />
              </div>
              <Skeleton className="h-9 w-full rounded-md" />
            </div>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-16" />
              </div>
              <Skeleton className="h-32 w-full rounded-md" />
              <Skeleton className="h-3 w-80 max-w-full" />
            </div>
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-9 w-full rounded-md" />
              <Skeleton className="h-3 w-96 max-w-full" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-6">
            <Skeleton className="ml-auto h-8 w-24 rounded-md" />
          </div>
        </div>
      </div>
    </div>
  );
}

function EditorShell({
  title,
  automationId,
  children,
}: {
  title: string;
  automationId: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        {automationId ? (
          <PageBackLink to="/workflows/$automationId" params={{ automationId }}>
            Back to automation
          </PageBackLink>
        ) : (
          <PageBackLink to="/workflows">All automations</PageBackLink>
        )}
        <PageHeading title={title} />
      </div>
      {children}
    </div>
  );
}

export function NewAutomationPage({
  expectedOrgId,
  isAdmin,
}: {
  expectedOrgId: string;
  isAdmin: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const integrations = useQuery_experimental({
    query: api.integrations.overview,
    args: { expectedOrgId },
  });
  const siteOptions = useQuery_experimental({
    query: api.embeds.siteOptions,
    args: { expectedOrgId },
  });

  if (!isAdmin) {
    return (
      <EditorShell title="New automation" automationId={null}>
        <StatePanel
          icon={LockKeyhole}
          title="Automations are admin-only"
          description="Ask an owner or admin for access."
        />
      </EditorShell>
    );
  }

  if (integrations.status === 'error' || siteOptions.status === 'error') {
    const error = toPortalError(
      integrations.status === 'error'
        ? integrations.error
        : siteOptions.status === 'error'
          ? siteOptions.error
          : null,
    );
    return (
      <EditorShell title="New automation" automationId={null}>
        {error.code === 'workspace_changed' ? (
          <WorkspaceSwitching />
        ) : (
          <ErrorNotice
            title={
              integrations.status === 'error' ? 'Couldn’t load integrations' : 'Couldn’t load sites'
            }
            description={error.message}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        )}
      </EditorShell>
    );
  }

  if (integrations.status === 'pending' || siteOptions.status === 'pending') {
    return (
      <EditorShell title="New automation" automationId={null}>
        <EditorSkeleton />
      </EditorShell>
    );
  }

  if (!integrations.data || !siteOptions.data) {
    return (
      <EditorShell title="New automation" automationId={null}>
        <WorkspaceSwitching />
      </EditorShell>
    );
  }

  return (
    <EditorShell title="New automation" automationId={null}>
      <AutomationEditor
        key={`${expectedOrgId}-${attempt}`}
        expectedOrgId={expectedOrgId}
        integrations={integrations.data as IntegrationsOverview}
        sites={mapSiteOptions(siteOptions.data)}
        initial={null}
      />
    </EditorShell>
  );
}

function EditAutomationData({
  expectedOrgId,
  automationId,
}: {
  expectedOrgId: string;
  automationId: Id<'sessionAutomations'>;
}) {
  const detail = useQuery_experimental({
    query: api.sessionAutomation.detail,
    args: { expectedOrgId, automationId },
  });
  const integrations = useQuery_experimental({
    query: api.integrations.overview,
    args: { expectedOrgId },
  });
  const siteOptions = useQuery_experimental({
    query: api.embeds.siteOptions,
    args: { expectedOrgId },
  });

  if (
    detail.status === 'error' ||
    integrations.status === 'error' ||
    siteOptions.status === 'error'
  ) {
    const problem = toPortalError(
      detail.status === 'error'
        ? detail.error
        : integrations.status === 'error'
          ? integrations.error
          : siteOptions.status === 'error'
            ? siteOptions.error
            : null,
    );
    return problem.code === 'workspace_changed' ? (
      <WorkspaceSwitching />
    ) : (
      <ErrorNotice title="Couldn’t load the editor" description={problem.message} />
    );
  }

  if (
    detail.status === 'pending' ||
    integrations.status === 'pending' ||
    siteOptions.status === 'pending'
  ) {
    return <EditorSkeleton />;
  }

  if (!detail.data || !integrations.data || !siteOptions.data) {
    return <WorkspaceSwitching />;
  }

  return (
    <AutomationEditor
      expectedOrgId={expectedOrgId}
      integrations={integrations.data as IntegrationsOverview}
      sites={mapSiteOptions(siteOptions.data)}
      initial={{
        id: detail.data.id,
        name: detail.data.name,
        status: detail.data.status,
        activeRevision: detail.data.activeRevision,
        rateLimited: detail.data.rateLimited,
        draft: detail.data.draft,
        ...(detail.data.planPreview ? { planPreview: detail.data.planPreview } : {}),
      }}
    />
  );
}

export function EditAutomationPage({
  expectedOrgId,
  automationId,
  isAdmin,
}: {
  expectedOrgId: string;
  automationId: string;
  isAdmin: boolean;
}) {
  if (!isAdmin) {
    return (
      <EditorShell title="Edit automation" automationId={automationId}>
        <StatePanel
          icon={LockKeyhole}
          title="Automations are admin-only"
          description="Ask an owner or admin for access."
        />
      </EditorShell>
    );
  }

  return (
    <EditorShell title="Edit automation" automationId={automationId}>
      <EditAutomationData
        expectedOrgId={expectedOrgId}
        automationId={automationId as Id<'sessionAutomations'>}
      />
    </EditorShell>
  );
}
