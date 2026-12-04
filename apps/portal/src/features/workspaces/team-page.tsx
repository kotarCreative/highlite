import {
  Building2,
  LoaderCircle,
  LockKeyhole,
  Mail,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatePanel } from '@/components/portal/state-panel';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeading } from '@/components/portal/page-heading';
import { authErrorMessage } from '@/features/auth/auth-errors';
import { isValidEmail, normalizeEmail } from '@/features/auth/auth-links';
import { workspaceRoleLabel } from '@/features/workspaces/roles';
import { useWorkspaceSession } from '@/features/workspaces/use-workspace-session';
import { WorkspaceCreateCard } from '@/features/workspaces/workspace-create-card';
import { WorkspaceList } from '@/features/workspaces/workspace-list';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';
import { authClient } from '@/lib/auth-client';

type ActiveOrganization = NonNullable<ReturnType<typeof useWorkspaceSession>['activeOrganization']>;
type OrganizationMember = ActiveOrganization['members'][number];
type OrganizationInvitation = ActiveOrganization['invitations'][number];

function formatDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

function MemberRow({
  member,
  isCurrentUser,
}: {
  member: OrganizationMember;
  isCurrentUser: boolean;
}) {
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-3">
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-secondary text-sm font-semibold text-foreground"
      >
        {(member.user.name || member.user.email).slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {member.user.name || member.user.email}
          </span>
          {isCurrentUser ? (
            <Badge variant="secondary" className="font-normal">
              You
            </Badge>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {member.user.email}
        </span>
      </span>
      <Badge variant="outline" className="font-normal">
        {workspaceRoleLabel(member.role)}
      </Badge>
    </li>
  );
}

function InviteMemberCard({ organizationId }: { organizationId: string }) {
  const { refetchAll } = useWorkspaceSession();
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      setError('Enter a valid email address.');
      return;
    }

    setPending(true);
    setError(null);
    setSentTo(null);
    try {
      const result = await authClient.organization.inviteMember({
        email: normalizedEmail,
        role: inviteRole,
        organizationId,
        resend: true,
      });
      if (result.error) {
        setError(authErrorMessage(result.error));
        return;
      }
      setSentTo(normalizedEmail);
      setEmail('');
      await refetchAll();
    } catch {
      setError('We couldn’t send the invitation. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <UserPlus aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">Invite a teammate</CardTitle>
        <CardDescription>Send an email invitation to join this workspace.</CardDescription>
      </CardHeader>

      <CardContent>
        <form className="space-y-4" onSubmit={handleSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              name="inviteEmail"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setError(null);
                setSentTo(null);
              }}
              placeholder="teammate@example.com"
              disabled={pending}
              aria-invalid={error ? true : undefined}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="invite-role">Role</Label>
            <select
              id="invite-role"
              name="inviteRole"
              value={inviteRole}
              onChange={(event) => {
                setInviteRole(event.target.value === 'admin' ? 'admin' : 'member');
                setError(null);
              }}
              disabled={pending}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60"
            >
              <option value="member">Member — view sessions and team</option>
              <option value="admin">Admin — manage sites and invitations</option>
            </select>
            <p className="text-xs leading-5 text-muted-foreground">
              Only an owner can grant the owner role.
            </p>
          </div>

          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Couldn’t send the invitation</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {sentTo ? (
            <Alert variant="success">
              <Mail aria-hidden="true" />
              <AlertTitle>Invitation sent</AlertTitle>
              <AlertDescription>
                Sent to <span className="font-medium text-foreground">{sentTo}</span>. It stays
                listed until accepted or revoked.
              </AlertDescription>
            </Alert>
          ) : null}

          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? (
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <UserPlus aria-hidden="true" className="size-4" />
            )}
            {pending ? 'Sending…' : 'Send invitation'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function PendingInvitationsCard({ invitations }: { invitations: OrganizationInvitation[] }) {
  const { refetchAll } = useWorkspaceSession();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pendingInvitations = invitations.filter((invitation) => invitation.status === 'pending');

  async function handleRevoke(invitationId: string) {
    if (revokingId) return;
    setRevokingId(invitationId);
    setError(null);
    try {
      const result = await authClient.organization.cancelInvitation({ invitationId });
      if (result.error) {
        setError(authErrorMessage(result.error));
        return;
      }
      await refetchAll();
    } catch {
      setError('We couldn’t revoke the invitation. Try again.');
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <Card className="gap-4">
      <CardHeader className="gap-2">
        <CardTitle className="flex items-center gap-2 font-serif text-lg">
          <Mail aria-hidden="true" className="size-4" />
          Pending invitations
        </CardTitle>
      </CardHeader>

      <CardContent className="space-y-3">
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t revoke the invitation</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {pendingInvitations.length === 0 ? (
          <StatePanel compact tone="dashed" title="No pending invitations" />
        ) : (
          <ul className="space-y-2">
            {pendingInvitations.map((invitation) => {
              const pending = revokingId === invitation.id;
              return (
                <li
                  key={invitation.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {invitation.email}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {workspaceRoleLabel(invitation.role)} · expires{' '}
                      {formatDate(invitation.expiresAt)}
                    </span>
                  </span>
                  <Badge variant="warning" className="font-normal">
                    Pending
                  </Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground hover:text-destructive"
                    disabled={Boolean(revokingId)}
                    onClick={() => {
                      void handleRevoke(invitation.id);
                    }}
                  >
                    {pending ? (
                      <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                    ) : (
                      <Trash2 aria-hidden="true" className="size-4" />
                    )}
                    <span className="sr-only">Revoke invitation for {invitation.email}</span>
                    {pending ? 'Revoking…' : 'Revoke'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function MemberAccessNote() {
  return (
    <StatePanel
      compact
      tone="dashed"
      icon={LockKeyhole}
      title="Read-only access"
      description="Only owners and admins can invite teammates or revoke invitations."
    />
  );
}

/**
 * Team management for the active workspace.
 *
 * The display role comes from `useActiveMember`, so the admin-only controls
 * appear from the actual membership record. The server still rechecks the
 * signed session for every write.
 */
export function TeamPage({ orgId }: { orgId: string }) {
  const session = useWorkspaceSession();
  const { status, activeOrganizationId, activeOrganization, user, isAdmin, refetchAll } = session;
  // The workspace app only renders this subtree for a coherent, ready
  // snapshot. Keep the guard as a second line of defense: never show a roster,
  // invitation list, or admin control while the active id or full organization
  // belongs to another workspace.
  if (status !== 'ready' || activeOrganizationId !== orgId || activeOrganization === null) {
    return <WorkspaceSwitching />;
  }

  const members = activeOrganization.members;
  const invitations = activeOrganization.invitations;
  const workspaceName = activeOrganization.name;

  return (
    <div className="space-y-8">
      <PageHeading
        eyebrow={workspaceName}
        title="Team"
        description={
          isAdmin
            ? 'See who has access and invite teammates.'
            : 'See who has access to this workspace.'
        }
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              void refetchAll();
            }}
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            Refresh
          </Button>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] lg:items-start">
        <section className="min-w-0 space-y-5" aria-labelledby="members-heading">
          <Card className="gap-4">
            <CardHeader className="gap-2">
              <CardTitle
                id="members-heading"
                className="flex items-center gap-2 font-serif text-lg"
              >
                <Users aria-hidden="true" className="size-4" />
                Members
              </CardTitle>
            </CardHeader>
            <CardContent>
              {members.length === 0 ? (
                <StatePanel
                  compact
                  tone="dashed"
                  title="No members found"
                  description="Reload or ask the workspace owner to check membership."
                />
              ) : (
                <ul className="grid gap-2 2xl:grid-cols-2">
                  {members.map((member) => (
                    <MemberRow
                      key={member.id}
                      member={member}
                      isCurrentUser={member.userId === user?.id}
                    />
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {isAdmin ? <PendingInvitationsCard invitations={invitations} /> : null}
        </section>

        <aside className="min-w-0 space-y-5">
          {isAdmin ? <InviteMemberCard organizationId={orgId} /> : <MemberAccessNote />}

          <Card className="gap-4">
            <CardHeader className="gap-2">
              <CardTitle className="flex items-center gap-2 font-serif text-lg">
                <Building2 aria-hidden="true" className="size-4" />
                Your workspaces
              </CardTitle>
            </CardHeader>
            <CardContent>
              <WorkspaceList />
            </CardContent>
          </Card>

          <WorkspaceCreateCard
            compact
            title="Create another workspace"
            description="You’ll own the new workspace and can invite a separate team."
            onCreated={refetchAll}
          />
        </aside>
      </div>
    </div>
  );
}
