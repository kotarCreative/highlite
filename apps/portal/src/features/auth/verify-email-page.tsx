import { Link } from '@tanstack/react-router';
import { ArrowRight, BadgeCheck, LoaderCircle, MailCheck } from 'lucide-react';
import { useEffect } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { authErrorMessage } from '@/features/auth/auth-errors';
import {
  normalizeAuthErrorCode,
  normalizeInvitationId,
  safeInvitationAcceptPath,
} from '@/features/auth/auth-links';
import { AuthShell } from '@/features/auth/auth-shell';
import { EmailVerificationPanel } from '@/features/auth/email-verification-panel';
import { authClient } from '@/lib/auth-client';

interface VerifyEmailPageProps {
  invitationId?: string;
  errorCode?: string;
}

/**
 * Landing page after Better Auth consumes a verification token.
 *
 * The token itself is handled by the Better Auth route; this page only observes
 * the refreshed session. It never accepts a redirect target, only an optional
 * validated invitation ID.
 */
export function VerifyEmailPage({ invitationId, errorCode }: VerifyEmailPageProps) {
  const safeInvitationId = normalizeInvitationId(invitationId);
  const safeErrorCode = normalizeAuthErrorCode(errorCode);
  const session = authClient.useSession();
  const refetch = session.refetch;

  useEffect(() => {
    // The verification request may have completed in another document context.
    // Refreshing the session here picks up `emailVerified`.
    void refetch();
  }, [refetch]);

  const user = session.data?.user ?? null;
  const verified = user?.emailVerified === true;

  function continueToPortal() {
    window.location.assign(safeInvitationAcceptPath(safeInvitationId) ?? '/');
  }

  return (
    <AuthShell
      title={verified ? 'Email verified' : 'Verify your email'}
      description={
        safeInvitationId
          ? 'Verification is required before a workspace invitation can be accepted.'
          : 'A verified address is required before opening workspace data.'
      }
    >
      {safeErrorCode ? (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>Verification didn’t complete</AlertTitle>
          <AlertDescription>{authErrorMessage({ code: safeErrorCode })}</AlertDescription>
        </Alert>
      ) : null}

      {session.isPending ? (
        <Card className="gap-4">
          <CardHeader className="gap-2">
            <CardTitle className="flex items-center gap-2 font-serif text-xl">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              Checking your account
            </CardTitle>
            <CardDescription>Refreshing the signed session.</CardDescription>
          </CardHeader>
        </Card>
      ) : verified && user ? (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <BadgeCheck aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-xl">You’re verified</CardTitle>
            <CardDescription>
              <span className="font-medium text-foreground">{user.email}</span> is confirmed.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button type="button" className="w-full" onClick={continueToPortal}>
              <ArrowRight aria-hidden="true" className="size-4" />
              {safeInvitationId ? 'Continue to invitation' : 'Open the portal'}
            </Button>
          </CardContent>
        </Card>
      ) : user ? (
        <EmailVerificationPanel email={user.email} invitationId={safeInvitationId} />
      ) : (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <MailCheck aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-xl">
              {safeErrorCode ? 'Request a new link' : 'Finish by signing in'}
            </CardTitle>
            <CardDescription>
              {safeErrorCode
                ? 'That verification link could not be used. Sign in and resend a fresh one.'
                : 'If you just opened the verification link, your address is confirmed. Sign in to continue.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button asChild>
              <Link
                to="/sign-in"
                search={safeInvitationId ? { invitationId: safeInvitationId } : {}}
              >
                Sign in
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/">Back to home</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      <p className="mt-4 text-center text-xs text-muted-foreground">
        Need a new link?{' '}
        <Link
          to="/sign-in"
          search={safeInvitationId ? { invitationId: safeInvitationId } : {}}
          className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          Sign in and resend
        </Link>
      </p>
    </AuthShell>
  );
}
