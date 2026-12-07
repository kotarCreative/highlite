import { Link, useNavigate } from '@tanstack/react-router';
import { Building2, Globe, LoaderCircle, LogOut, Plug, Users } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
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

const accountWorkspaceLinks = [
  { to: '/admin', label: 'Sites', icon: Globe, adminOnly: true },
  { to: '/workspace', label: 'Team', icon: Users, adminOnly: false },
  { to: '/integrations', label: 'Integrations', icon: Plug, adminOnly: true },
] as const;

function AccountMenu() {
  const { user, role, roleLabel, status, isAdmin } = useWorkspaceSession();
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

        {status === 'ready' ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup aria-label="Workspace">
              {accountWorkspaceLinks.map(({ to, label, icon: Icon, adminOnly }) =>
                adminOnly && !isAdmin ? null : (
                  <DropdownMenuItem key={to} asChild>
                    <Link to={to} activeProps={{ className: 'bg-accent text-accent-foreground' }}>
                      <Icon aria-hidden="true" />
                      {label}
                    </Link>
                  </DropdownMenuItem>
                ),
              )}
            </DropdownMenuGroup>
          </>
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

const workspaceLinks = [
  { to: '/sessions', label: 'Sessions' },
  { to: '/workflows', label: 'Automations', admin: true },
] as const;

export function PortalShell({ children }: { children: ReactNode }) {
  const { status, isAdmin } = useWorkspaceSession();

  return (
    <div className="relative flex min-h-dvh flex-col bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-72 bg-gradient-to-b from-primary/[0.045] via-primary/[0.015] to-transparent"
      />

      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
        <div className="portal-container">
          <div className="flex flex-wrap items-center gap-x-3 lg:min-h-16 lg:gap-x-8">
            <Link
              to="/sessions"
              className="focus-ring flex h-16 shrink-0 items-center rounded-md"
              aria-label="Highlite sessions"
            >
              <span className="sm:hidden">
                <BrandWordmark compact />
              </span>
              <span className="hidden sm:inline">
                <BrandWordmark />
              </span>
            </Link>

            {status === 'ready' ? (
              <nav
                aria-label="Workspace"
                className="order-last flex w-full flex-wrap gap-1 pb-2 lg:order-none lg:w-auto lg:pb-0"
              >
                {workspaceLinks.map((item) =>
                  'admin' in item && !isAdmin ? null : (
                    <Link
                      key={item.to}
                      to={item.to}
                      className="focus-ring rounded-md px-2 py-2 text-xs font-medium hover:bg-accent hover:text-foreground sm:px-3 sm:text-sm"
                      activeProps={{ className: 'bg-accent text-foreground' }}
                      inactiveProps={{ className: 'text-muted-foreground' }}
                    >
                      {item.label}
                    </Link>
                  ),
                )}
              </nav>
            ) : null}

            <div className="ml-auto flex min-w-0 items-center gap-2">
              <WorkspaceSwitcher />
              <AccountMenu />
            </div>
          </div>
        </div>
      </header>

      <main className="portal-container relative z-10 min-w-0 flex-1 py-8 lg:py-10">
        {children}
      </main>
    </div>
  );
}
