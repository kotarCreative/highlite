import { useMutation, useQuery_experimental } from 'convex/react';
import { ArrowRight, KeyRound, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeading } from '@/components/portal/page-heading';
import { api, type Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { EmbedForm } from '@/features/embeds/embed-form';
import { EmbedCountBadge, EmbedList } from '@/features/embeds/embed-list';
import type { EmbedDraft } from '@/features/embeds/types';
import { usePortalOrigin } from '@/features/portal/use-portal-origin';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';

function EmbedListSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <Card key={index} className="gap-4">
          <CardHeader className="gap-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-56" />
          </CardHeader>
          <CardContent className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-8 w-32" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

interface EmbedsDataProps {
  expectedOrgId: string;
  portalOrigin: string | null;
  isAdmin: boolean;
  highlightedId: Id<'embeds'> | null;
  onRemove: (id: Id<'embeds'>) => Promise<unknown>;
  onRetry: () => void;
}

function EmbedsData({
  expectedOrgId,
  portalOrigin,
  isAdmin,
  highlightedId,
  onRemove,
  onRetry,
}: EmbedsDataProps) {
  const result = useQuery_experimental({
    query: api.embeds.list,
    args: { expectedOrgId },
  });

  if (result.status === 'error' && toPortalError(result.error).code === 'workspace_changed') {
    return <WorkspaceSwitching />;
  }

  if (result.status === 'success' && result.data === null) {
    return <WorkspaceSwitching />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2
            id="registered-sites-heading"
            className="font-serif text-xl font-semibold tracking-tight text-foreground"
          >
            Registered sites
          </h2>
          {result.status === 'success' && result.data !== null ? (
            <EmbedCountBadge count={result.data.length} />
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          Keys are live as soon as a site is registered.
        </p>
      </div>

      {result.status === 'pending' ? (
        <div role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading registered sites</span>
          <EmbedListSkeleton />
        </div>
      ) : result.status === 'error' ? (
        <ErrorNotice
          title="Couldn’t load registered sites"
          description={toPortalError(result.error).message}
          onRetry={onRetry}
        />
      ) : result.data === null ? null : (
        <EmbedList
          embeds={result.data}
          portalOrigin={portalOrigin}
          isAdmin={isAdmin}
          highlightedId={highlightedId}
          onRemove={onRemove}
        />
      )}
    </div>
  );
}

interface EmbedsPageProps {
  expectedOrgId: string;
  workspaceName: string;
  roleLabel: string;
  isAdmin: boolean;
}

/**
 * The signed-in, organization-scoped embed dashboard.
 *
 * Mounted under a boundary that has already confirmed the signed organization
 * with `api.workspaces.current` and created the workspace record when it was
 * absent. `isAdmin` drives presentation only; Convex rechecks the membership.
 */
export function EmbedsPage({ expectedOrgId, workspaceName, roleLabel, isAdmin }: EmbedsPageProps) {
  const createEmbed = useMutation(api.embeds.create);
  const removeEmbed = useMutation(api.embeds.remove);
  const portalOrigin = usePortalOrigin();

  const [highlightedId, setHighlightedId] = useState<Id<'embeds'> | null>(null);
  const [queryAttempt, setQueryAttempt] = useState(0);

  async function handleCreate(draft: EmbedDraft): Promise<Id<'embeds'>> {
    const embedId = await createEmbed({ ...draft, expectedOrgId });
    setHighlightedId(embedId);
    return embedId;
  }

  async function handleRemove(id: Id<'embeds'>) {
    await removeEmbed({ id, expectedOrgId });
    setHighlightedId((current) => (current === id ? null : current));
  }

  return (
    <div className="space-y-8">
      <PageHeading
        eyebrow={`${workspaceName} · Embeds`}
        title="Sites that carry the recorder"
        description={
          <>
            Register the exact origins where Highlite should load. Each site gets a publishable key
            and a small install snippet. Captures remain in the visitor’s browser.
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="gap-1.5 font-normal">
              <ShieldCheck aria-hidden="true" className="size-3" />
              Configuration only
            </Badge>
            <Badge variant="outline" className="gap-1.5 font-normal">
              {roleLabel}
            </Badge>
            <Button asChild variant="outline" size="sm">
              <Link to="/workspace">
                Manage team
                <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
        <section aria-labelledby="registered-sites-heading" className="min-w-0">
          <EmbedsData
            key={`${expectedOrgId}-${queryAttempt}`}
            expectedOrgId={expectedOrgId}
            portalOrigin={portalOrigin}
            isAdmin={isAdmin}
            highlightedId={highlightedId}
            onRemove={handleRemove}
            onRetry={() => setQueryAttempt((attempt) => attempt + 1)}
          />
        </section>

        <aside className="min-w-0 space-y-5 lg:sticky lg:top-24">
          <EmbedForm isAdmin={isAdmin} onCreate={handleCreate} />

          <Card className="gap-4 border-border/70 bg-card/70">
            <CardHeader className="gap-2">
              <CardTitle className="flex items-center gap-2 font-serif text-lg">
                <Sparkles aria-hidden="true" className="size-4" />
                How it fits together
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="space-y-3 text-sm text-muted-foreground">
                <li className="flex gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-background font-mono text-[0.6875rem] text-foreground">
                    1
                  </span>
                  Register the exact origin, such as a production app domain.
                </li>
                <li className="flex gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-background font-mono text-[0.6875rem] text-foreground">
                    2
                  </span>
                  Copy the versioned snippet into that site.
                </li>
                <li className="flex gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-background font-mono text-[0.6875rem] text-foreground">
                    3
                  </span>
                  People capture in the browser and download a ZIP locally.
                </li>
              </ol>
              <div className="mt-4 flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs leading-5 text-muted-foreground">
                <KeyRound aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                <p>
                  The public key selects configuration; it never authorizes a write. The server
                  always resolves tenancy from the signed Better Auth organization.
                </p>
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
