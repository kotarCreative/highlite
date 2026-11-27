import { ArrowRight, Building2, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';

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
import { createWorkspaceSlug } from '@/features/workspaces/slug';
import { activateWorkspace } from '@/features/workspaces/workspace-activation';
import { authClient } from '@/lib/auth-client';

const CREATE_FAILED_MESSAGE = 'The workspace could not be created. Try again.';

interface WorkspaceCreateCardProps {
  /** Called after the new workspace is created and made active. */
  onCreated?: () => Promise<void> | void;
  title?: string;
  description?: string;
  compact?: boolean;
}

/**
 * Self-service workspace creation. Better Auth creates the organization and
 * the caller becomes its owner; the portal only materializes the Convex
 * workspace lazily from the signed active organization.
 */
export function WorkspaceCreateCard({
  onCreated,
  title = 'Create a workspace',
  description = 'You’ll be the workspace owner and can invite teammates after setup.',
  compact = false,
}: WorkspaceCreateCardProps) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a workspace name.');
      return;
    }

    setPending(true);
    setError(null);
    try {
      const created = await authClient.organization.create({
        name: trimmed,
        slug: createWorkspaceSlug(trimmed),
      });
      if (created.error || !created.data) {
        setError(authErrorMessage(created.error));
        setPending(false);
        return;
      }

      const activated = await activateWorkspace(
        created.data.id,
        {
          setActive: (organizationId) => authClient.organization.setActive({ organizationId }),
          refresh: async () => {
            await onCreated?.();
          },
        },
        { failureMessage: CREATE_FAILED_MESSAGE },
      );
      if (!activated.ok) {
        setError(activated.message);
        setPending(false);
        return;
      }

      setName('');
      await navigate({ to: '/', replace: true });
    } catch {
      setError(CREATE_FAILED_MESSAGE);
      setPending(false);
    }
  }

  return (
    <Card className={compact ? 'gap-4' : 'gap-5'}>
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <Building2 aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>

      <CardContent>
        <form className="space-y-4" onSubmit={handleSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor="workspace-name">Workspace name</Label>
            <Input
              id="workspace-name"
              name="workspaceName"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
              placeholder="Acme product team"
              autoComplete="organization"
              disabled={pending}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'workspace-error' : undefined}
            />
            <p className="text-xs text-muted-foreground">
              This is the team name people see when they switch workspaces.
            </p>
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
      </CardContent>

      <CardFooter className="border-t border-border/70 pt-4">
        <p className="text-xs leading-5 text-muted-foreground">
          Captures never pass through this workspace. It stores only site names, exact origins,
          publishable keys, and public metadata.
        </p>
      </CardFooter>
    </Card>
  );
}
