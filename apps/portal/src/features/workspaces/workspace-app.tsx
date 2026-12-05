import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { PortalShell } from '@/components/portal/portal-shell';
import { authErrorMessage } from '@/features/auth/auth-errors';
import { EmailVerificationPanel } from '@/features/auth/email-verification-panel';
import { SignedOutLanding } from '@/features/landing/signed-out-landing';
import { workspaceRoleLabel } from '@/features/workspaces/roles';
import { WorkspaceOnboarding } from '@/features/workspaces/workspace-onboarding';
import { PortalLoading, WorkspaceBoundary } from '@/features/workspaces/workspace-boundary';
import { WorkspaceFirstSiteSetup, useWorkspaceSetup } from '@/features/workspaces/workspace-setup';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import { activateWorkspace } from '@/features/workspaces/workspace-activation';
import {
  useWorkspaceSession,
  type WorkspaceOrganization,
} from '@/features/workspaces/use-workspace-session';
import { authClient } from '@/lib/auth-client';

export interface WorkspaceAppContext {
  orgId: string;
  organizationName: string;
  role: string | readonly string[] | null;
  roleLabel: string;
  isAdmin: boolean;
  userEmail: string;
}

interface WorkspaceAppProps {
  children: (context: WorkspaceAppContext) => ReactNode;
}

function WorkspaceAccessError({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <ErrorNotice
      className="mx-auto max-w-xl"
      title={title}
      description={message}
      onRetry={onRetry}
    />
  );
}

/**
 * Selects the first organization only after the session is hydrated and the
 * organization list is known. This is a server-backed change, not a local
 * override: `activeOrganizationId` is re-read from the session afterwards.
 */
function AutoSelectWorkspace({
  organizations,
  onRetry,
}: {
  organizations: WorkspaceOrganization[];
  onRetry: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    // Auto-selection omits the explicit refresh: the session hook reacts to
    // the new active organization, and no navigation follows this effect.
    void activateWorkspace(
      organizations[0].id,
      {
        setActive: (organizationId) => authClient.organization.setActive({ organizationId }),
      },
      { failureMessage: 'We couldn’t open your workspace. Try again.' },
    ).then((result) => {
      if (!cancelled && !result.ok) {
        setError(result.message);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [organizations, attempt]);

  if (error) {
    return (
      <WorkspaceAccessError
        title="Workspace unavailable"
        message={error}
        onRetry={() => {
          setError(null);
          setAttempt((current) => current + 1);
          onRetry();
        }}
      />
    );
  }

  return <WorkspaceSwitching detail="Opening your workspace…" />;
}

/**
 * Signed-in application boundary shared by the embed and team routes.
 *
 * Tenant data is rendered only after the live session names an active
 * organization and both the full organization and current member have
 * resolved to that same id. The data subtree is keyed by the active
 * organization so a switch unmounts the previous workspace immediately; the
 * Convex list query also returns `null` until the signed token catches up.
 */
export function WorkspaceApp({ children }: WorkspaceAppProps) {
  const session = useWorkspaceSession();
  const setup = useWorkspaceSetup();

  // First-site setup outlives the organization status change that unmounts the
  // create card. A failure stays here with its retry instead of falling
  // through to the new workspace without a first site.
  if (setup.state.status !== 'idle') {
    return <WorkspaceFirstSiteSetup />;
  }

  switch (session.status) {
    case 'loading':
      return <PortalLoading />;

    case 'session-error':
      return (
        <div className="flex min-h-dvh items-center justify-center bg-background px-4">
          <div className="w-full max-w-xl">
            <WorkspaceAccessError
              title="We couldn’t load your session"
              message={authErrorMessage(session.sessionError)}
              onRetry={() => {
                void session.refetchAll();
              }}
            />
          </div>
        </div>
      );

    case 'signed-out':
      return <SignedOutLanding />;

    case 'email-unverified':
      return (
        <PortalShell>
          <div className="mx-auto max-w-xl">
            <EmailVerificationPanel email={session.user?.email ?? ''} />
          </div>
        </PortalShell>
      );

    case 'organizations-error':
      return (
        <PortalShell>
          <WorkspaceAccessError
            title="We couldn’t load your workspaces"
            message={authErrorMessage(session.organizationsError)}
            onRetry={() => {
              void session.refetchAll();
            }}
          />
        </PortalShell>
      );

    case 'no-organizations':
      return (
        <PortalShell>
          <WorkspaceOnboarding />
        </PortalShell>
      );

    case 'needs-selection': {
      const organizations = session.organizations ?? [];
      if (organizations.length === 0) return <PortalLoading />;
      return (
        <PortalShell>
          <AutoSelectWorkspace
            organizations={organizations}
            onRetry={() => {
              void session.refetchAll();
            }}
          />
        </PortalShell>
      );
    }

    case 'workspace-error':
      return (
        <PortalShell>
          <WorkspaceAccessError
            title="We couldn’t load this workspace"
            message={authErrorMessage(session.activeOrganizationError ?? session.activeMemberError)}
            onRetry={() => {
              void session.refetchAll();
            }}
          />
        </PortalShell>
      );

    case 'switching':
      return (
        <PortalShell>
          <WorkspaceSwitching
            onRetry={() => {
              void session.refetchAll();
            }}
          />
        </PortalShell>
      );

    case 'ready': {
      const activeId = session.activeOrganizationId;
      const activeOrganization = session.activeOrganization;
      if (activeId === null || activeOrganization === null) {
        return <PortalLoading />;
      }

      return (
        <PortalShell>
          <WorkspaceBoundary key={activeId} orgId={activeId}>
            {children({
              orgId: activeId,
              organizationName: activeOrganization.name,
              role: session.role,
              roleLabel: session.roleLabel ?? workspaceRoleLabel(session.role),
              isAdmin: session.isAdmin,
              userEmail: session.user?.email ?? '',
            })}
          </WorkspaceBoundary>
        </PortalShell>
      );
    }
  }
}
