import { Link } from '@tanstack/react-router';
import { useMutation, useQuery_experimental } from 'convex/react';
import { ArrowLeft, CircleDot, LockKeyhole, Pause, Pencil, Play, Workflow } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import { projectAutomationDetail } from './workflow-detail-model';
import { WorkflowCanvas } from './workflow-canvas';
import { RecentRuns } from './workflow-runs';

function describeFailure(failure: unknown): string {
  const problem = toPortalError(failure);
  switch (problem.code) {
    case 'workspace_changed':
      return 'Workspace changed. Nothing was written.';
    case 'workflow_conflict':
      return 'The saved revision or its approval changed. Reload and approve again.';
    case 'workflow_connections_required':
      return 'A selected connection changed. Edit this automation, regenerate, and approve again.';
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
  const enableMutation = useMutation(api.sessionAutomation.enable);
  const pauseMutation = useMutation(api.sessionAutomation.pause);
  const [confirmedToken, setConfirmedToken] = useState<string | null>(null);
  const [pending, setPending] = useState<'enable' | 'pause' | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (result.status === 'error') {
    const problem = toPortalError(result.error);
    return problem.code === 'workspace_changed' ? (
      <WorkspaceSwitching />
    ) : (
      <ErrorNotice
        title="Couldn’t load this automation"
        description={
          problem.code === 'forbidden'
            ? 'Only workspace owners and admins can manage automations.'
            : problem.message
        }
        onRetry={onRetry}
      />
    );
  }

  if (result.status === 'pending') {
    return (
      <div role="status" aria-busy="true" aria-live="polite" className="space-y-4">
        <span className="sr-only">Loading automation</span>
        <Skeleton className="h-16 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }

  const detail = result.data;
  if (!detail) {
    return (
      <StatePanel
        icon={Workflow}
        title="Automation not found"
        description="It may belong to another workspace or no longer exist."
        action={
          <Button variant="outline" asChild>
            <Link to="/workflows">
              <ArrowLeft aria-hidden="true" /> All automations
            </Link>
          </Button>
        }
      />
    );
  }

  const projection = projectAutomationDetail(detail);
  const preview = detail.planPreview;
  const approvalConfirmed = preview !== undefined && confirmedToken === preview.approvalToken;
  const legacyDraft = detail.draft.revision > 0 && detail.draft.plan === undefined;

  async function enableRevision() {
    if (!preview || !approvalConfirmed || pending) return;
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
      setConfirmedToken(null);
    } catch (failure) {
      setError(describeFailure(failure));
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
      setError(describeFailure(failure));
    } finally {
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
        </div>
      </div>

      {error ? <ErrorNotice title="Couldn’t update this automation" description={error} /> : null}

      {!detail.ready && detail.status === 'enabled' ? (
        <Alert variant="warning">
          <AlertTitle>This automation needs attention</AlertTitle>
          <AlertDescription>
            An enabled connection or its credential changed. Edit this automation, regenerate the
            plan, and approve the new revision.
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
            New recordings will not start this automation. Edit and approve a saved revision to
            enable it again.
          </AlertDescription>
        </Alert>
      ) : null}

      {projection.canApprove && preview ? (
        <div className="space-y-2 rounded-xl border border-highlight/40 bg-highlight/10 px-4 py-3">
          <p className="text-sm font-medium">Approve this exact saved revision</p>
          <p className="text-xs leading-5 text-muted-foreground">
            Enabling publishes revision {preview.revision} with its current connection pins. A
            changed plan, connection, or credential requires a fresh review.
            {detail.activeRevision !== null && detail.activeRevision !== preview.revision
              ? ` Revision ${detail.activeRevision} stays enabled until this succeeds.`
              : ''}
          </p>
          <label className="flex items-start gap-2.5 text-xs leading-5">
            <input
              type="checkbox"
              checked={approvalConfirmed}
              disabled={pending !== null}
              onChange={(event) =>
                setConfirmedToken(event.target.checked ? preview.approvalToken : null)
              }
              className="mt-0.5 size-4 accent-primary"
            />
            <span>I approve running exactly the steps shown for revision {preview.revision}.</span>
          </label>
          <Button
            type="button"
            size="sm"
            disabled={pending !== null || !approvalConfirmed}
            onClick={() => void enableRevision()}
          >
            <Play aria-hidden="true" /> Approve &amp; enable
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
                : 'This is the latest saved draft. It runs only after an explicit approval and enable.'}
            </p>
          </div>
          {detail.canvas ? (
            <Badge variant="outline" className="font-normal">
              {detail.canvas.source === 'active' ? 'Enabled revision' : 'Draft revision'}
            </Badge>
          ) : null}
        </div>

        {detail.canvas ? (
          <WorkflowCanvas plan={detail.canvas.plan} steps={detail.canvas.steps} />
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
            action={
              <Button variant="outline" asChild>
                <Link to="/workflows/$automationId/edit" params={{ automationId: detail.id }}>
                  <Pencil aria-hidden="true" /> Edit automation
                </Link>
              </Button>
            }
          />
        )}
      </section>

      <RecentRuns runs={projection.runs} defaultOpen />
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
      <PageHeading
        eyebrow={workspaceName}
        title="Automation"
        description="One named automation, its exact workflow, and only its own recent runs."
        actions={
          <Button variant="ghost" asChild>
            <Link to="/workflows">
              <ArrowLeft aria-hidden="true" /> All automations
            </Link>
          </Button>
        }
      />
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
