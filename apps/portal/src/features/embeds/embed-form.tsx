import { LoaderCircle, Plus } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toPortalError } from '@/features/backend/errors';
import type { EmbedDraft } from '@/features/embeds/types';
import { normalizeSiteOriginPattern } from '../../../convex/captures/embedPolicy';

interface EmbedFormProps {
  onCreate: (draft: EmbedDraft) => Promise<unknown>;
}

interface FieldErrors {
  name?: string;
  origin?: string;
}

export function EmbedForm({ onCreate }: EmbedFormProps) {
  const [name, setName] = useState('');
  const [origin, setOrigin] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }

    const nextFieldErrors: FieldErrors = {};
    if (!name.trim()) {
      nextFieldErrors.name = 'Enter a name for this site.';
    }

    const trimmedOrigin = origin.trim();
    let normalizedOrigin: string | null = null;
    if (!trimmedOrigin) {
      nextFieldErrors.origin = 'Enter the site origin.';
    } else {
      const originResult = normalizeSiteOriginPattern(trimmedOrigin);
      if (originResult.ok) {
        normalizedOrigin = originResult.value;
      } else {
        nextFieldErrors.origin = originResult.message;
      }
    }

    setFieldErrors(nextFieldErrors);
    setFormError(null);

    if (nextFieldErrors.name || nextFieldErrors.origin || normalizedOrigin === null) {
      return;
    }

    setPending(true);
    try {
      await onCreate({
        name: name.trim(),
        origin: normalizedOrigin,
      });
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

  return (
    <DialogContent
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      showCloseButton={!pending}
      onEscapeKeyDown={(event) => {
        if (pending) event.preventDefault();
      }}
      onInteractOutside={(event) => {
        if (pending) event.preventDefault();
      }}
    >
      <DialogHeader className="pr-6 text-left">
        <DialogTitle className="font-serif text-xl">Register a site</DialogTitle>
        <DialogDescription>
          Add a website to this workspace, then copy its recorder install snippet from the list.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-5" onSubmit={handleSubmit} noValidate>
        <div className="space-y-2">
          <Label htmlFor="embed-name">Site name</Label>
          <Input
            id="embed-name"
            name="embedName"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setFormError(null);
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
            <p className="text-xs text-muted-foreground">A short label your team will recognize.</p>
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
              setFormError(null);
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
              Origin only: <span className="font-mono">https://app.example.com</span>. For direct
              HTTPS subdomains use one leading wildcard, such as{' '}
              <span className="font-mono">https://*.example.com</span>. Plain HTTP is only for
              localhost development.
            </p>
          )}
        </div>

        {formError ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t register the site</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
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
    </DialogContent>
  );
}
