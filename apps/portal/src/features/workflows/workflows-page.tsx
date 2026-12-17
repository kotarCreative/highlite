import { Link } from '@tanstack/react-router';
import { useQuery_experimental } from 'convex/react';
import { ArrowRight, CircleDot, LockKeyhole, Plus, Workflow } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { EmptyState, StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import type { SiteOption } from './types';
import { automationSummarySiteTarget, automationSummaryStatus } from './workflow-detail-model';

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function AutomationListData({
  expectedOrgId,
  onRetry,
}: {
  expectedOrgId: string;
  onRetry: () => void;
}) {
  const result = useQuery_experimental({
    query: api.sessionAutomation.list,
    args: { expectedOrgId },
  });
  const siteOptions = useQuery_experimental({
    query: api.embeds.siteOptions,
    args: { expectedOrgId },
  });

  if (result.status === 'error' || siteOptions.status === 'error') {
    const error = toPortalError(
      result.status === 'error'
        ? result.error
        : siteOptions.status === 'error'
          ? siteOptions.error
          : null,
    );
    return error.code === 'workspace_changed' ? (
      <WorkspaceSwitching />
    ) : (
      <ErrorNotice
        title={result.status === 'error' ? 'Couldn’t load automations' : 'Couldn’t load sites'}
        description={
          error.code === 'forbidden'
            ? 'Only workspace owners and admins can manage automations.'
            : error.message
        }
        onRetry={onRetry}
      />
    );
  }

  if (result.status === 'pending' || siteOptions.status === 'pending') {
    return (
      <div role="status" aria-busy="true" aria-live="polite" className="space-y-4">
        <span className="sr-only">Loading automations</span>
        <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-hidden="true">
          {[0, 1].map((index) => (
            <li
              key={index}
              className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
            >
              <div className="flex min-w-0 items-start gap-3">
                <Skeleton className="mt-0.5 size-9 shrink-0 rounded-lg" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Skeleton className="h-5 w-44 max-w-full" />
                    <Skeleton className="h-5 w-16 rounded-full" />
                  </div>
                  <Skeleton className="h-4 w-64 max-w-full" />
                  <Skeleton className="h-4 w-40 max-w-full" />
                </div>
              </div>
              <Skeleton className="h-4 w-14 shrink-0" />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (!result.data || !siteOptions.data) return <WorkspaceSwitching />;

  const sites: SiteOption[] = siteOptions.data.map((site) => ({
    id: site._id,
    name: site.name,
    origin: site.origin,
  }));

  if (result.data.automations.length === 0) {
    return (
      <EmptyState
        icon={Workflow}
        title="No automations yet"
        description="Create your first automation to run after a recording finishes processing."
      />
    );
  }

  return (
    <div className="space-y-4">
      {!result.data.configured ? (
        <Alert variant="warning">
          <AlertTitle>Automations aren’t configured</AlertTitle>
          <AlertDescription>
            Operator setup is required before any automation can be enabled or run. Drafts can still
            be saved.
          </AlertDescription>
        </Alert>
      ) : null}

      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {result.data.automations.map((automation) => {
          const { status, operation } = automationSummaryStatus(automation);
          const site = automationSummarySiteTarget(automation, sites);
          return (
            <li key={automation.id}>
              <Link
                to="/workflows/$automationId"
                params={{ automationId: automation.id }}
                className="flex flex-col gap-3 px-4 py-4 transition-colors hover:bg-highlight/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:flex-row sm:items-center sm:justify-between sm:px-5"
              >
                <span className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-highlight text-highlight-foreground">
                    <Workflow aria-hidden="true" className="size-4" />
                  </span>
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold">{automation.name}</span>
                      <Badge variant={status.variant} className="font-normal">
                        {status.label}
                      </Badge>
                      {operation ? (
                        <Badge variant="secondary" className="gap-1 font-normal">
                          <CircleDot aria-hidden="true" className="size-3" />
                          {operation}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="block text-xs leading-5 text-muted-foreground">
                      {automation.activeRevision !== null
                        ? `Revision ${automation.activeRevision} active`
                        : automation.status === 'paused'
                          ? 'Paused. No future recording will dispatch.'
                          : 'Inactive draft. Nothing runs until it is enabled.'}
                      {automation.lastRunAt !== null
                        ? ` · Last run ${dateFormatter.format(new Date(automation.lastRunAt))}`
                        : ' · No runs yet'}
                    </span>
                    <span className="block text-xs leading-5 text-muted-foreground">
                      {site.missing ? 'Site removed' : `Site: ${site.label}`}
                    </span>
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs font-medium text-muted-foreground">
                  Open <ArrowRight aria-hidden="true" className="size-4" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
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
        description="Named workflows that run after a portal recording is processed successfully."
        actions={
          isAdmin ? (
            <Button variant="highlight" asChild>
              <Link to="/workflows/new">
                <Plus aria-hidden="true" /> New automation
              </Link>
            </Button>
          ) : undefined
        }
      />
      {isAdmin ? (
        <AutomationListData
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
