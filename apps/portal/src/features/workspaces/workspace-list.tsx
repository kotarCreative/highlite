import { useNavigate } from '@tanstack/react-router';
import { Check, LoaderCircle } from 'lucide-react';
import { useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useWorkspaceSession } from '@/features/workspaces/use-workspace-session';
import {
  activateWorkspace,
  WORKSPACE_SWITCH_FAILED_MESSAGE,
} from '@/features/workspaces/workspace-activation';
import { authClient } from '@/lib/auth-client';

/**
 * Explicit workspace list for the team page. Switching is a server-backed
 * Better Auth session change; the data subtree is keyed by the new active
 * organization after a refetch.
 */
export function WorkspaceList() {
  const navigate = useNavigate();
  const { organizations, activeOrganizationId, refetchAll } = useWorkspaceSession();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSwitch(organizationId: string) {
    if (pendingId || organizationId === activeOrganizationId) return;
    setPendingId(organizationId);
    setError(null);
    try {
      const result = await activateWorkspace(organizationId, {
        setActive: (id) => authClient.organization.setActive({ organizationId: id }),
        refresh: refetchAll,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      await navigate({ to: '/', replace: true });
    } catch {
      setError(WORKSPACE_SWITCH_FAILED_MESSAGE);
    } finally {
      setPendingId(null);
    }
  }

  const list = organizations ?? [];

  return (
    <div className="space-y-3">
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t switch workspaces</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <ul className="space-y-2">
        {list.map((organization) => {
          const active = organization.id === activeOrganizationId;
          const pending = pendingId === organization.id;
          return (
            <li key={organization.id}>
              <Button
                type="button"
                variant={active ? 'secondary' : 'outline'}
                className="h-auto w-full justify-between gap-3 px-3 py-2.5 text-left"
                disabled={Boolean(pendingId) || active}
                onClick={() => {
                  void handleSwitch(organization.id);
                }}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{organization.name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {organization.slug}
                  </span>
                </span>
                {pending ? (
                  <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                ) : active ? (
                  <Badge variant="success" className="gap-1 font-normal">
                    <Check aria-hidden="true" className="size-3" />
                    Active
                  </Badge>
                ) : (
                  <span className="text-xs text-muted-foreground">Switch</span>
                )}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
