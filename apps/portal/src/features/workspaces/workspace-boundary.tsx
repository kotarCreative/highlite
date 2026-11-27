import { useConvexAuth, useMutation, useQuery_experimental } from 'convex/react';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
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
          Loading your portal…
        </div>
      </div>
    </div>
  );
}

function WorkspaceSkeleton({ label }: { label: string }) {
  return (
    <div className="space-y-6" role="status" aria-live="polite">
      <div className="space-y-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-9 w-64 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="space-y-2">
        <span className="sr-only">{label}</span>
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          {[0, 1, 2].map((index) => (
            <Card key={index} className="gap-4">
              <CardHeader className="gap-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-56" />
              </CardHeader>
              <CardContent className="space-y-2">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-2/3" />
              </CardContent>
            </Card>
          ))}
        </div>
        <Card className="h-fit gap-4">
          <CardHeader className="gap-2">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-4 w-48" />
          </CardHeader>
          <CardContent className="space-y-3">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-9 w-28" />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function AuthNotReady() {
  return (
    <ErrorNotice
      className="mx-auto max-w-xl"
      title="We couldn’t confirm your workspace session"
      description="Better Auth signed you in, but Convex has not accepted the session token yet. Reload once; if it keeps happening, ask an admin to verify the Better Auth and Convex deployment configuration."
      onRetry={() => window.location.reload()}
      retryLabel="Reload portal"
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

type EnsurePhase = 'idle' | 'pending' | 'done' | 'changed' | 'error';

/**
 * Uses the tenant read as the signed-claim gate.
 *
 * `expectedOrgId` is only an equality assertion: the signed Better Auth organization still
 * selects the tenant on the server. A `null` list means the assertions do not
 * match yet, so this subtree renders the switching state and no tenant data.
 * Workspace creation is deferred until a matching, empty list proves that the
 * signed organization is already aligned; a stale `workspace_changed` result
 * also leaves the screen in the switching state rather than retrying in a loop.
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
  const list = useQuery_experimental({
    query: api.embeds.list,
    args: { expectedOrgId: orgId },
  });
  const ensure = useMutation(api.workspaces.ensure);
  const ensureStarted = useRef(false);
  const [ensurePhase, setEnsurePhase] = useState<EnsurePhase>('idle');
  const [ensureError, setEnsureError] = useState<PortalError | null>(null);
  const listedEmbeds = list.status === 'success' ? list.data : undefined;

  useEffect(() => {
    if (listedEmbeds === undefined || listedEmbeds === null || listedEmbeds.length > 0) {
      return;
    }
    if (ensureStarted.current) {
      return;
    }

    // The list matched the signed org and the workspace is absent (or empty).
    // Create it once per mounted org; create also ensures lazily if this is
    // skipped, so there is no retry loop here.
    ensureStarted.current = true;
    setEnsurePhase('pending');

    ensure({ expectedOrgId: orgId })
      .then(() => {
        setEnsurePhase('done');
      })
      .catch((error: unknown) => {
        const mapped = toPortalError(error);
        if (mapped.code === 'workspace_changed') {
          setEnsurePhase('changed');
          return;
        }
        setEnsureError(mapped);
        setEnsurePhase('error');
      });
  }, [ensure, listedEmbeds, orgId]);

  if (list.status === 'pending') {
    return <WorkspaceSkeleton label="Checking the signed workspace" />;
  }

  if (list.status === 'error') {
    const mapped = toPortalError(list.error);
    if (mapped.code === 'workspace_changed') {
      return <WorkspaceSwitching />;
    }
    return <WorkspaceError title="Workspace unavailable" error={mapped} onRetry={onRetry} />;
  }

  if (list.data === null) {
    return <WorkspaceSwitching />;
  }

  if (list.data.length === 0) {
    if (ensurePhase === 'changed') {
      return (
        <WorkspaceSwitching
          detail="The signed organization changed before the workspace was prepared. Nothing was written to the previous workspace."
          onRetry={onRetry}
        />
      );
    }

    if (ensurePhase === 'error' && ensureError) {
      return <WorkspaceError title="Workspace unavailable" error={ensureError} onRetry={onRetry} />;
    }

    if (ensurePhase !== 'done') {
      return <WorkspaceSkeleton label="Preparing the workspace record" />;
    }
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
