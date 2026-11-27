import { Link } from '@tanstack/react-router';
import { ArrowRight, KeyRound, LoaderCircle, LogIn } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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
import { authErrorMessage, isEmailNotVerifiedError } from '@/features/auth/auth-errors';
import {
  isValidEmail,
  normalizeEmail,
  normalizeInvitationId,
  safeInvitationAcceptPath,
} from '@/features/auth/auth-links';
import { AuthShell } from '@/features/auth/auth-shell';
import { EmailVerificationPanel } from '@/features/auth/email-verification-panel';
import { authClient } from '@/lib/auth-client';

interface SignInPageProps {
  invitationId?: string;
}

/**
 * Email/password sign-in. A preserved invitation ID routes the completed
 * session to the internal acceptance page; no arbitrary return URL is used.
 */
export function SignInPage({ invitationId }: SignInPageProps) {
  // Re-validate at the component boundary. Route search can be assembled by
  // callers/frameworks, so never assume it was stripped upstream.
  const safeInvitationId = normalizeInvitationId(invitationId);
  const session = authClient.useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);

  const signedInUser = session.data?.user ?? null;

  function finishAuthentication() {
    window.location.assign(safeInvitationAcceptPath(safeInvitationId) ?? '/');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }

    setPending(true);
    setError(null);
    setNeedsVerification(false);

    try {
      const result = await authClient.signIn.email({
        email: normalizedEmail,
        password,
      });

      if (result.error) {
        if (isEmailNotVerifiedError(result.error)) {
          setNeedsVerification(true);
        } else {
          setError(authErrorMessage(result.error));
        }
        setPending(false);
        return;
      }

      await session.refetch();
      finishAuthentication();
    } catch {
      setError('We couldn’t sign you in. Try again.');
      setPending(false);
    }
  }

  return (
    <AuthShell
      title={safeInvitationId ? 'Sign in to join the workspace' : 'Sign in'}
      description={
        safeInvitationId
          ? 'Use the address that received the invitation. We’ll return you to the acceptance page next.'
          : 'Use your email and password to open your Highlite workspaces.'
      }
    >
      {safeInvitationId ? (
        <Alert className="mb-4">
          <KeyRound aria-hidden="true" />
          <AlertTitle>Workspace invitation</AlertTitle>
          <AlertDescription>
            Sign in with the invited email address. The invitation is accepted only after your
            address is verified.
          </AlertDescription>
        </Alert>
      ) : null}

      {signedInUser ? (
        <Card className="gap-4">
          <CardHeader className="gap-2">
            <CardTitle className="font-serif text-xl">You’re already signed in</CardTitle>
            <CardDescription>
              Signed in as <span className="font-medium text-foreground">{signedInUser.email}</span>
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => {
                window.location.assign(safeInvitationAcceptPath(safeInvitationId) ?? '/');
              }}
            >
              <ArrowRight aria-hidden="true" className="size-4" />
              {safeInvitationId ? 'Continue to invitation' : 'Open the portal'}
            </Button>
            <Button asChild variant="outline">
              <Link to="/">Back to home</Link>
            </Button>
          </CardContent>
        </Card>
      ) : needsVerification ? (
        <EmailVerificationPanel
          email={normalizeEmail(email)}
          invitationId={safeInvitationId}
          showSignOut={false}
          description="Sign-in needs a verified address. Open the link we emailed you, or request another."
        />
      ) : (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <LogIn aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-xl">Welcome back</CardTitle>
            <CardDescription>Enter the credentials for your Highlite account.</CardDescription>
          </CardHeader>

          <CardContent>
            <form className="space-y-4" onSubmit={handleSubmit} noValidate>
              <div className="space-y-2">
                <Label htmlFor="sign-in-email">Email</Label>
                <Input
                  id="sign-in-email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setError(null);
                  }}
                  placeholder="you@example.com"
                  disabled={pending}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'sign-in-error' : undefined}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="sign-in-password">Password</Label>
                  <Link
                    to="/reset-password"
                    className="rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
                  >
                    Forgot password?
                  </Link>
                </div>
                <Input
                  id="sign-in-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError(null);
                  }}
                  disabled={pending}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'sign-in-error' : undefined}
                />
              </div>

              {error ? (
                <Alert variant="destructive" id="sign-in-error">
                  <AlertTitle>Couldn’t sign you in</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}

              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? (
                  <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                ) : (
                  <ArrowRight aria-hidden="true" className="size-4" />
                )}
                {pending ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          </CardContent>

          <CardFooter className="justify-center border-t border-border/70 pt-4">
            <p className="text-xs text-muted-foreground">
              New to Highlite?{' '}
              <Link
                to="/sign-up"
                search={safeInvitationId ? { invitationId: safeInvitationId } : {}}
                className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                Create an account
              </Link>
            </p>
          </CardFooter>
        </Card>
      )}
    </AuthShell>
  );
}
