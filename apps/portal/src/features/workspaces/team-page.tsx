import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  Building2,
  LoaderCircle,
  Mail,
  RefreshCw,
  ShieldCheck,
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
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeading } from '@/components/portal/page-heading';
import { authErrorMessage } from '@/features/auth/auth-errors';
import { isValidEmail, normalizeEmail } from '@/features/auth/auth-links';
import { roleNames, workspaceRoleLabel } from '@/features/workspaces/roles';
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
  const { refetchAll, role: callerRole } = useWorkspaceSession();
  const canInviteAdmin = roleNames(callerRole).includes('owner');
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
        <CardDescription>
          Better Auth emails an invitation link bound to this address. Members can read embed
          configuration; admins can change it.
        </CardDescription>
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
              <option value="member">Member — read-only embeds</option>
              {canInviteAdmin ? (
                <option value="admin">Admin — manage embeds and team</option>
              ) : null}
            </select>
            {canInviteAdmin ? null : (
              <p className="text-xs text-muted-foreground">
                Only a workspace owner can invite another admin.
              </p>
            )}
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
                Sent to <span className="font-medium text-foreground">{sentTo}</span>. It appears
                below until accepted or revoked.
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

      <CardFooter className="border-t border-border/70 pt-4">
        <p className="text-xs leading-5 text-muted-foreground">
          The recipient must verify their email and sign in with the invited address before Better
          Auth adds them to the workspace.
        </p>
      </CardFooter>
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
        <CardDescription>
          Invitations stay available until accepted, revoked, or expired.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-3">
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t revoke the invitation</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {pendingInvitations.length === 0 ? (
          <StatePanel
            compact
            tone="dashed"
            title="No pending invitations."
            description="Invite someone above and they’ll appear here until they join."
          />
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

        <p className="text-xs leading-5 text-muted-foreground">
          Membership and roles are confirmed by Better Auth on the server for every tenant request.
        </p>
      </CardContent>
    </Card>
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
  const { status, activeOrganizationId, activeOrganization, user, isAdmin, roleLabel, refetchAll } =
    session;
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
        eyebrow={`${workspaceName} · Team`}
        title="Members, roles, and invitations"
        description={
          <>
            Better Auth Organizations remain the source of truth for who belongs to this workspace
            and what they can do. Changes apply to the next signed request automatically.
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="gap-1.5 font-normal">
              <ShieldCheck aria-hidden="true" className="size-3" />
              Server-enforced
            </Badge>
            <Badge variant="outline" className="font-normal">
              {roleLabel ?? workspaceRoleLabel(session.role)}
            </Badge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void refetchAll();
              }}
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              Refresh
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to="/">
                Embeds
                <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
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
              <CardDescription>
                Everyone with access to this workspace’s embed configuration.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {members.length === 0 ? (
                <StatePanel
                  compact
                  tone="dashed"
                  title="No members returned for this workspace."
                  description="Reload or ask the workspace owner to check membership."
                />
              ) : (
                <ul className="space-y-2">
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
            <CardFooter className="border-t border-border/70 pt-3">
              <p className="text-xs text-muted-foreground">
                Member emails are visible to workspace members. Invite only addresses that should
                share embed configuration.
              </p>
            </CardFooter>
          </Card>

          {isAdmin ? (
            <PendingInvitationsCard invitations={invitations} />
          ) : (
            <Card className="gap-4">
              <CardHeader className="gap-2">
                <CardTitle className="flex items-center gap-2 font-serif text-lg">
                  <ShieldCheck aria-hidden="true" className="size-4" />
                  Admin controls
                </CardTitle>
                <CardDescription>
                  Inviting, revoking invitations, and changing embed configuration require a
                  workspace admin. Members have read-only access.
                </CardDescription>
              </CardHeader>
            </Card>
          )}
        </section>

        <aside className="min-w-0 space-y-5 lg:sticky lg:top-24">
          {isAdmin ? (
            <InviteMemberCard organizationId={orgId} />
          ) : (
            <Card className="gap-4">
              <CardHeader className="gap-2">
                <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
                  <UserPlus aria-hidden="true" className="size-5" />
                </div>
                <CardTitle className="font-serif text-xl">Read-only access</CardTitle>
                <CardDescription>
                  Only workspace admins can invite teammates or revoke pending invitations.
                </CardDescription>
              </CardHeader>
            </Card>
          )}

          <Card className="gap-4 border-border/70 bg-card/70">
            <CardHeader className="gap-2">
              <CardTitle className="flex items-center gap-2 font-serif text-lg">
                <Building2 aria-hidden="true" className="size-4" />
                Your workspaces
              </CardTitle>
              <CardDescription>
                Switch without leaving the page, or create another workspace for a different team.
              </CardDescription>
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
