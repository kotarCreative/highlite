import { MailCheck, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { authErrorMessage } from '@/features/auth/auth-errors';
import { verificationCallbackUrl } from '@/features/auth/auth-links';
import { signOutAndRedirect } from '@/features/auth/session-actions';
import { authClient } from '@/lib/auth-client';

interface EmailVerificationPanelProps {
  email: string;
  invitationId?: string | null;
  title?: string;
  description?: string;
  showSignOut?: boolean;
}

/**
 * Resend control for an unverified account. The callback URL is built from the
 * current portal origin and a validated invitation ID only; no user-supplied
 * redirect is ever forwarded to Better Auth.
 */
export function EmailVerificationPanel({
  email,
  invitationId,
  title = 'Verify your email address',
  description = 'Open the verification link we emailed you. Captures and workspace data stay hidden until your address is verified.',
  showSignOut = true,
}: EmailVerificationPanelProps) {
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleResend() {
    if (pending) return;
    setPending(true);
    setError(null);
    setSent(false);
    try {
      const result = await authClient.sendVerificationEmail({
        email,
        callbackURL: verificationCallbackUrl(window.location.origin, invitationId),
      });
      if (result.error) {
        setError(authErrorMessage(result.error));
      } else {
        setSent(true);
      }
    } catch {
      setError('We couldn’t send the verification email. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="border-border/80 shadow-sm">
      <CardHeader className="gap-2">
        <span className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <MailCheck aria-hidden="true" className="size-5" />
        </span>
        <CardTitle className="font-serif text-xl">{title}</CardTitle>
        <CardDescription>
          Sent to <span className="font-medium text-foreground">{email}</span>. {description}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t resend the email</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {sent ? (
          <Alert variant="success">
            <MailCheck aria-hidden="true" />
            <AlertTitle>Verification email sent</AlertTitle>
            <AlertDescription>
              Check your inbox and spam folder. The link expires; request another if needed.
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void handleResend()} disabled={pending}>
            <RefreshCw aria-hidden="true" className={pending ? 'size-4 animate-spin' : 'size-4'} />
            {pending ? 'Sending…' : 'Resend verification email'}
          </Button>
          {showSignOut ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                void signOutAndRedirect('/sign-in').catch(() => {
                  setError('We couldn’t sign you out. Reload the page and try again.');
                });
              }}
            >
              Use a different account
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
