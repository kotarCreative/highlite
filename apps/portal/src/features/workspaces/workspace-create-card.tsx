import { ArrowRight, Building2, LoaderCircle, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authErrorMessage } from '@/features/auth/auth-errors';
import { createWorkspaceOrganization } from '@/features/workspaces/workspace-first-site';
import { useWorkspaceSetup } from '@/features/workspaces/workspace-setup';
import { authClient } from '@/lib/auth-client';

const CREATE_FAILED_MESSAGE = 'The workspace could not be created. Try again.';

interface WorkspaceCreateCardProps {
  /** Called after the new workspace and its first site are ready. */
  onCreated?: () => Promise<void> | void;
}

interface FieldErrors {
  name?: string;
  website?: string;
}

/**
 * Self-service workspace creation. The website is required before the Better
 * Auth organization is created, so an invalid origin never leaves a partial
 * workspace. Better Auth creates the organization and the caller becomes its
 * owner; the setup provider then activates it and registers the first site
 * through the existing `embeds.create` tenant mutation.
 */
function WorkspaceCreation({
  onCreated,
  inDialog = false,
}: WorkspaceCreateCardProps & { inDialog?: boolean }) {
  const setup = useWorkspaceSetup();
  const session = authClient.useSession();
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || submittingRef.current) return;

    submittingRef.current = true;
    setPending(true);
    setError(null);
    setFieldErrors({});

    // Snapshot the workspace the user is leaving before Better Auth activates
    // the new one, so setup retries can tell that organization apart from a
    // deliberate later switch.
    const previousOrganizationId = session.data?.session?.activeOrganizationId ?? null;

    try {
      const created = await createWorkspaceOrganization(
        {
          createOrganization: async (input) => {
            const result = await authClient.organization.create(input);
            if (result.error || !result.data) {
              return { ok: false, message: authErrorMessage(result.error) };
            }
            return { ok: true, organizationId: result.data.id };
          },
        },
        { name, website },
      );

      if (!created.ok) {
        if ('field' in created) {
          setFieldErrors({ [created.field]: created.message });
        } else {
          setError(created.message);
        }
        submittingRef.current = false;
        setPending(false);
        return;
      }

      // The provider owns activation and the first-site write from here, so a
      // failure remains retryable after Better Auth reports the new workspace.
      // Keep this form disabled until the setup screen replaces it; re-enabling
      // here would allow a second organization before that render.
      const started = setup.begin({
        organizationId: created.organizationId,
        previousOrganizationId,
        draft: created.draft,
        onCreated,
      });
      if (!started) {
        submittingRef.current = false;
        setPending(false);
      }
    } catch {
      submittingRef.current = false;
      setError(CREATE_FAILED_MESSAGE);
      setPending(false);
    }
  }

  const form = (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <div className="space-y-2">
        <Label htmlFor="workspace-name">Workspace name</Label>
        <Input
          id="workspace-name"
          name="workspaceName"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setFieldErrors((current) => ({ ...current, name: undefined }));
            setError(null);
          }}
          placeholder="Acme product team"
          autoComplete="organization"
          disabled={pending}
          aria-invalid={fieldErrors.name ? true : undefined}
          aria-describedby={fieldErrors.name ? 'workspace-name-error' : undefined}
        />
        {fieldErrors.name ? (
          <p id="workspace-name-error" className="text-xs text-destructive">
            {fieldErrors.name}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            This is the team name people see when they switch workspaces.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="workspace-website">Website URL</Label>
        <Input
          id="workspace-website"
          name="websiteUrl"
          type="url"
          inputMode="url"
          value={website}
          onChange={(event) => {
            setWebsite(event.target.value);
            setFieldErrors((current) => ({ ...current, website: undefined }));
            setError(null);
          }}
          placeholder="https://app.example.com"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={pending}
          aria-invalid={fieldErrors.website ? true : undefined}
          aria-describedby={
            fieldErrors.website ? 'workspace-website-error' : 'workspace-website-help'
          }
        />
        {fieldErrors.website ? (
          <p id="workspace-website-error" className="text-xs text-destructive">
            {fieldErrors.website}
          </p>
        ) : (
          <p id="workspace-website-help" className="text-xs leading-5 text-muted-foreground">
            Origin only: <span className="font-mono">https://app.example.com</span>, or an HTTPS
            direct subdomain wildcard such as{' '}
            <span className="font-mono">https://*.example.com</span>. We’ll register it as your
            first site. Plain HTTP is only for localhost development.
          </p>
        )}
      </div>

      {error ? (
        <Alert variant="destructive" id="workspace-error">
          <AlertTitle>Couldn’t create the workspace</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <Button type="submit" variant="highlight" className="w-full" disabled={pending}>
        {pending ? (
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
        ) : (
          <ArrowRight aria-hidden="true" className="size-4" />
        )}
        {pending ? 'Creating workspace…' : 'Create workspace'}
      </Button>
    </form>
  );

  if (inDialog) {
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
          <DialogTitle className="font-serif text-xl">Create another workspace</DialogTitle>
          <DialogDescription>
            Create a workspace with its own team and register its first website.
          </DialogDescription>
        </DialogHeader>
        {form}
      </DialogContent>
    );
  }

  return (
    <Card className="gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <Building2 aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">Create a workspace</CardTitle>
        <CardDescription>
          You’ll be the workspace owner. We’ll register your website as the first site.
        </CardDescription>
      </CardHeader>
      <CardContent>{form}</CardContent>
    </Card>
  );
}

export function WorkspaceCreateCard(props: WorkspaceCreateCardProps) {
  return <WorkspaceCreation {...props} />;
}

export function WorkspaceCreateDialog({ onCreated }: WorkspaceCreateCardProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Plus aria-hidden="true" />
          Create workspace
        </Button>
      </DialogTrigger>
      {open ? <WorkspaceCreation inDialog onCreated={onCreated} /> : null}
    </Dialog>
  );
}
