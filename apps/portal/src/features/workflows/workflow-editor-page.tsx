import { Link } from '@tanstack/react-router';
import { useQuery_experimental } from 'convex/react';
import { ArrowLeft, LockKeyhole } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import type { Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import type { IntegrationsOverview } from '@/features/integrations/types';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import { AutomationEditor } from './workflow-editor';

function EditorSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="space-y-4">
      <span className="sr-only">Loading automation editor</span>
      <Skeleton className="h-20 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

function EditorShell({
  title,
  description,
  automationId,
  children,
}: {
  title: string;
  description: string;
  automationId: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Automations"
        title={title}
        description={description}
        actions={
          <Button variant="ghost" asChild>
            {automationId ? (
              <Link to="/workflows/$automationId" params={{ automationId }}>
                <ArrowLeft aria-hidden="true" /> Back to automation
              </Link>
            ) : (
              <Link to="/workflows">
                <ArrowLeft aria-hidden="true" /> All automations
              </Link>
            )}
          </Button>
        }
      />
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

  if (!isAdmin) {
    return (
      <EditorShell
        title="New automation"
        description="Only workspace owners and admins can create automations."
        automationId={null}
      >
        <StatePanel
          icon={LockKeyhole}
          title="Automations are admin-only"
          description="Ask an owner or admin for access."
        />
      </EditorShell>
    );
  }

  if (integrations.status === 'error') {
    const error = toPortalError(integrations.error);
    return (
      <EditorShell title="New automation" description="" automationId={null}>
        {error.code === 'workspace_changed' ? (
          <WorkspaceSwitching />
        ) : (
          <ErrorNotice
            title="Couldn’t load integrations"
            description={error.message}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        )}
      </EditorShell>
    );
  }

  if (integrations.status === 'pending') {
    return (
      <EditorShell title="New automation" description="" automationId={null}>
        <EditorSkeleton />
      </EditorShell>
    );
  }

  if (!integrations.data) {
    return (
      <EditorShell title="New automation" description="" automationId={null}>
        <WorkspaceSwitching />
      </EditorShell>
    );
  }

  return (
    <EditorShell
      title="New automation"
      description="A guided walkthrough: name it, choose models and tools, then review and save."
      automationId={null}
    >
      <AutomationEditor
        key={`${expectedOrgId}-${attempt}`}
        expectedOrgId={expectedOrgId}
        integrations={integrations.data as IntegrationsOverview}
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

  if (detail.status === 'error' || integrations.status === 'error') {
    const problem = toPortalError(
      detail.status === 'error'
        ? detail.error
        : integrations.status === 'error'
          ? integrations.error
          : null,
    );
    return problem.code === 'workspace_changed' ? (
      <WorkspaceSwitching />
    ) : (
      <ErrorNotice title="Couldn’t load the editor" description={problem.message} />
    );
  }

  if (detail.status === 'pending' || integrations.status === 'pending') {
    return <EditorSkeleton />;
  }

  if (!detail.data || !integrations.data) {
    return <WorkspaceSwitching />;
  }

  return (
    <AutomationEditor
      expectedOrgId={expectedOrgId}
      integrations={integrations.data as IntegrationsOverview}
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
      <EditorShell
        title="Edit automation"
        description="Only workspace owners and admins can edit automations."
        automationId={automationId}
      >
        <StatePanel
          icon={LockKeyhole}
          title="Automations are admin-only"
          description="Ask an owner or admin for access."
        />
      </EditorShell>
    );
  }

  return (
    <EditorShell
      title="Edit automation"
      description="The guided walkthrough loads this automation's saved data. Saving never enables it."
      automationId={automationId}
    >
      <EditAutomationData
        expectedOrgId={expectedOrgId}
        automationId={automationId as Id<'sessionAutomations'>}
      />
    </EditorShell>
  );
}
