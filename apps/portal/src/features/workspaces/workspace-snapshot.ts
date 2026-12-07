import { isWorkspaceAdmin, workspaceRoleLabel } from '@/features/workspaces/roles';

/**
 * Coherence policy for the four Better Auth reads that make up a workspace
 * session.
 *
 * `activeOrganizationId` on the live session is the only authority for which
 * workspace is selected. The full organization and current member are fetched
 * by separate hooks and can briefly still describe the previous workspace after
 * a switch. This module keeps that race behind one decision: data that does not
 * belong to the authoritative id is never exposed as the active workspace.
 */

export type WorkspaceStatus =
  | 'loading'
  | 'signed-out'
  | 'session-error'
  | 'email-unverified'
  | 'organizations-error'
  | 'no-organizations'
  | 'needs-selection'
  | 'workspace-error'
  | 'switching'
  | 'ready';

export interface WorkspaceSessionSlice<TUser extends { emailVerified?: boolean | null }> {
  user: TUser | null;
  activeOrganizationId: string | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
  /** Keep the public landing mounted across background reads, never the private workspace. */
  lastReadWasSignedOut?: boolean;
}

export interface WorkspaceQuerySlice<TData> {
  data: TData | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
}

export interface WorkspaceSnapshotInput<
  TUser extends { emailVerified?: boolean | null },
  TOrganization extends { id: string; name: string },
  TActiveOrganization extends { id: string; name: string },
  TMember extends { organizationId: string; role: string },
> {
  session: WorkspaceSessionSlice<TUser>;
  organizations: WorkspaceQuerySlice<TOrganization[]>;
  activeOrganization: WorkspaceQuerySlice<TActiveOrganization>;
  activeMember: WorkspaceQuerySlice<TMember>;
}

export interface WorkspaceSnapshot<
  TUser extends { emailVerified?: boolean | null },
  TOrganization extends { id: string; name: string },
  TActiveOrganization extends { id: string; name: string },
  TMember extends { organizationId: string; role: string },
> {
  status: WorkspaceStatus;
  user: TUser | null;
  activeOrganizationId: string | null;
  organizations: TOrganization[] | null;
  /** The active list entry, or the coherent full organization. Never another workspace. */
  organizationName: string | null;
  /** Full organization only when its id matches the session's active id. */
  activeOrganization: TActiveOrganization | null;
  /** Current member only when its organizationId matches the session's active id. */
  member: TMember | null;
  role: string | null;
  roleLabel: string | null;
  isAdmin: boolean;
  isPending: boolean;
  isRefetching: boolean;
  sessionError: unknown;
  organizationsError: unknown;
  activeOrganizationError: unknown;
  activeMemberError: unknown;
  /**
   * Recovery hints for the hook's refresh effect. They are true only when a
   * resolved slice still describes another organization; they are never used
   * for rendering.
   */
  organizationsOutOfSync: boolean;
  organizationOutOfSync: boolean;
  memberOutOfSync: boolean;
}

/**
 * Resolve the raw Better Auth slices into one coherent workspace snapshot.
 *
 * A missing or mismatched slice keeps the snapshot in `switching` rather than
 * falling back to stale data. Controls, labels, rosters, and effects should
 * read only the guarded fields from this result.
 */
export function resolveWorkspaceSnapshot<
  TUser extends { emailVerified?: boolean | null },
  TOrganization extends { id: string; name: string },
  TActiveOrganization extends { id: string; name: string },
  TMember extends { organizationId: string; role: string },
>(
  input: WorkspaceSnapshotInput<TUser, TOrganization, TActiveOrganization, TMember>,
): WorkspaceSnapshot<TUser, TOrganization, TActiveOrganization, TMember> {
  const { session, organizations, activeOrganization, activeMember } = input;

  const activeId = session.activeOrganizationId;
  const user = session.user;
  const organizationList = organizations.data;
  const listedActiveOrganization =
    activeId === null
      ? null
      : (organizationList?.find((organization) => organization.id === activeId) ?? null);

  const activeOrganizationData =
    activeId !== null && activeOrganization.data?.id === activeId ? activeOrganization.data : null;
  const matchedMember =
    activeId !== null && activeMember.data?.organizationId === activeId ? activeMember.data : null;

  const organizationsOutOfSync =
    activeId !== null &&
    organizationList !== null &&
    !organizations.isPending &&
    !organizations.error &&
    listedActiveOrganization === null;
  const organizationOutOfSync =
    listedActiveOrganization !== null &&
    !activeOrganization.isPending &&
    !activeOrganization.error &&
    activeOrganizationData === null;
  const memberOutOfSync =
    listedActiveOrganization !== null &&
    !activeMember.isPending &&
    !activeMember.error &&
    matchedMember === null;

  let status: WorkspaceStatus;

  if (!user && session.lastReadWasSignedOut) {
    status = 'signed-out';
  } else if (session.isPending && !user) {
    status = 'loading';
  } else if (session.error && !user) {
    status = 'session-error';
  } else if (!user) {
    status = 'signed-out';
  } else if (user.emailVerified !== true) {
    status = 'email-unverified';
  } else if (session.isPending) {
    status = 'loading';
  } else if (organizations.error || organizations.isPending || organizationList === null) {
    status = organizations.error ? 'organizations-error' : 'loading';
  } else if (organizationList.length === 0) {
    // An active id with an empty list is a stale read, not onboarding. Waiting
    // avoids silently selecting or creating a different workspace.
    status = activeId === null ? 'no-organizations' : 'switching';
  } else if (activeId === null) {
    status = 'needs-selection';
  } else if (listedActiveOrganization === null) {
    // The session selected an organization the list has not caught up with.
    // Refresh the list instead of auto-selecting a different workspace.
    status = 'switching';
  } else if (activeOrganization.error || activeMember.error) {
    status = 'workspace-error';
  } else if (activeOrganizationData === null || matchedMember === null) {
    status = 'switching';
  } else {
    status = 'ready';
  }

  // Only a fully coherent workspace exposes its roster, member, role, or
  // admin bit. A switching or non-workspace phase keeps those fields empty so
  // a consumer that forgets to check `status` still cannot render another
  // workspace's data.
  const isReady = status === 'ready';
  const role = isReady && matchedMember ? matchedMember.role : null;
  const organizationName =
    listedActiveOrganization === null
      ? null
      : isReady && activeOrganizationData
        ? activeOrganizationData.name
        : listedActiveOrganization.name;

  return {
    status,
    user,
    activeOrganizationId: activeId,
    organizations: organizationList,
    organizationName,
    activeOrganization: isReady ? activeOrganizationData : null,
    member: isReady ? matchedMember : null,
    role,
    roleLabel: role === null ? null : workspaceRoleLabel(role),
    isAdmin: isReady && isWorkspaceAdmin(role),
    isPending: status === 'loading',
    isRefetching:
      session.isRefetching ||
      organizations.isRefetching ||
      activeOrganization.isRefetching ||
      activeMember.isRefetching,
    sessionError: session.error,
    organizationsError: organizations.error,
    activeOrganizationError: activeOrganization.error,
    activeMemberError: activeMember.error,
    organizationsOutOfSync,
    organizationOutOfSync,
    memberOutOfSync,
  };
}
