import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, LoaderCircle, LogOut, Plus } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { signOutAndRedirect } from '@/features/auth/session-actions';
import { BrandWordmark } from '@/features/portal/brand';
import { useWorkspaceSession } from '@/features/workspaces/use-workspace-session';
import {
  activateWorkspace,
  WORKSPACE_SWITCH_FAILED_MESSAGE,
} from '@/features/workspaces/workspace-activation';
import { authClient } from '@/lib/auth-client';

const navLinkClass =
  'rounded-md px-2.5 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-ring data-[status=active]:bg-accent data-[status=active]:text-foreground';

function PortalNav({ hasOrganization }: { hasOrganization: boolean }) {
  return (
    <nav aria-label="Portal" className="flex items-center gap-1">
      <Link to="/" activeOptions={{ exact: true }} className={navLinkClass}>
        Embeds
      </Link>
      {hasOrganization ? (
        <Link to="/workspace" className={navLinkClass}>
          Team
        </Link>
      ) : null}
    </nav>
  );
}

function WorkspaceSwitcher() {
  const navigate = useNavigate();
  const { organizations, activeOrganizationId, refetchAll } = useWorkspaceSession();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleChange(organizationId: string) {
    if (pending || !organizationId || organizationId === activeOrganizationId) return;
    setPending(true);
    setError(null);
    try {
      const result = await activateWorkspace(organizationId, {
        setActive: (id) => authClient.organization.setActive({ organizationId: id }),
        // Re-read the live session before rendering the new subtree. The route
        // gate keys the workspace data by the new active organization.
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
      setPending(false);
    }
  }

  const list = organizations ?? [];

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Building2 aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <label htmlFor="active-workspace" className="sr-only">
        Active workspace
      </label>
      <select
        id="active-workspace"
        value={activeOrganizationId ?? ''}
        onChange={(event) => {
          void handleChange(event.target.value);
        }}
        disabled={pending || list.length === 0}
        className="h-8 max-w-[11rem] min-w-0 truncate rounded-md border border-border bg-background px-2 text-sm text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60"
        aria-describedby={error ? 'workspace-switch-error' : undefined}
      >
        {activeOrganizationId === null ? <option value="">Select workspace…</option> : null}
        {list.map((organization) => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
      {pending ? (
        <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin text-muted-foreground" />
      ) : null}
      <span id="workspace-switch-error" className="sr-only" aria-live="polite">
        {error ?? ''}
      </span>
    </div>
  );
}

function SignOutControl() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSignOut() {
    setPending(true);
    setError(null);
    try {
      await signOutAndRedirect('/');
    } catch {
      setError('Couldn’t sign out. Try again.');
      setPending(false);
    }
  }

  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          void handleSignOut();
        }}
        disabled={pending}
      >
        {pending ? (
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
        ) : (
          <LogOut aria-hidden="true" className="size-4" />
        )}
        <span className="hidden lg:inline">Sign out</span>
        <span className="sr-only lg:hidden">Sign out</span>
      </Button>
      {error ? (
        <span className="sr-only" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function AccountSummary() {
  const { user } = useWorkspaceSession();
  if (!user) return null;

  return (
    <span
      className="hidden max-w-[12rem] truncate text-xs text-muted-foreground xl:inline"
      title={user.email}
    >
      {user.email}
    </span>
  );
}

/**
 * Signed-in portal chrome: highlighter wordmark, a server-backed workspace
 * switcher, account controls, and a quiet warm-paper background.
 */
export function PortalShell({ children }: { children: ReactNode }) {
  const { activeOrganizationId, role, roleLabel } = useWorkspaceSession();
  const hasOrganization = Boolean(activeOrganizationId);

  return (
    <div className="relative flex min-h-dvh flex-col bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-72 bg-gradient-to-b from-primary/[0.045] via-primary/[0.015] to-transparent"
      />

      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <div className="flex h-16 items-center gap-3">
            <Link
              to="/"
              className="shrink-0 rounded-md focus-ring"
              aria-label="Highlite portal home"
            >
              <BrandWordmark />
            </Link>

            <div className="ml-3 hidden sm:block">
              <PortalNav hasOrganization={hasOrganization} />
            </div>

            <div className="ml-auto flex items-center gap-2">
              <div className="hidden sm:block">
                <WorkspaceSwitcher />
              </div>
              <AccountSummary />
              {role && roleLabel ? (
                <span className="hidden md:inline-flex">
                  <Badge variant="outline" className="font-normal">
                    {roleLabel}
                  </Badge>
                </span>
              ) : null}
              <SignOutControl />
            </div>
          </div>

          <div className="flex items-center gap-2 pb-3 sm:hidden">
            <PortalNav hasOrganization={hasOrganization} />
            <div className="ml-auto min-w-0">
              <WorkspaceSwitcher />
            </div>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 lg:py-12">
        {children}
      </main>

      <footer className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-4 pb-8 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p className="flex items-center gap-2">
          Highlite Portal · Configuration only
          {hasOrganization ? (
            <Link
              to="/workspace"
              className="inline-flex items-center gap-1 rounded-sm text-xs underline-offset-4 hover:text-foreground hover:underline focus-ring"
            >
              <Plus aria-hidden="true" className="size-3" />
              Manage workspaces
            </Link>
          ) : null}
        </p>
        <p>Captures stay in the browser. Nothing is uploaded.</p>
      </footer>
    </div>
  );
}
