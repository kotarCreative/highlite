import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, LoaderCircle, LogOut, Plug, Settings2, Sparkles, Users } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { signOutAndRedirect } from '@/features/auth/session-actions';
import { BrandWordmark } from '@/features/portal/brand';
import { useWorkspaceSession } from '@/features/workspaces/use-workspace-session';
import {
  activateWorkspace,
  WORKSPACE_SWITCH_FAILED_MESSAGE,
} from '@/features/workspaces/workspace-activation';
import { authClient } from '@/lib/auth-client';

function accountInitials(name: string | undefined, email: string | undefined): string {
  const [first = '', second = ''] = (name?.trim() || email?.trim() || '')
    .split(/\s+/)
    .filter(Boolean);
  if (second) return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
  return (first || '?').slice(0, 2).toUpperCase();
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
      await navigate({ to: '/sessions', replace: true });
    } catch {
      setError(WORKSPACE_SWITCH_FAILED_MESSAGE);
    } finally {
      setPending(false);
    }
  }

  const list = organizations ?? [];

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Building2
        aria-hidden="true"
        className="hidden size-3.5 shrink-0 text-muted-foreground sm:block"
      />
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
        className="h-8 max-w-[8.5rem] min-w-0 truncate rounded-md border border-border bg-background px-2 text-sm text-foreground shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-60 sm:max-w-[11rem]"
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

function AccountMenu({ hasOrganization, isAdmin }: { hasOrganization: boolean; isAdmin: boolean }) {
  const { user, role, roleLabel } = useWorkspaceSession();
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

  const displayName = user?.name?.trim() || user?.email || 'Account';
  const showEmail = Boolean(user?.email) && user?.email !== displayName;
  const initials = accountInitials(user?.name, user?.email);
  const hasMenuLinks = isAdmin || hasOrganization;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="rounded-full"
          aria-label="Open account menu"
        >
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-full border border-highlight-foreground/15 bg-highlight text-xs font-semibold text-highlight-foreground"
          >
            {initials}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="flex flex-col gap-0.5 py-2">
          <span className="truncate text-sm font-medium">{displayName}</span>
          {showEmail ? (
            <span className="truncate text-xs font-normal text-muted-foreground">
              {user?.email}
            </span>
          ) : null}
          {role && roleLabel ? (
            <span className="pt-1">
              <Badge variant="outline" className="font-normal">
                {roleLabel}
              </Badge>
            </span>
          ) : null}
        </DropdownMenuLabel>

        {hasMenuLinks ? <DropdownMenuSeparator /> : null}

        {isAdmin ? (
          <DropdownMenuItem asChild>
            <Link to="/workflows">
              <Sparkles aria-hidden="true" />
              Automations
            </Link>
          </DropdownMenuItem>
        ) : null}
        {isAdmin ? (
          <DropdownMenuItem asChild>
            <Link to="/integrations">
              <Plug aria-hidden="true" />
              Integrations
            </Link>
          </DropdownMenuItem>
        ) : null}
        {isAdmin ? (
          <DropdownMenuItem asChild>
            <Link to="/admin">
              <Settings2 aria-hidden="true" />
              Admin
            </Link>
          </DropdownMenuItem>
        ) : null}
        {hasOrganization ? (
          <DropdownMenuItem asChild>
            <Link to="/workspace">
              <Users aria-hidden="true" />
              Team
            </Link>
          </DropdownMenuItem>
        ) : null}

        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={pending}
          onSelect={(event) => {
            // Keep the menu open while the request runs so a failure stays
            // visible instead of flashing in a dismissed popover.
            event.preventDefault();
            void handleSignOut();
          }}
        >
          {pending ? (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          ) : (
            <LogOut aria-hidden="true" />
          )}
          Sign out
        </DropdownMenuItem>
        {error ? (
          <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Signed-in portal chrome: the highlighter wordmark links back to Sessions, the
 * workspace switcher stays in reach, and account destinations live in the
 * profile menu.
 */
export function PortalShell({ children }: { children: ReactNode }) {
  const { activeOrganizationId, isAdmin } = useWorkspaceSession();
  const hasOrganization = Boolean(activeOrganizationId);

  return (
    <div className="relative flex min-h-dvh flex-col bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-72 bg-gradient-to-b from-primary/[0.045] via-primary/[0.015] to-transparent"
      />

      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <div className="flex h-16 items-center gap-2 sm:gap-3">
            <Link
              to="/sessions"
              className="shrink-0 rounded-md focus-ring"
              aria-label="Highlite sessions"
            >
              <span className="sm:hidden">
                <BrandWordmark compact />
              </span>
              <span className="hidden sm:inline">
                <BrandWordmark />
              </span>
            </Link>

            <div className="ml-auto flex min-w-0 items-center gap-2">
              <WorkspaceSwitcher />
              <AccountMenu hasOrganization={hasOrganization} isAdmin={isAdmin} />
            </div>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 lg:py-12">
        {children}
      </main>
    </div>
  );
}
