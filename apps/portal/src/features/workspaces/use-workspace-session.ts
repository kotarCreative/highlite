import { useCallback, useEffect, useRef } from 'react';

import { authClient } from '@/lib/auth-client';
import {
  resolveWorkspaceSnapshot,
  type WorkspaceSnapshot,
} from '@/features/workspaces/workspace-snapshot';

type SessionQuery = ReturnType<typeof authClient.useSession>;
type OrganizationListQuery = ReturnType<typeof authClient.useListOrganizations>;
type ActiveOrganizationQuery = ReturnType<typeof authClient.useActiveOrganization>;
type ActiveMemberQuery = ReturnType<typeof authClient.useActiveMember>;

export type SessionUser = NonNullable<NonNullable<SessionQuery['data']>['user']>;
export type WorkspaceOrganization = NonNullable<OrganizationListQuery['data']>[number];
export type ActiveWorkspaceOrganization = NonNullable<ActiveOrganizationQuery['data']>;
export type ActiveWorkspaceMember = NonNullable<ActiveMemberQuery['data']>;

export type WorkspaceSessionState = WorkspaceSnapshot<
  SessionUser,
  WorkspaceOrganization,
  ActiveWorkspaceOrganization,
  ActiveWorkspaceMember
> & {
  refetchAll: () => Promise<void>;
};

/** Coalesce focus refreshes shared by the several components that read the session. */
const FOCUS_REFRESH_INTERVAL_MS = 20_000;
let lastFocusRefreshAt = 0;

function useRefreshOnFocus(refetchAll: () => Promise<void>) {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusRefreshAt < FOCUS_REFRESH_INTERVAL_MS) return;
      lastFocusRefreshAt = now;
      void refetchAll();
    };

    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refetchAll]);
}

/**
 * One read model for the signed session and its active workspace.
 *
 * The selected organization comes from the live session
 * (`activeOrganizationId`), never from local storage or a URL value. The full
 * organization and current member are separate Better Auth reads that can lag
 * a switch; `resolveWorkspaceSnapshot` hides any slice that still belongs to
 * another organization. A `null` organization list means the auth state is
 * still in flight; the gate treats that as a loading/switching state rather
 * than "no workspaces" so a stale frame can never render another
 * organization's name, members, invitations, role, or admin controls.
 */
export function useWorkspaceSession(): WorkspaceSessionState {
  const session = authClient.useSession();
  const organizationsQuery = authClient.useListOrganizations();
  const activeOrganizationQuery = authClient.useActiveOrganization();
  const activeMemberQuery = authClient.useActiveMember();
  const user = session.data?.user ?? null;
  const lastReadWasSignedOut = useRef(false);
  useEffect(() => {
    if (!session.isPending && !session.error) lastReadWasSignedOut.current = user === null;
  }, [session.isPending, session.error, user]);

  const sessionRefetch = session.refetch;
  const organizationsRefetch = organizationsQuery.refetch;
  const activeOrganizationRefetch = activeOrganizationQuery.refetch;
  const activeMemberRefetch = activeMemberQuery.refetch;

  const refetchAll = useCallback(async () => {
    await Promise.allSettled([
      sessionRefetch(),
      organizationsRefetch(),
      activeOrganizationRefetch(),
      activeMemberRefetch(),
    ]);
  }, [activeMemberRefetch, activeOrganizationRefetch, organizationsRefetch, sessionRefetch]);

  const snapshot = resolveWorkspaceSnapshot({
    session: {
      user,
      activeOrganizationId: session.data?.session?.activeOrganizationId ?? null,
      isPending: session.isPending,
      isRefetching: session.isRefetching,
      error: session.error,
      lastReadWasSignedOut: lastReadWasSignedOut.current,
    },
    organizations: {
      data: organizationsQuery.data,
      isPending: organizationsQuery.isPending,
      isRefetching: organizationsQuery.isRefetching,
      error: organizationsQuery.error,
    },
    activeOrganization: {
      data: activeOrganizationQuery.data,
      isPending: activeOrganizationQuery.isPending,
      isRefetching: activeOrganizationQuery.isRefetching,
      error: activeOrganizationQuery.error,
    },
    activeMember: {
      data: activeMemberQuery.data,
      isPending: activeMemberQuery.isPending,
      isRefetching: activeMemberQuery.isRefetching,
      error: activeMemberQuery.error,
    },
  });

  useRefreshOnFocus(refetchAll);

  // If a resolved slice still describes another organization, try exactly once
  // for that observed pair. The key guard keeps a failing or eventually
  // consistent server from turning recovery into a refetch loop; a later
  // switch or a focus refresh produces a new key.
  const recoveryKey = [
    snapshot.activeOrganizationId ?? '',
    activeOrganizationQuery.data?.id ?? '',
    activeMemberQuery.data?.organizationId ?? '',
    snapshot.organizationsOutOfSync ? 'list' : '',
    snapshot.organizationOutOfSync ? 'org' : '',
    snapshot.memberOutOfSync ? 'member' : '',
  ].join('|');
  const attemptedRecovery = useRef<string | null>(null);

  useEffect(() => {
    const needsRecovery =
      snapshot.organizationsOutOfSync || snapshot.organizationOutOfSync || snapshot.memberOutOfSync;
    if (!needsRecovery) {
      attemptedRecovery.current = null;
      return;
    }
    if (
      organizationsQuery.isRefetching ||
      activeOrganizationQuery.isRefetching ||
      activeMemberQuery.isRefetching
    ) {
      return;
    }
    if (attemptedRecovery.current === recoveryKey) return;

    attemptedRecovery.current = recoveryKey;
    if (snapshot.organizationsOutOfSync) void organizationsRefetch();
    if (snapshot.organizationOutOfSync) void activeOrganizationRefetch();
    if (snapshot.memberOutOfSync) void activeMemberRefetch();
  }, [
    organizationsQuery.isRefetching,
    activeOrganizationQuery.isRefetching,
    activeMemberQuery.isRefetching,
    organizationsRefetch,
    activeOrganizationRefetch,
    activeMemberRefetch,
    recoveryKey,
    snapshot.memberOutOfSync,
    snapshot.organizationOutOfSync,
    snapshot.organizationsOutOfSync,
  ]);

  return { ...snapshot, refetchAll };
}
