import { ArrowRight, LoaderCircle, Mail, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatePanel } from '@/components/portal/state-panel';
import { Separator } from '@/components/ui/separator';
import { authErrorMessage } from '@/features/auth/auth-errors';
import { Eyebrow, MarkerUnderline } from '@/features/portal/brand';
import { workspaceRoleLabel } from '@/features/workspaces/roles';
import { useWorkspaceSession } from '@/features/workspaces/use-workspace-session';
import type { WorkspaceOrganization } from '@/features/workspaces/use-workspace-session';
import {
  activateWorkspace,
  WORKSPACE_SWITCH_FAILED_MESSAGE,
} from '@/features/workspaces/workspace-activation';
import { WorkspaceCreateCard } from '@/features/workspaces/workspace-create-card';
import { authClient } from '@/lib/auth-client';

type UserInvitation = NonNullable<
  Awaited<ReturnType<typeof authClient.organization.listUserInvitations>>['data']
>[number];

/**
 * Shown when the signed-in user has no active workspace.
 *
 * Better Auth Organizations own membership, roles, and invitations. A workspace
 * is only materialized in Convex after an organization becomes active.
 */
export function WorkspaceOnboarding() {
  const navigate = useNavigate();
  const { user, organizations, refetchAll } = useWorkspaceSession();
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const [invitations, setInvitations] = useState<UserInvitation[]>([]);
  const [invitationsError, setInvitationsError] = useState<string | null>(null);
  const [invitationsPending, setInvitationsPending] = useState(false);

  const emailVerified = user?.emailVerified === true;

  useEffect(() => {
    if (!emailVerified) {
      setInvitations([]);
      return;
    }

    let cancelled = false;
    setInvitationsPending(true);
    setInvitationsError(null);

    authClient.organization
      .listUserInvitations()
      .then((result) => {
        if (cancelled) return;
        if (result.error) {
          setInvitationsError(authErrorMessage(result.error));
          setInvitations([]);
        } else {
          setInvitations(result.data ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setInvitationsError('Couldn’t load your invitations. Try again.');
      })
      .finally(() => {
        if (!cancelled) setInvitationsPending(false);
      });

    return () => {
      cancelled = true;
    };
  }, [emailVerified]);

  async function handleSwitch(organization: WorkspaceOrganization) {
    if (switchingId) return;
    setSwitchingId(organization.id);
    setSwitchError(null);
    try {
      const result = await activateWorkspace(organization.id, {
        setActive: (id) => authClient.organization.setActive({ organizationId: id }),
        refresh: refetchAll,
      });
      if (!result.ok) {
        setSwitchError(result.message);
        return;
      }
      await navigate({ to: '/', replace: true });
    } catch {
      setSwitchError(WORKSPACE_SWITCH_FAILED_MESSAGE);
    } finally {
      setSwitchingId(null);
    }
  }

  const workspaceList = organizations ?? [];

  return (
    <div className="mx-auto max-w-4xl">
      <div className="max-w-2xl">
        <Eyebrow>Workspace setup</Eyebrow>
        <h1 className="mt-3 font-serif text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">
          <MarkerUnderline>Give your embeds a home.</MarkerUnderline>
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">
          A workspace groups your site keys and embed settings for one team. Membership, roles, and
          invitations are managed by Better Auth Organizations.
        </p>
      </div>

      <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <WorkspaceCreateCard onCreated={refetchAll} />

        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
                <UserPlus aria-hidden="true" className="size-5" />
              </div>
              <Badge variant="outline" className="font-normal">
                Better Auth
              </Badge>
            </div>
            <CardTitle className="font-serif text-xl">Join an existing team</CardTitle>
            <CardDescription>
              Pick a workspace you already belong to, or accept a pending invitation.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {switchError ? (
              <Alert variant="destructive">
                <AlertTitle>Couldn’t switch workspaces</AlertTitle>
                <AlertDescription>{switchError}</AlertDescription>
              </Alert>
            ) : null}

            {workspaceList.length > 0 ? (
              <ul className="space-y-2">
                {workspaceList.map((organization) => {
                  const pending = switchingId === organization.id;
                  return (
                    <li key={organization.id}>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-auto w-full justify-between gap-3 px-3 py-2.5 text-left"
                        disabled={Boolean(switchingId)}
                        onClick={() => {
                          void handleSwitch(organization);
                        }}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {organization.name}
                          </span>
                          <span className="block truncate font-mono text-xs text-muted-foreground">
                            {organization.slug}
                          </span>
                        </span>
                        {pending ? (
                          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                        ) : (
                          <ArrowRight aria-hidden="true" className="size-4" />
                        )}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <StatePanel
                compact
                tone="dashed"
                title="No other workspaces are linked to this account yet."
                description="Create one, or ask an admin for an invitation."
              />
            )}

            <Separator />

            <div className="space-y-2">
              <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Mail aria-hidden="true" className="size-4" />
                Pending invitations
              </p>

              {!emailVerified ? (
                <p className="text-xs leading-5 text-muted-foreground">
                  Verify your email address to see invitations sent to you.
                </p>
              ) : invitationsPending ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
                  <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
                  Checking invitations…
                </p>
              ) : invitationsError ? (
                <p className="text-xs leading-5 text-destructive">{invitationsError}</p>
              ) : invitations.length === 0 ? (
                <p className="text-xs leading-5 text-muted-foreground">
                  No pending invitations for this address.
                </p>
              ) : (
                <ul className="space-y-2">
                  {invitations.map((invitation) => (
                    <li key={invitation.id}>
                      <Link
                        to="/accept-invitation"
                        search={{ invitationId: invitation.id }}
                        className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium">
                            {invitation.organizationName}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {workspaceRoleLabel(invitation.role)}
                          </span>
                        </span>
                        <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
