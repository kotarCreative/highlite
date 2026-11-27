import { Link } from '@tanstack/react-router';
import { ArrowRight, LoaderCircle, UserPlus } from 'lucide-react';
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
import { authErrorMessage } from '@/features/auth/auth-errors';
import {
  isValidEmail,
  normalizeEmail,
  normalizeInvitationId,
  safeInvitationAcceptPath,
  validateDisplayName,
  validatePassword,
  verificationCallbackUrl,
} from '@/features/auth/auth-links';
import { AuthShell } from '@/features/auth/auth-shell';
import { EmailVerificationPanel } from '@/features/auth/email-verification-panel';
import { authClient } from '@/lib/auth-client';

interface SignUpPageProps {
  invitationId?: string;
}

/**
 * Email/password registration with mandatory address verification.
 *
 * Better Auth sends the verification email through the Convex deployment; the
 * callback returns to this portal origin and preserves only a validated
 * invitation ID.
 */
export function SignUpPage({ invitationId }: SignUpPageProps) {
  const safeInvitationId = normalizeInvitationId(invitationId);
  const session = authClient.useSession();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null);

  const signedInUser = session.data?.user ?? null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const nameError = validateDisplayName(name);
    if (nameError) {
      setError(nameError);
      return;
    }
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    const passwordCheck = validatePassword(password, confirmation);
    if (!passwordCheck.ok) {
      setError(passwordCheck.message ?? 'Check your password.');
      return;
    }

    setPending(true);
    setError(null);

    try {
      const result = await authClient.signUp.email({
        name: name.trim(),
        email: normalizedEmail,
        password,
        callbackURL: verificationCallbackUrl(window.location.origin, safeInvitationId),
      });

      if (result.error) {
        setError(authErrorMessage(result.error));
        setPending(false);
        return;
      }

      setVerificationEmail(normalizedEmail);
      setPassword('');
      setConfirmation('');
      setPending(false);
    } catch {
      setError('We couldn’t create the account. Try again.');
      setPending(false);
    }
  }

  return (
    <AuthShell
      title={safeInvitationId ? 'Create an account to join' : 'Create an account'}
      description="Verify your email, then start a workspace or join one your team already configured."
    >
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
      ) : verificationEmail ? (
        <EmailVerificationPanel
          email={verificationEmail}
          invitationId={safeInvitationId}
          showSignOut={false}
          title="Check your inbox"
          description={
            safeInvitationId
              ? 'Verify your address, then return here to accept the workspace invitation.'
              : 'Verify your address before signing in to the portal.'
          }
        />
      ) : (
        <Card className="gap-5">
          <CardHeader className="gap-2">
            <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
              <UserPlus aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-xl">Start with an email</CardTitle>
            <CardDescription>
              We’ll send a verification link. No capture data is ever part of your account.
            </CardDescription>
          </CardHeader>

          <CardContent>
            <form className="space-y-4" onSubmit={handleSubmit} noValidate>
              <div className="space-y-2">
                <Label htmlFor="sign-up-name">Name</Label>
                <Input
                  id="sign-up-name"
                  name="name"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setError(null);
                  }}
                  placeholder="Ada Lovelace"
                  disabled={pending}
                  aria-invalid={error ? true : undefined}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="sign-up-email">Email</Label>
                <Input
                  id="sign-up-email"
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
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="sign-up-password">Password</Label>
                <Input
                  id="sign-up-password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError(null);
                  }}
                  disabled={pending}
                  aria-describedby="sign-up-password-help"
                  aria-invalid={error ? true : undefined}
                />
                <p id="sign-up-password-help" className="text-xs text-muted-foreground">
                  At least 8 characters.
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="sign-up-confirmation">Confirm password</Label>
                <Input
                  id="sign-up-confirmation"
                  name="passwordConfirmation"
                  type="password"
                  autoComplete="new-password"
                  value={confirmation}
                  onChange={(event) => {
                    setConfirmation(event.target.value);
                    setError(null);
                  }}
                  disabled={pending}
                  aria-invalid={error ? true : undefined}
                />
              </div>

              {error ? (
                <Alert variant="destructive" id="sign-up-error">
                  <AlertTitle>Couldn’t create the account</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}

              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? (
                  <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                ) : (
                  <ArrowRight aria-hidden="true" className="size-4" />
                )}
                {pending ? 'Creating account…' : 'Create account'}
              </Button>
            </form>
          </CardContent>

          <CardFooter className="justify-center border-t border-border/70 pt-4">
            <p className="text-xs text-muted-foreground">
              Already have an account?{' '}
              <Link
                to="/sign-in"
                search={safeInvitationId ? { invitationId: safeInvitationId } : {}}
                className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                Sign in
              </Link>
            </p>
          </CardFooter>
        </Card>
      )}
    </AuthShell>
  );
}
