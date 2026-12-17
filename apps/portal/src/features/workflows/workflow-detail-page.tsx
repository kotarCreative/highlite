import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery_experimental } from 'convex/react';
import {
  CircleDot,
  LoaderCircle,
  LockKeyhole,
  Pause,
  Pencil,
  Play,
  Trash2,
  Workflow,
} from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageBackLink, PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import type { SiteOption } from './types';
import { automationDetailSiteTargets, projectAutomationDetail } from './workflow-detail-model';
import { WorkflowCanvas } from './workflow-canvas';
import { RecentRuns } from './workflow-runs';

function describeFailure(failure: unknown): string {
  const problem = toPortalError(failure);
  switch (problem.code) {
    case 'workspace_changed':
      return 'Workspace changed. Nothing was written.';
    case 'workflow_conflict':
      return 'The saved revision or its connections changed. Reload and save again.';
    case 'workflow_connections_required':
      return 'A selected connection changed. Edit this automation, regenerate, and save again.';
    case 'workflow_not_configured':
      return 'Operator setup required.';
    case 'automation_not_found':
      return 'That automation no longer exists.';
    case 'automation_limit_reached':
      return 'This workspace has reached its enabled automation limit.';
    default:
      return problem.message;
  }
}

function AutomationDetailData({
  expectedOrgId,
  automationId,
  onRetry,
}: {
  expectedOrgId: string;
  automationId: Id<'sessionAutomations'>;
  onRetry: () => void;
}) {
  const result = useQuery_experimental({
    query: api.sessionAutomation.detail,
    args: { expectedOrgId, automationId },
  });
  const siteOptions = useQuery_experimental({
    query: api.embeds.siteOptions,
    args: { expectedOrgId },
  });
  const navigate = useNavigate();
  const enableMutation = useMutation(api.sessionAutomation.enable);
  const pauseMutation = useMutation(api.sessionAutomation.pause);
  const removeMutation = useMutation(api.sessionAutomation.remove);
  const [pending, setPending] = useState<'enable' | 'pause' | 'delete' | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<{ title: string; description: string } | null>(null);

  if (result.status === 'error' || siteOptions.status === 'error') {
    const problem = toPortalError(
      result.status === 'error'
        ? result.error
        : siteOptions.status === 'error'
          ? siteOptions.error
          : null,
    );
    return problem.code === 'workspace_changed' ? (
      <WorkspaceSwitching />
    ) : (
      <ErrorNotice
        title={result.status === 'error' ? 'Couldn’t load this automation' : 'Couldn’t load sites'}
        description={
          problem.code === 'forbidden'
            ? 'Only workspace owners and admins can manage automations.'
            : problem.message
        }
        onRetry={onRetry}
      />
    );
  }

  if (result.status === 'pending' || siteOptions.status === 'pending') {
    return (
      <div role="status" aria-busy="true" aria-live="polite" className="space-y-6">
        <span className="sr-only">Loading automation</span>
        <div className="flex flex-wrap items-center justify-between gap-3" aria-hidden="true">
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-36" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Skeleton className="h-8 w-16 rounded-md" />
            <Skeleton className="h-8 w-16 rounded-md" />
            <Skeleton className="h-8 w-16 rounded-md" />
          </div>
        </div>

        <section className="space-y-3" aria-hidden="true">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="space-y-2">
              <Skeleton className="h-7 w-56 max-w-full" />
              <Skeleton className="h-4 w-80 max-w-full" />
            </div>
            <Skeleton className="h-5 w-28 rounded-full" />
          </div>
          <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Skeleton className="size-6 shrink-0 rounded-full" />
                <Skeleton className="h-3 w-28" />
                <Skeleton className="hidden h-3 w-20 sm:block" />
              </div>
              <div className="flex items-center gap-1">
                <Skeleton className="size-6 rounded-md" />
                <Skeleton className="h-4 w-8" />
                <Skeleton className="size-6 rounded-md" />
                <Skeleton className="h-6 w-10 rounded-md" />
                <Skeleton className="h-6 w-12 rounded-md" />
              </div>
            </div>
            <Skeleton className="h-[clamp(20rem,52vh,40rem)] w-full rounded-none" />
            <div className="space-y-2 border-t px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton className="h-5 w-16 rounded-full" />
                <Skeleton className="h-4 w-48 max-w-full" />
                <Skeleton className="ml-auto h-3 w-16" />
              </div>
              <Skeleton className="h-4 w-full max-w-2xl" />
            </div>
            <div className="flex items-center gap-2 border-t px-4 py-2.5">
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
        </section>

        <section className="space-y-2" aria-hidden="true">
          <div className="flex items-center justify-between gap-2 border-b pb-2">
            <div className="flex items-center gap-2">
              <Skeleton className="h-6 w-32" />
              <Skeleton className="h-5 w-8 rounded-full" />
            </div>
            <Skeleton className="size-8 rounded-md" />
          </div>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {[0, 1, 2].map((index) => (
              <li
                key={index}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Skeleton className="size-4 shrink-0 rounded-sm" />
                  <Skeleton className="h-5 w-16 shrink-0 rounded-full" />
                  <Skeleton className="h-4 w-40 max-w-full" />
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-3 w-24" />
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    );
  }

  if (!siteOptions.data) return <WorkspaceSwitching />;

  const detail = result.data;
  if (!detail) {
    return (
      <StatePanel
        icon={Workflow}
        title="Automation not found"
        description="It may belong to another workspace or no longer exist."
      />
    );
  }

  const projection = projectAutomationDetail(detail);
  const preview = detail.planPreview;
  const legacyDraft = detail.draft.revision > 0 && detail.draft.plan === undefined;
  const sites: SiteOption[] = siteOptions.data.map((site) => ({
    id: site._id,
    name: site.name,
    origin: site.origin,
  }));
  const siteTargets = automationDetailSiteTargets(detail, sites);
  const draftSite = siteTargets.draft;
  const activeSite = siteTargets.active;
  const previewSiteLabel =
    detail.draft.embedId == null
      ? 'all sites'
      : draftSite.site
        ? draftSite.site.name
        : 'the selected site';

  async function enableRevision() {
    if (!preview || pending) return;
    setPending('enable');
    setError(null);
    try {
      await enableMutation({
        expectedOrgId,
        automationId: detail!.id,
        revision: detail!.draft.revision,
        expectedActiveRevision: detail!.activeRevision,
        approvalToken: preview.approvalToken,
      });
    } catch (failure) {
      setError({ title: 'Couldn’t update this automation', description: describeFailure(failure) });
    } finally {
      setPending(null);
    }
  }

  async function pauseAutomation() {
    if (detail!.activeRevision === null || pending) return;
    setPending('pause');
    setError(null);
    try {
      await pauseMutation({
        expectedOrgId,
        automationId: detail!.id,
        expectedActiveRevision: detail!.activeRevision!,
      });
    } catch (failure) {
      setError({ title: 'Couldn’t update this automation', description: describeFailure(failure) });
    } finally {
      setPending(null);
    }
  }

  async function deleteAutomation() {
    if (pending) return;
    setPending('delete');
    setError(null);
    try {
      await removeMutation({
        expectedOrgId,
        automationId: detail!.id,
      });
      await navigate({ to: '/workflows' });
    } catch (failure) {
      setError({ title: 'Couldn’t delete this automation', description: describeFailure(failure) });
      setPending(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={projection.status.variant} className="font-normal">
            {projection.status.label}
          </Badge>
          {projection.operation ? (
            <Badge variant="secondary" className="gap-1 font-normal">
              <CircleDot aria-hidden="true" className="size-3" />
              {projection.operation}
            </Badge>
          ) : null}
          {detail.activeRevision !== null ? (
            <span className="text-xs text-muted-foreground">
              Revision {detail.activeRevision} active
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">No revision enabled</span>
          )}
          <span className="text-xs text-muted-foreground">
            {draftSite.missing ? 'Assigned site removed' : `Assigned site: ${draftSite.label}`}
          </span>
          {siteTargets.active && siteTargets.activeDiffers ? (
            <span className="text-xs text-muted-foreground">
              {siteTargets.active.missing
                ? 'Active site removed'
                : `Active site: ${siteTargets.active.label}`}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="highlight" size="sm" asChild>
            <Link to="/workflows/$automationId/edit" params={{ automationId: detail.id }}>
              <Pencil aria-hidden="true" /> Edit
            </Link>
          </Button>
          {projection.canPause ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending !== null}
              onClick={() => void pauseAutomation()}
            >
              <Pause aria-hidden="true" /> Pause
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive"
            disabled={pending !== null}
            onClick={() => {
              setConfirmingDelete(true);
              setError(null);
            }}
            aria-expanded={confirmingDelete}
          >
            <Trash2 aria-hidden="true" /> Delete
          </Button>
        </div>
      </div>

      {error ? <ErrorNotice title={error.title} description={error.description} /> : null}

      {confirmingDelete ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
          <p className="text-sm font-medium text-foreground">Delete this automation?</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            This removes “{detail.name}”, its saved and enabled revisions, and its run history. Any
            active or queued runs stop. This can’t be undone.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void deleteAutomation()}
              disabled={pending !== null}
            >
              {pending === 'delete' ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" className="size-4" />
              )}
              {pending === 'delete' ? 'Deleting…' : 'Delete automation'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingDelete(false)}
              disabled={pending !== null}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {!detail.ready && detail.status === 'enabled' ? (
        <Alert variant="warning">
          <AlertTitle>This automation needs attention</AlertTitle>
          <AlertDescription>
            An enabled connection, its credential, or the assigned site changed. Edit this
            automation, choose an available site if needed, regenerate the plan, and save the new
            revision to enable it.
          </AlertDescription>
        </Alert>
      ) : null}

      {draftSite.missing || activeSite?.missing ? (
        <Alert variant="warning">
          <AlertTitle>Assigned site removed</AlertTitle>
          <AlertDescription>
            {draftSite.missing ? (
              <p>
                Saved revision {detail.draft.revision} targets a site that no longer exists, so its
                preview is unavailable and it cannot be enabled or run. Edit this automation to
                choose an available site or All sites.
              </p>
            ) : null}
            {activeSite?.missing ? (
              <p>
                Enabled revision {detail.activeRevision ?? ''} targets a site that no longer exists
                and no longer dispatches captures. Edit this automation to choose an available site
                or All sites and save a new revision to enable it.
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {legacyDraft ? (
        <Alert variant="warning">
          <AlertTitle>Older automation draft ignored</AlertTitle>
          <AlertDescription>
            This draft is retired and never dispatches. Edit it to generate and save a current plan;
            nothing is converted or replayed automatically.
          </AlertDescription>
        </Alert>
      ) : null}

      {detail.status === 'paused' ? (
        <Alert>
          <AlertTitle>Paused</AlertTitle>
          <AlertDescription>
            New recordings will not start this automation. Edit this automation and save a revision
            to enable it again.
          </AlertDescription>
        </Alert>
      ) : null}

      {projection.canApprove && preview ? (
        <div className="space-y-2 rounded-xl border border-highlight/40 bg-highlight/10 px-4 py-3">
          <p className="text-sm font-medium">Enable this exact saved revision</p>
          <p className="text-xs leading-5 text-muted-foreground">
            Enabling publishes revision {preview.revision} for {previewSiteLabel} with its current
            connection pins. A changed plan, connection, credential, or site requires saving again.
            {detail.activeRevision !== null && detail.activeRevision !== preview.revision
              ? ` Revision ${detail.activeRevision} stays enabled until this succeeds.`
              : ''}
          </p>
          <Button
            type="button"
            size="sm"
            disabled={pending !== null}
            onClick={() => void enableRevision()}
          >
            <Play aria-hidden="true" /> Enable revision
          </Button>
        </div>
      ) : null}

      <section aria-labelledby="automation-canvas-heading" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="automation-canvas-heading" className="font-serif text-xl font-semibold">
              {detail.canvas?.source === 'active' ? 'Active exact workflow' : 'Saved workflow'}
            </h2>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
              {detail.canvas?.source === 'active'
                ? 'This is the plan the enabled revision runs. Every step and argument is exact.'
                : 'This is the latest saved draft. It runs only after it is explicitly enabled.'}
            </p>
          </div>
          {detail.canvas ? (
            <Badge variant="outline" className="font-normal">
              {detail.canvas.source === 'active' ? 'Enabled revision' : 'Draft revision'}
            </Badge>
          ) : null}
        </div>

        {detail.canvas ? (
          <WorkflowCanvas framed plan={detail.canvas.plan} steps={detail.canvas.steps} />
        ) : (
          <StatePanel
            icon={Workflow}
            tone="dashed"
            title={legacyDraft ? 'This retired draft has no plan' : 'No saved plan yet'}
            description={
              legacyDraft
                ? 'Edit this automation to generate and save a current plan. Nothing is converted or replayed automatically.'
                : 'Edit this automation to generate and save an exact plan.'
            }
          />
        )}
      </section>

      <RecentRuns runs={projection.runs} steps={detail.canvas?.steps ?? []} defaultOpen />
    </div>
  );
}

export function AutomationDetailPage({
  expectedOrgId,
  automationId,
  workspaceName,
  isAdmin,
}: {
  expectedOrgId: string;
  automationId: string;
  workspaceName: string;
  isAdmin: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const typedId = automationId as Id<'sessionAutomations'>;
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <PageBackLink to="/workflows">All automations</PageBackLink>
        <PageHeading eyebrow={workspaceName} title="Automation" />
      </div>
      {isAdmin ? (
        <AutomationDetailData
          key={`${expectedOrgId}-${automationId}-${attempt}`}
          expectedOrgId={expectedOrgId}
          automationId={typedId}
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
