import { describe, expect, it } from 'vitest';

import {
  resolveWorkspaceSnapshot,
  type WorkspaceQuerySlice,
  type WorkspaceSnapshotInput,
} from '@/features/workspaces/workspace-snapshot';

interface TestUser {
  id: string;
  email: string;
  emailVerified: boolean;
}

interface TestOrganization {
  id: string;
  name: string;
  slug: string;
}

interface TestActiveOrganization extends TestOrganization {
  members: Array<{ id: string; userId: string; role: string }>;
  invitations: Array<{ id: string; email: string; role: string; status: string }>;
}

interface TestMember {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
}

const user: TestUser = {
  id: 'user-1',
  email: 'owner@example.com',
  emailVerified: true,
};

const orgA: TestOrganization = { id: 'org-a', name: 'Alpha', slug: 'alpha' };
const orgB: TestOrganization = { id: 'org-b', name: 'Beta', slug: 'beta' };

const activeOrgA: TestActiveOrganization = {
  ...orgA,
  members: [
    { id: 'member-a', userId: 'user-1', role: 'owner' },
    { id: 'member-a-2', userId: 'user-2', role: 'member' },
  ],
  invitations: [{ id: 'invite-a', email: 'alpha@example.com', role: 'member', status: 'pending' }],
};

const activeOrgB: TestActiveOrganization = {
  ...orgB,
  members: [{ id: 'member-b', userId: 'user-1', role: 'member' }],
  invitations: [],
};

const memberA: TestMember = {
  id: 'member-a',
  organizationId: 'org-a',
  userId: 'user-1',
  role: 'owner',
};

const memberB: TestMember = {
  id: 'member-b',
  organizationId: 'org-b',
  userId: 'user-1',
  role: 'owner',
};

function query<T>(data: T | null, overrides: Partial<WorkspaceQuerySlice<T>> = {}) {
  return {
    data,
    isPending: data === null,
    isRefetching: false,
    error: null,
    ...overrides,
  } satisfies WorkspaceQuerySlice<T>;
}

function snapshotInput(
  overrides: Partial<
    WorkspaceSnapshotInput<TestUser, TestOrganization, TestActiveOrganization, TestMember>
  > = {},
): WorkspaceSnapshotInput<TestUser, TestOrganization, TestActiveOrganization, TestMember> {
  return {
    session: {
      user,
      activeOrganizationId: 'org-b',
      isPending: false,
      isRefetching: false,
      error: null,
    },
    organizations: query([orgA, orgB]),
    activeOrganization: query(activeOrgB),
    activeMember: query(memberB),
    ...overrides,
  };
}

describe('workspace snapshot coherence', () => {
  it.each([
    { isPending: true, isRefetching: true, error: null, initial: 'loading' },
    {
      isPending: false,
      isRefetching: false,
      error: new Error('Offline'),
      initial: 'session-error',
    },
  ])('keeps the resolved public landing mounted during a background session check', (check) => {
    const { initial, ...flags } = check;
    const session = { ...flags, user: null, activeOrganizationId: null };
    expect(resolveWorkspaceSnapshot(snapshotInput({ session })).status).toBe(initial);
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({ session: { ...session, lastReadWasSignedOut: true } }),
    );
    expect(snapshot.status).toBe('signed-out');
    expect(snapshot.member).toBeNull();
    expect(snapshot.isAdmin).toBe(false);
  });

  it('leaves the public landing when a background check finds a signed-in session', () => {
    const input = snapshotInput();
    input.session.lastReadWasSignedOut = true;
    expect(resolveWorkspaceSnapshot(input).status).toBe('ready');
  });

  it('exposes the active organization and member when both match the session', () => {
    const snapshot = resolveWorkspaceSnapshot(snapshotInput());

    expect(snapshot.status).toBe('ready');
    expect(snapshot.activeOrganizationId).toBe('org-b');
    expect(snapshot.organizationName).toBe('Beta');
    expect(snapshot.activeOrganization).toBe(activeOrgB);
    expect(snapshot.member).toBe(memberB);
    expect(snapshot.role).toBe('owner');
    expect(snapshot.roleLabel).toBe('Owner');
    expect(snapshot.isAdmin).toBe(true);
    expect(snapshot.organizationOutOfSync).toBe(false);
    expect(snapshot.memberOutOfSync).toBe(false);
  });

  it('never exposes the previous roster, invitations, or role after a switch', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        activeOrganization: query(activeOrgA, { isPending: false }),
        activeMember: query(memberA, { isPending: false }),
      }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
    expect(snapshot.isAdmin).toBe(false);
    expect(snapshot.organizationOutOfSync).toBe(true);
    expect(snapshot.memberOutOfSync).toBe(true);
    // The authoritative list still names the target workspace, but no stale
    // members or invitations travel with it.
    expect(snapshot.organizationName).toBe('Beta');
  });

  it('hides a lagging member and its role even when the full organization is current', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({ activeMember: query(memberA, { isPending: false }) }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
    expect(snapshot.roleLabel).toBeNull();
    expect(snapshot.isAdmin).toBe(false);
    expect(snapshot.memberOutOfSync).toBe(true);
    expect(snapshot.organizationOutOfSync).toBe(false);
  });

  it('hides a lagging full organization even when the member is current', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({ activeOrganization: query(activeOrgA, { isPending: false }) }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.organizationName).toBe('Beta');
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
    expect(snapshot.organizationOutOfSync).toBe(true);
    expect(snapshot.memberOutOfSync).toBe(false);
  });

  it('matches membership by organizationId rather than an overlapping row id', () => {
    const misleadingMember: TestMember = {
      id: 'org-b',
      organizationId: 'org-a',
      userId: 'user-1',
      role: 'owner',
    };
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({ activeMember: query(misleadingMember, { isPending: false }) }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
    expect(snapshot.isAdmin).toBe(false);
  });

  it('does not render stale slices while the new reads are still pending', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        activeOrganization: query(null, { isPending: true }),
        activeMember: query(null, { isPending: true }),
      }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
    expect(snapshot.organizationOutOfSync).toBe(false);
    expect(snapshot.memberOutOfSync).toBe(false);
  });

  it('requires a new selection when the session has no known active organization', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        session: {
          user,
          activeOrganizationId: null,
          isPending: false,
          isRefetching: false,
          error: null,
        },
        activeOrganization: query(activeOrgA),
        activeMember: query(memberA),
      }),
    );

    expect(snapshot.status).toBe('needs-selection');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
    expect(snapshot.organizationName).toBeNull();
  });

  it('waits instead of auto-selecting when the active id is missing from the list', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        organizations: query([orgA]),
        activeOrganization: query(activeOrgB),
        activeMember: query(memberB),
      }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.organizationName).toBeNull();
    expect(snapshot.organizationsOutOfSync).toBe(true);
  });

  it('keeps onboarding distinct from loading', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        session: {
          user,
          activeOrganizationId: null,
          isPending: false,
          isRefetching: false,
          error: null,
        },
        organizations: query([]),
        activeOrganization: query(activeOrgA),
        activeMember: query(memberA),
      }),
    );

    expect(snapshot.status).toBe('no-organizations');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.role).toBeNull();
  });

  it('does not offer onboarding when an active id arrives with an empty list', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        organizations: query([]),
        activeOrganization: query(activeOrgA),
        activeMember: query(memberA),
      }),
    );

    expect(snapshot.status).toBe('switching');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
    expect(snapshot.organizationsOutOfSync).toBe(true);
  });

  it('surfaces organization errors instead of stale tenant data', () => {
    const error = new Error('offline');
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        organizations: query([orgA, orgB], { error }),
      }),
    );

    expect(snapshot.status).toBe('organizations-error');
    expect(snapshot.organizationsError).toBe(error);
  });

  it('blocks the workspace when the active organization or member read fails', () => {
    const organizationError = new Error('organization offline');
    const memberError = new Error('member offline');

    const organizationSnapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        activeOrganization: query(activeOrgA, { error: organizationError }),
      }),
    );
    const memberSnapshot = resolveWorkspaceSnapshot(
      snapshotInput({ activeMember: query(memberA, { error: memberError }) }),
    );

    expect(organizationSnapshot.status).toBe('workspace-error');
    expect(organizationSnapshot.activeOrganization).toBeNull();
    expect(organizationSnapshot.activeOrganizationError).toBe(organizationError);

    expect(memberSnapshot.status).toBe('workspace-error');
    expect(memberSnapshot.member).toBeNull();
    expect(memberSnapshot.activeMemberError).toBe(memberError);
  });

  it('waits for email verification before exposing workspace data', () => {
    const snapshot = resolveWorkspaceSnapshot(
      snapshotInput({
        session: {
          user: { ...user, emailVerified: false },
          activeOrganizationId: 'org-b',
          isPending: false,
          isRefetching: false,
          error: null,
        },
      }),
    );

    expect(snapshot.status).toBe('email-unverified');
    expect(snapshot.activeOrganization).toBeNull();
    expect(snapshot.member).toBeNull();
  });
});
