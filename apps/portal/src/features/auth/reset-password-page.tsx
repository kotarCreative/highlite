import { Link } from '@tanstack/react-router';
import { ArrowRight, KeyRound, LoaderCircle, MailCheck } from 'lucide-react';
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
  normalizeAuthErrorCode,
  normalizeEmail,
  normalizeResetToken,
  resetPasswordRedirectUrl,
  validatePassword,
} from '@/features/auth/auth-links';
import { AuthShell } from '@/features/auth/auth-shell';
import { authClient } from '@/lib/auth-client';

interface ResetPasswordPageProps {
  token?: string;
  errorCode?: string;
}

/**
 * One route, two safe states:
 *
 * - No token: request a reset email (always a neutral response).
 * - Token: choose a new password. The token is validated and length-bounded
 *   before it is sent back to Better Auth.
 */
export function ResetPasswordPage({ token, errorCode }: ResetPasswordPageProps) {
  // Re-validate sensitive search input at this boundary, independent of the
  // route validator. Invalid input falls back to the request-reset form.
  const safeToken = normalizeResetToken(token);
  const safeErrorCode = normalizeAuthErrorCode(errorCode);

  return (
    <AuthShell
      title={safeToken ? 'Choose a new password' : 'Reset your password'}
      description={
        safeToken
          ? 'Your reset link is single-use. Choosing a new password signs out other sessions.'
          : 'Enter your account email and we’ll send a reset link if the account exists.'
      }
    >
      {safeToken ? (
        <ResetPasswordForm token={safeToken} />
      ) : (
        <RequestResetForm errorCode={safeErrorCode ?? undefined} />
      )}
    </AuthShell>
  );
}

function RequestResetForm({ errorCode }: { errorCode?: string }) {
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    try {
      const result = await authClient.requestPasswordReset({
        email: normalizedEmail,
        redirectTo: resetPasswordRedirectUrl(window.location.origin),
      });
      if (result.error) {
        setError(authErrorMessage(result.error));
      } else {
        setSent(true);
      }
    } catch {
      setError('We couldn’t request a reset link. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <KeyRound aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">Forgot your password?</CardTitle>
        <CardDescription>
          Reset links are sent only to addresses with an account. The response is the same either
          way.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorCode ? (
          <Alert variant="destructive">
            <AlertTitle>That reset link can’t be used</AlertTitle>
            <AlertDescription>{authErrorMessage({ code: errorCode })}</AlertDescription>
          </Alert>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t request a reset</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {sent ? (
          <Alert variant="success">
            <MailCheck aria-hidden="true" />
            <AlertTitle>Check your inbox</AlertTitle>
            <AlertDescription>
              If an account exists for that address, a reset link is on its way. The link expires.
            </AlertDescription>
          </Alert>
        ) : (
          <form className="space-y-4" onSubmit={handleSubmit} noValidate>
            <div className="space-y-2">
              <Label htmlFor="reset-email">Email</Label>
              <Input
                id="reset-email"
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

            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <ArrowRight aria-hidden="true" className="size-4" />
              )}
              {pending ? 'Sending…' : 'Send reset link'}
            </Button>
          </form>
        )}
      </CardContent>

      <CardFooter className="justify-center border-t border-border/70 pt-4">
        <p className="text-xs text-muted-foreground">
          Remembered it?{' '}
          <Link
            to="/sign-in"
            className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            Back to sign in
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}

function ResetPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const check = validatePassword(password, confirmation);
    if (!check.ok) {
      setError(check.message ?? 'Check your password.');
      return;
    }

    setPending(true);
    setError(null);
    try {
      const result = await authClient.resetPassword({
        newPassword: password,
        token,
      });
      if (result.error) {
        setError(authErrorMessage(result.error));
      } else {
        setDone(true);
        setPassword('');
        setConfirmation('');
      }
    } catch {
      setError('We couldn’t reset the password. Request a new link.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <KeyRound aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">Set a new password</CardTitle>
        <CardDescription>Use at least 8 characters.</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t reset the password</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {done ? (
          <Alert variant="success">
            <MailCheck aria-hidden="true" />
            <AlertTitle>Password updated</AlertTitle>
            <AlertDescription>
              The reset link is now used. Sign in with your new password.
            </AlertDescription>
          </Alert>
        ) : (
          <form className="space-y-4" onSubmit={handleSubmit} noValidate>
            <div className="space-y-2">
              <Label htmlFor="new-password">New password</Label>
              <Input
                id="new-password"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
                disabled={pending}
                aria-invalid={error ? true : undefined}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-password-confirmation">Confirm new password</Label>
              <Input
                id="new-password-confirmation"
                name="newPasswordConfirmation"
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

            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <ArrowRight aria-hidden="true" className="size-4" />
              )}
              {pending ? 'Updating…' : 'Update password'}
            </Button>
          </form>
        )}
      </CardContent>

      <CardFooter className="justify-center border-t border-border/70 pt-4">
        <p className="text-xs text-muted-foreground">
          <Link
            to="/sign-in"
            className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            Back to sign in
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}
