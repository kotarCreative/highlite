import { useConvexAuth, useMutation, useQuery_experimental } from 'convex/react';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/features/backend/api';
import { toPortalError, type PortalError } from '@/features/backend/errors';
import { BrandWordmark } from '@/features/portal/brand';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';

export function PortalLoading() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-4" role="status" aria-live="polite">
        <BrandWordmark />
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          Loading Highlite…
        </div>
      </div>
    </div>
  );
}

function WorkspaceSkeleton({ label }: { label: string }) {
  return (
    <div className="space-y-6" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b pb-5"
        aria-hidden="true"
      >
        <div className="min-w-0 max-w-prose space-y-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-10 w-64 max-w-full" />
        </div>
        <Skeleton className="h-9 w-32 rounded-md" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3" aria-hidden="true">
        <Skeleton className="h-7 w-48 max-w-full" />
        <Skeleton className="h-9 w-36 rounded-md" />
      </div>

      <div
        className="divide-y divide-border rounded-xl border border-border bg-card"
        aria-hidden="true"
      >
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-start gap-3">
              <Skeleton className="mt-0.5 size-9 shrink-0 rounded-lg" />
              <div className="min-w-0 space-y-2">
                <Skeleton className="h-5 w-44 max-w-full" />
                <Skeleton className="h-4 w-64 max-w-full" />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-8 w-24 rounded-md" />
              <Skeleton className="h-8 w-16 rounded-md" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function AuthNotReady() {
  return (
    <ErrorNotice
      className="mx-auto max-w-xl"
      title="We couldn’t confirm your session"
      description="Your sign-in succeeded, but the workspace connection isn’t ready. Reload the page. If this keeps happening, ask an administrator to check the deployment."
      onRetry={() => window.location.reload()}
      retryLabel="Reload"
    />
  );
}

function WorkspaceError({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: PortalError;
  onRetry: () => void;
}) {
  return (
    <ErrorNotice
      className="mx-auto max-w-xl"
      title={title}
      description={error.message}
      onRetry={onRetry}
    />
  );
}

type BootstrapPhase = 'pending' | 'done' | 'changed' | 'error';

/**
 * First-visit bootstrap only.
 *
 * This component is mounted when `workspaces.current` explicitly reports that
 * the signed organization has no workspace record yet. Ordinary visits never
 * mount it, so a ready workspace does not run a mutation effect. The workspace
 * query reactively flips to ready after the idempotent ensure succeeds.
 */
function WorkspaceBootstrap({ orgId, onRetry }: { orgId: string; onRetry: () => void }) {
  const ensure = useMutation(api.workspaces.ensure);
  const started = useRef(false);
  const [phase, setPhase] = useState<BootstrapPhase>('pending');
  const [ensureError, setEnsureError] = useState<PortalError | null>(null);

  useEffect(() => {
    if (started.current) {
      return;
    }

    // Create the workspace once per mounted organization. `workspaces.ensure`
    // is idempotent, so a retry or a concurrent first visit cannot duplicate it.
    started.current = true;

    ensure({ expectedOrgId: orgId })
      .then(() => {
        setPhase('done');
      })
      .catch((error: unknown) => {
        const mapped = toPortalError(error);
        if (mapped.code === 'workspace_changed') {
          setPhase('changed');
          return;
        }
        setEnsureError(mapped);
        setPhase('error');
      });
  }, [ensure, orgId]);

  if (phase === 'changed') {
    return (
      <WorkspaceSwitching
        detail="The workspace changed before setup finished. Nothing was saved."
        onRetry={onRetry}
      />
    );
  }

  if (phase === 'error' && ensureError) {
    return <WorkspaceError title="Workspace unavailable" error={ensureError} onRetry={onRetry} />;
  }

  return <WorkspaceSkeleton label="Preparing the workspace record" />;
}

/**
 * Tenant gate for organization-scoped screens.
 *
 * `workspaces.current` validates the signed session and current membership and
 * returns `null` while the session's organization does not match the UI's
 * assertion. Only an explicit `{ ready: false }` result mounts the first-visit
 * bootstrap, so an empty embed list is never used as a workspace signal.
 */
function WorkspaceClaimsBoundary({
  orgId,
  onRetry,
  children,
}: {
  orgId: string;
  onRetry: () => void;
  children: ReactNode;
}) {
  const readiness = useQuery_experimental({
    query: api.workspaces.current,
    args: { expectedOrgId: orgId },
  });

  if (readiness.status === 'pending') {
    return <WorkspaceSkeleton label="Checking the signed workspace" />;
  }

  if (readiness.status === 'error') {
    const mapped = toPortalError(readiness.error);
    if (mapped.code === 'workspace_changed') {
      return <WorkspaceSwitching />;
    }
    return <WorkspaceError title="Workspace unavailable" error={mapped} onRetry={onRetry} />;
  }

  if (readiness.data === null) {
    return <WorkspaceSwitching />;
  }

  if (!readiness.data.ready) {
    return <WorkspaceBootstrap key={orgId} orgId={orgId} onRetry={onRetry} />;
  }

  return <>{children}</>;
}

/**
 * Convex-auth gate for organization-scoped screens.
 *
 * The route keeps this boundary keyed by the active Better Auth organization. Retry
 * remounts only the data subtree; it does not reconnect or recreate the Convex
 * client.
 */
export function WorkspaceBoundary({ orgId, children }: { orgId: string; children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const [attempt, setAttempt] = useState(0);

  if (isLoading) {
    return <WorkspaceSkeleton label="Connecting to your workspace" />;
  }

  if (!isAuthenticated) {
    return <AuthNotReady />;
  }

  return (
    <WorkspaceClaimsBoundary
      key={`${orgId}:${attempt}`}
      orgId={orgId}
      onRetry={() => setAttempt((current) => current + 1)}
    >
      {children}
    </WorkspaceClaimsBoundary>
  );
}
