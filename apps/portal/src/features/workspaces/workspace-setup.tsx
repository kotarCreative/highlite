import { useNavigate } from '@tanstack/react-router';
import {
  ArrowRight,
  CircleCheck,
  Globe2,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useConvex, useConvexAuth, useMutation } from 'convex/react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { BrandWordmark } from '@/features/portal/brand';
import { registerFirstSite } from '@/features/workspaces/workspace-first-site';
import type { PreparedWorkspaceSetup } from '@/features/workspaces/workspace-first-site';
import { authClient } from '@/lib/auth-client';

export type WorkspaceSetupPhase = 'activation' | 'site';

export type WorkspaceSetupState =
  | { status: 'idle' }
  | {
      status: 'running';
      phase: WorkspaceSetupPhase;
      organizationId: string;
      previousOrganizationId: string | null;
      draft: PreparedWorkspaceSetup;
    }
  | {
      status: 'failed';
      phase: WorkspaceSetupPhase;
      organizationId: string;
      previousOrganizationId: string | null;
      draft: PreparedWorkspaceSetup;
      message: string;
    }
  | {
      status: 'success';
      organizationId: string;
      previousOrganizationId: string | null;
      draft: PreparedWorkspaceSetup;
      siteId: string;
    };

interface BeginWorkspaceSetupInput {
  organizationId: string;
  previousOrganizationId: string | null;
  draft: PreparedWorkspaceSetup;
  onCreated?: () => Promise<void> | void;
}

interface WorkspaceSetupContextValue {
  state: WorkspaceSetupState;
  begin: (input: BeginWorkspaceSetupInput) => boolean;
  retry: () => void;
  finish: () => void;
}

const WorkspaceSetupContext = createContext<WorkspaceSetupContextValue | null>(null);

export function useWorkspaceSetup(): WorkspaceSetupContextValue {
  const value = useContext(WorkspaceSetupContext);
  if (value === null) {
    throw new Error('useWorkspaceSetup must be used inside WorkspaceSetupProvider.');
  }
  return value;
}

const CONVEX_READY_TIMEOUT_MS = 5_000;
const CONVEX_READY_POLL_MS = 50;
const SITE_LOOKUP_ATTEMPTS = 3;
const SITE_RETRY_DELAY_MS = 200;

/**
 * Owns the async part of first-workspace setup above the workspace status
 * switch. Creating the organization makes Better Auth report a new active
 * workspace immediately, so the onboarding card would otherwise unmount before
 * the first-site write finished. Keeping this state in a provider lets a failed
 * activation or site write stay visible with an explicit retry, and retries
 * always use the same organization.
 *
 * The Better Auth activation response can arrive before Convex has a usable
 * token. Reads go through `useConvexAuth()` readiness, and every site write is
 * preceded by a tenant-scoped lookup so a retry adopts an existing site instead
 * of inserting a duplicate.
 */
export function WorkspaceSetupProvider({ children }: { children: ReactNode }) {
  const createSite = useMutation(api.embeds.create);
  const convex = useConvex();
  const { isAuthenticated } = useConvexAuth();
  const authenticatedRef = useRef(isAuthenticated);
  const [state, setState] = useState<WorkspaceSetupState>({ status: 'idle' });
  const onCreatedRef = useRef<(() => Promise<void> | void) | undefined>(undefined);
  const runningRef = useRef(false);

  useEffect(() => {
    authenticatedRef.current = isAuthenticated;
  }, [isAuthenticated]);

  async function waitForReady() {
    const deadline = Date.now() + CONVEX_READY_TIMEOUT_MS;
    while (!authenticatedRef.current && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, CONVEX_READY_POLL_MS));
    }
    // Let the active-organization write become visible to the Convex tenant
    // resolver before retrying a lookup or a definitely-unwritten insert.
    await new Promise((resolve) => setTimeout(resolve, SITE_RETRY_DELAY_MS));
  }

  async function findSite(input: { expectedOrgId: string; origin: string }) {
    let lastMessage = 'The workspace connection isn’t ready yet. Try again.';

    for (let attempt = 0; attempt < SITE_LOOKUP_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await waitForReady();
      }
      try {
        const sites = await convex.query(api.embeds.list, {
          expectedOrgId: input.expectedOrgId,
        });
        if (sites === null) {
          lastMessage = 'The active workspace is still syncing. Try again.';
          continue;
        }
        const existing = sites.find((site) => site.origin === input.origin);
        return { ok: true as const, siteId: existing?._id ?? null };
      } catch (error) {
        const mapped = toPortalError(error);
        if (mapped.code === 'forbidden') {
          return { ok: false as const, message: mapped.message, retryable: false };
        }
        // A read lookup cannot duplicate a site, so other failures are safe to
        // retry while the signed organization and Convex token catch up.
        lastMessage = mapped.message;
      }
    }

    return { ok: false as const, message: lastMessage, retryable: true };
  }

  async function run(
    organizationId: string,
    previousOrganizationId: string | null,
    draft: PreparedWorkspaceSetup,
    options: { waitBeforeRetry?: boolean } = {},
  ) {
    runningRef.current = true;
    let phase: WorkspaceSetupPhase = 'activation';
    setState({ status: 'running', phase, organizationId, previousOrganizationId, draft });

    try {
      if (options.waitBeforeRetry) {
        // Give an ambiguous first write time to become visible before the
        // explicit retry's existing-site lookup runs.
        await waitForReady();
      }
      const result = await registerFirstSite(
        {
          setActive: async (id) => {
            phase = 'activation';
            setState({
              status: 'running',
              phase,
              organizationId,
              previousOrganizationId,
              draft,
            });
            return authClient.organization.setActive({ organizationId: id });
          },
          getActiveOrganizationId: async () => {
            const session = await authClient.getSession();
            if (session.error) {
              return null;
            }
            return session.data?.session?.activeOrganizationId ?? null;
          },
          findSite,
          waitForReady,
          createSite: async (siteInput) => {
            phase = 'site';
            setState({
              status: 'running',
              phase,
              organizationId,
              previousOrganizationId,
              draft,
            });
            try {
              const siteId = await createSite({ ...siteInput, metadata: {} });
              return { ok: true as const, siteId };
            } catch (error) {
              const mapped = toPortalError(error);
              // These codes are thrown before a write commits. Any other
              // failure, including a transport error with no stable code, may
              // have committed and must stay manual so the retry can look it up.
              const retryable =
                mapped.code === 'unauthenticated' ||
                mapped.code === 'no_organization' ||
                mapped.code === 'workspace_changed';
              return {
                ok: false as const,
                message:
                  mapped.code === 'workspace_changed'
                    ? 'Your active workspace changed before the first site was registered. Open Admin → Sites from the workspace you are in, or switch back and retry.'
                    : mapped.message,
                retryable,
              };
            }
          },
        },
        { organizationId, previousOrganizationId, draft },
      );

      if (result.ok) {
        setState({
          status: 'success',
          organizationId,
          previousOrganizationId,
          draft,
          siteId: result.siteId,
        });
        const onCreated = onCreatedRef.current;
        if (onCreated) {
          void (async () => {
            try {
              await onCreated();
            } catch {
              // A refresh failure must not turn a completed setup into an error.
            }
          })();
        }
      } else {
        setState({
          status: 'failed',
          phase: result.phase,
          organizationId,
          previousOrganizationId,
          draft,
          message: result.message,
        });
      }
    } catch {
      setState({
        status: 'failed',
        phase,
        organizationId,
        previousOrganizationId,
        draft,
        message: 'Something went wrong while finishing setup. Try again.',
      });
    } finally {
      runningRef.current = false;
    }
  }

  function begin(input: BeginWorkspaceSetupInput): boolean {
    if (runningRef.current || state.status !== 'idle') {
      return false;
    }
    onCreatedRef.current = input.onCreated;
    void run(input.organizationId, input.previousOrganizationId, input.draft);
    return true;
  }

  function retry() {
    if (runningRef.current || state.status !== 'failed') {
      return;
    }
    // Re-read the live active organization instead of assuming it is still the
    // setup organization. The pure helper refuses to restore it over a switch.
    void run(state.organizationId, state.previousOrganizationId, state.draft, {
      waitBeforeRetry: true,
    });
  }

  function finish() {
    if (runningRef.current) {
      return;
    }
    onCreatedRef.current = undefined;
    setState({ status: 'idle' });
  }

  return (
    <WorkspaceSetupContext.Provider value={{ state, begin, retry, finish }}>
      {children}
    </WorkspaceSetupContext.Provider>
  );
}

function SetupProgress({ state }: { state: Extract<WorkspaceSetupState, { status: 'running' }> }) {
  return (
    <Card className="mx-auto max-w-xl gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <LoaderCircle aria-hidden="true" className="size-5 animate-spin" />
        </div>
        <CardTitle className="font-serif text-xl">Setting up {state.draft.name}</CardTitle>
        <CardDescription>
          We’re activating the workspace and registering its first site.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Globe2 aria-hidden="true" className="size-4 shrink-0" />
          <code className="truncate font-mono text-xs text-foreground">
            {state.draft.site.origin}
          </code>
        </p>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {state.phase === 'activation'
            ? 'Activating the workspace…'
            : 'Registering the first site…'}
        </p>
      </CardContent>
    </Card>
  );
}

function SetupFailure({ state }: { state: Extract<WorkspaceSetupState, { status: 'failed' }> }) {
  const setup = useWorkspaceSetup();
  const navigate = useNavigate();

  async function openAdmin() {
    try {
      await navigate({ to: '/admin', replace: true });
    } catch {
      // Navigation is not part of setup success; finish still reveals the app.
    } finally {
      setup.finish();
    }
  }

  return (
    <Card className="mx-auto max-w-xl gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-destructive/30 bg-destructive/5 text-destructive">
          <ShieldAlert aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">
          {state.phase === 'activation'
            ? 'Workspace created, activation needs a retry'
            : 'Workspace created, first site not registered'}
        </CardTitle>
        <CardDescription>
          {state.draft.name} exists. Only the first-site step is unfinished, so retrying won’t
          create another workspace.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            First site
          </p>
          <p
            className="mt-2 truncate font-mono text-xs text-foreground"
            title={state.draft.site.origin}
          >
            {state.draft.site.origin}
          </p>
        </div>

        <Alert variant="destructive">
          <AlertTitle>Couldn’t finish the first site</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>

        <p className="text-xs leading-5 text-muted-foreground">
          If you reload now, the workspace stays. You can add this site later from Admin → Sites.
        </p>

        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="highlight" onClick={setup.retry}>
            <RefreshCw aria-hidden="true" className="size-4" />
            Retry first site
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void openAdmin();
            }}
          >
            Open Admin → Sites
            <ArrowRight aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SetupSuccess({ state }: { state: Extract<WorkspaceSetupState, { status: 'success' }> }) {
  const setup = useWorkspaceSetup();
  const navigate = useNavigate();

  async function openAdmin() {
    try {
      await navigate({ to: '/admin', replace: true });
    } catch {
      // Navigation is not part of setup success; finish still reveals the app.
    } finally {
      setup.finish();
    }
  }

  return (
    <Card className="mx-auto max-w-xl gap-5">
      <CardHeader className="gap-2">
        <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-foreground">
          <CircleCheck aria-hidden="true" className="size-5" />
        </div>
        <CardTitle className="font-serif text-xl">Workspace ready</CardTitle>
        <CardDescription>
          {state.draft.site.origin} is registered as the first site for {state.draft.name}.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <p className="text-sm leading-6 text-muted-foreground">
          Next, open Admin → Sites and copy the ready-to-paste install snippet. It already carries
          this site’s upload capability, so there is nothing to edit before installing it on the
          site.
        </p>

        <Button
          type="button"
          variant="highlight"
          onClick={() => {
            void openAdmin();
          }}
        >
          Open Admin → Sites
          <ArrowRight aria-hidden="true" className="size-4" />
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * Full-page setup state. `WorkspaceApp` renders this above the normal session
 * switch while the provider is running, failed, or successful.
 */
export function WorkspaceFirstSiteSetup() {
  const { state } = useWorkspaceSetup();

  if (state.status === 'idle') {
    return null;
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <div className="mx-auto flex w-full max-w-6xl items-center px-4 py-5 sm:px-6">
        <BrandWordmark />
      </div>

      <main className="flex flex-1 items-center justify-center px-4 pb-16 sm:px-6">
        <div className="w-full max-w-xl space-y-8">
          <p className="text-sm font-medium tracking-[0.16em] text-muted-foreground uppercase">
            First workspace setup
          </p>
          {state.status === 'running' ? <SetupProgress state={state} /> : null}
          {state.status === 'failed' ? <SetupFailure state={state} /> : null}
          {state.status === 'success' ? <SetupSuccess state={state} /> : null}
        </div>
      </main>
    </div>
  );
}
