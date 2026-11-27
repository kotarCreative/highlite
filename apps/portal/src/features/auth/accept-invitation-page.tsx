import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  BadgeCheck,
  LoaderCircle,
  Mail,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { authErrorMessage, authErrorCode } from '@/features/auth/auth-errors';
import { invitationAuthPath, normalizeInvitationId } from '@/features/auth/auth-links';
import { AuthShell } from '@/features/auth/auth-shell';
import { EmailVerificationPanel } from '@/features/auth/email-verification-panel';
import { signOutAndRedirect } from '@/features/auth/session-actions';
import { workspaceRoleLabel } from '@/features/workspaces/roles';
import { authClient } from '@/lib/auth-client';

type InvitationDetails = NonNullable<
  Awaited<ReturnType<typeof authClient.organization.getInvitation>>['data']
>;

interface AcceptInvitationPageProps {
  invitationId?: string;
}

/**
 * Invitation landing page.
 *
 * The page never forwards a caller-supplied return URL. It only preserves the
 * invitation ID through sign-in and sign-up, and it waits for a verified
 * session before asking Better Auth to accept. Better Auth itself enforces that
 * the signed-in address matches the invitation.
 */
export function AcceptInvitationPage({ invitationId }: AcceptInvitationPageProps) {
  // Re-validate before any auth endpoint call. A malformed value is treated as
  // an invalid link, never thrown into the render tree.
  const safeInvitationId = normalizeInvitationId(invitationId);
  const session = authClient.useSession();
  const attemptedFor = useRef<string | null>(null);

  const [invitation, setInvitation] = useState<InvitationDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mismatch, setMismatch] = useState(false);

  const user = session.data?.user ?? null;
  const verified = user?.emailVerified === true;

  useEffect(() => {
    const targetId = safeInvitationId;
    if (!targetId || !verified || !user) return;
    if (attemptedFor.current === targetId) return;

    attemptedFor.current = targetId;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMismatch(false);

    authClient.organization
      .getInvitation({ query: { id: targetId } })
      .then((result) => {
        if (cancelled) return;
        if (result.error || !result.data) {
          setMismatch(
            authErrorCode(result.error) === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION',
          );
          setError(authErrorMessage(result.error));
        } else {
          setInvitation(result.data);
        }
      })
      .catch(() => {
        if (!cancelled) setError('We couldn’t load the invitation. Try again.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [safeInvitationId, user, verified]);

  async function handleAccept() {
    const targetId = safeInvitationId;
    if (!targetId || accepting) return;
    setAccepting(true);
    setError(null);
    try {
      const result = await authClient.organization.acceptInvitation({ invitationId: targetId });
      if (result.error) {
        setMismatch(authErrorCode(result.error) === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION');
        setError(authErrorMessage(result.error));
        setAccepting(false);
        return;
      }

      // Better Auth made the organization active. A full load rebuilds the
      // Convex session and the organization-keyed data subtree safely.
      window.location.assign('/');
    } catch {
      setError('We couldn’t accept the invitation. Try again.');
      setAccepting(false);
    }
  }

  function retry() {
    window.location.reload();
  }

  return (
    <AuthShell
      title={invitation ? `Join ${invitation.organizationName}` : 'Workspace invitation'}
      description={
        invitation
          ? `You’ve been invited as ${workspaceRoleLabel(invitation.role)}.`
          : 'Accepting an invitation proves you control the invited email address.'
      }
    >
      {!safeInvitationId ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>This invitation link is incomplete</AlertTitle>
          <AlertDescription>Ask a workspace admin to resend the invitation email.</AlertDescription>
        </Alert>
      ) : session.isPending ? (
        <Card className="gap-4">
          <CardHeader className="gap-2">
            <CardTitle className="flex items-center gap-2 font-serif text-xl">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              Checking your session
            </CardTitle>
            <CardDescription>
              We only show invitation details to the signed-in recipient.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : !user ? (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <Mail aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-xl">Sign in to accept</CardTitle>
            <CardDescription>
              Use the email address that received this invitation. New accounts must verify their
              email first.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button asChild className="w-full">
              <Link
                to="/sign-in"
                search={safeInvitationId ? { invitationId: safeInvitationId } : {}}
              >
                Sign in with the invited email
                <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
            <Button asChild variant="outline" className="w-full">
              <Link
                to="/sign-up"
                search={safeInvitationId ? { invitationId: safeInvitationId } : {}}
              >
                Create an account
              </Link>
            </Button>
          </CardContent>
          <CardFooter className="border-t border-border/70 pt-4">
            <p className="text-xs leading-5 text-muted-foreground">
              Invitations are bound to one address. This page never redirects anywhere except the
              portal itself.
            </p>
          </CardFooter>
        </Card>
      ) : !verified ? (
        <EmailVerificationPanel
          email={user.email}
          invitationId={safeInvitationId}
          title="Verify your email to accept"
          description="The invitation is enforced against your verified address."
        />
      ) : error && !invitation ? (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <TriangleAlert aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-xl">Invitation unavailable</CardTitle>
            <CardDescription>{error}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={retry}>
              Try again
            </Button>
            {mismatch ? (
              <Button
                type="button"
                onClick={() => {
                  void signOutAndRedirect(invitationAuthPath('sign-in', safeInvitationId)).catch(
                    () => {
                      setError('We couldn’t sign you out. Reload the page and try again.');
                    },
                  );
                }}
              >
                Sign in with a different account
              </Button>
            ) : null}
            <Button asChild variant="ghost">
              <Link to="/">Back to portal</Link>
            </Button>
          </CardContent>
        </Card>
      ) : loading || !invitation ? (
        <Card className="gap-4">
          <CardHeader className="gap-2">
            <CardTitle className="flex items-center gap-2 font-serif text-xl">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              Loading the invitation
            </CardTitle>
            <CardDescription>Checking that this address is the intended recipient.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <BadgeCheck aria-hidden="true" className="size-5" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="font-serif text-xl">{invitation.organizationName}</CardTitle>
              <Badge variant="outline" className="font-normal">
                {workspaceRoleLabel(invitation.role)}
              </Badge>
            </div>
            <CardDescription>
              Invited address{' '}
              <span className="font-medium text-foreground">{invitation.email}</span>
              {invitation.inviterEmail ? (
                <>
                  {' '}
                  by <span className="font-medium text-foreground">{invitation.inviterEmail}</span>
                </>
              ) : null}
              .
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs leading-5 text-muted-foreground">
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              <p>
                Better Auth checks that your signed-in, verified address matches this invitation
                before adding you. Membership and roles live in Better Auth, not the portal.
              </p>
            </div>

            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Couldn’t accept the invitation</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}

            <Button
              type="button"
              className="w-full"
              onClick={() => {
                void handleAccept();
              }}
              disabled={accepting}
            >
              {accepting ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <ArrowRight aria-hidden="true" className="size-4" />
              )}
              {accepting ? 'Joining…' : `Join ${invitation.organizationName}`}
            </Button>
          </CardContent>

          <CardFooter className="justify-between gap-3 border-t border-border/70 pt-4">
            <p className="text-xs text-muted-foreground">
              Only the invited, verified address can join.
            </p>
            <Link
              to="/"
              className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              Not now
            </Link>
          </CardFooter>
        </Card>
      )}
    </AuthShell>
  );
}
