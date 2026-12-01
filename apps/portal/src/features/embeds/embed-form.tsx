import { CircleCheck, LoaderCircle, Plus, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toPortalError } from '@/features/backend/errors';
import type { EmbedDraft } from '@/features/embeds/types';

interface EmbedFormProps {
  isAdmin: boolean;
  onCreate: (draft: EmbedDraft) => Promise<unknown>;
}

interface FieldErrors {
  name?: string;
  origin?: string;
}

export function EmbedForm({ isAdmin, onCreate }: EmbedFormProps) {
  const [name, setName] = useState('');
  const [origin, setOrigin] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [pending, setPending] = useState(false);

  function clearFeedback() {
    setFormError(null);
    setSuccess(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }

    const nextFieldErrors: FieldErrors = {};
    if (!name.trim()) {
      nextFieldErrors.name = 'Enter a name for this site.';
    }
    if (!origin.trim()) {
      nextFieldErrors.origin = 'Enter the site origin.';
    }

    setFieldErrors(nextFieldErrors);
    setFormError(null);
    setSuccess(false);

    if (nextFieldErrors.name || nextFieldErrors.origin) {
      return;
    }

    setPending(true);
    try {
      await onCreate({
        name: name.trim(),
        origin: origin.trim(),
      });
      setName('');
      setOrigin('');
      setFieldErrors({});
      setSuccess(true);
    } catch (error) {
      const mapped = toPortalError(error);
      setFormError(
        mapped.code === 'workspace_changed'
          ? 'Your active workspace changed before the site was created. Nothing was saved.'
          : mapped.message,
      );
    } finally {
      setPending(false);
    }
  }

  if (!isAdmin) {
    return (
      <Card className="gap-4">
        <CardHeader className="gap-2">
          <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
            <ShieldAlert aria-hidden="true" className="size-5" />
          </div>
          <CardTitle className="font-serif text-xl">Read-only access</CardTitle>
          <CardDescription>
            Only workspace owners and admins can register or revoke sites.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card id="add-site" className="scroll-mt-28 gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <Plus aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">Register a site</CardTitle>
        <CardDescription>
          Add the exact origin that will load the recorder, then copy its install snippet from the
          list.
        </CardDescription>
      </CardHeader>

      <CardContent>
        <form className="space-y-5" onSubmit={handleSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor="embed-name">Site name</Label>
            <Input
              id="embed-name"
              name="embedName"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                clearFeedback();
              }}
              placeholder="Acme checkout"
              autoComplete="off"
              disabled={pending}
              aria-invalid={fieldErrors.name ? true : undefined}
              aria-describedby={fieldErrors.name ? 'embed-name-error' : undefined}
            />
            {fieldErrors.name ? (
              <p id="embed-name-error" className="text-xs text-destructive">
                {fieldErrors.name}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                A short label your team will recognize.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="embed-origin">Website origin</Label>
            <Input
              id="embed-origin"
              name="embedOrigin"
              type="url"
              inputMode="url"
              value={origin}
              onChange={(event) => {
                setOrigin(event.target.value);
                clearFeedback();
              }}
              placeholder="https://app.example.com"
              autoComplete="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={pending}
              aria-invalid={fieldErrors.origin ? true : undefined}
              aria-describedby={fieldErrors.origin ? 'embed-origin-error' : 'embed-origin-help'}
            />
            {fieldErrors.origin ? (
              <p id="embed-origin-error" className="text-xs text-destructive">
                {fieldErrors.origin}
              </p>
            ) : (
              <p id="embed-origin-help" className="text-xs leading-5 text-muted-foreground">
                Origin only: <span className="font-mono">https://app.example.com</span>. Plain HTTP
                is only for localhost development.
              </p>
            )}
          </div>

          {formError ? (
            <Alert variant="destructive">
              <AlertTitle>Couldn’t register the site</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}

          {success ? (
            <Alert variant="success">
              <CircleCheck aria-hidden="true" />
              <AlertTitle>Site registered</AlertTitle>
              <AlertDescription>
                Copy the ready-to-paste install snippet from the list. It already carries this
                site’s upload capability; there is nothing to edit before installing.
              </AlertDescription>
            </Alert>
          ) : null}

          <Button type="submit" variant="highlight" className="w-full" disabled={pending}>
            {pending ? (
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <Plus aria-hidden="true" className="size-4" />
            )}
            {pending ? 'Registering…' : 'Register site'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
