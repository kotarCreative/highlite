import { CircleCheck, LoaderCircle, Plus, ShieldAlert } from 'lucide-react';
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
import { Textarea } from '@/components/ui/textarea';
import { toPortalError } from '@/features/backend/errors';
import type { EmbedDraft } from '@/features/embeds/types';
import { parseEmbedMetadata } from '@/lib/embed';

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
  const [metadataText, setMetadataText] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [pending, setPending] = useState(false);

  function clearFeedback() {
    setMetadataError(null);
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
    setMetadataError(null);
    setFormError(null);
    setSuccess(false);

    if (nextFieldErrors.name || nextFieldErrors.origin) {
      return;
    }

    let metadata: Record<string, string>;
    try {
      metadata = parseEmbedMetadata(metadataText);
    } catch (error) {
      setMetadataError(
        error instanceof Error ? error.message : 'Check the metadata format and try again.',
      );
      return;
    }

    setPending(true);
    try {
      await onCreate({
        name: name.trim(),
        origin: origin.trim(),
        metadata,
      });
      setName('');
      setOrigin('');
      setMetadataText('');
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
            Members can view and copy embed snippets. Only workspace admins can add or revoke sites.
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
          Add the exact origin that will load the recorder. You can copy the snippet from the list
          afterward.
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

          <div className="space-y-2">
            <Label htmlFor="embed-metadata">
              Public metadata <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id="embed-metadata"
              name="embedMetadata"
              value={metadataText}
              onChange={(event) => {
                setMetadataText(event.target.value);
                clearFeedback();
              }}
              placeholder={'environment=production\nteam=checkout'}
              rows={4}
              className="font-mono text-xs"
              disabled={pending}
              aria-invalid={metadataError ? true : undefined}
              aria-describedby={metadataError ? 'embed-metadata-error' : 'embed-metadata-help'}
            />
            {metadataError ? (
              <p id="embed-metadata-error" className="text-xs text-destructive">
                {metadataError}
              </p>
            ) : (
              <p id="embed-metadata-help" className="text-xs leading-5 text-muted-foreground">
                One <span className="font-mono">key=value</span> per line. This is public to the
                browser on the registered origin. Do not put secrets here.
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
                Copy its snippet from the list. Captures stay in the browser.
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

      <CardFooter className="border-t border-border/70 pt-4">
        <p className="text-xs leading-5 text-muted-foreground">
          This registers configuration only. The portal does not accept capture uploads or store
          recording data.
        </p>
      </CardFooter>
    </Card>
  );
}
