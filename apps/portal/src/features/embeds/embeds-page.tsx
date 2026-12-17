import { useMutation, useQuery_experimental } from 'convex/react';
import { Plus } from 'lucide-react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { api, type Id } from '@/features/backend/api';
import { toPortalError } from '@/features/backend/errors';
import { EmbedForm } from '@/features/embeds/embed-form';
import { EmbedList } from '@/features/embeds/embed-list';
import type { EmbedDraft } from '@/features/embeds/types';
import { usePortalOrigin } from '@/features/portal/use-portal-origin';
import { WorkspaceSwitching } from '@/features/workspaces/workspace-switching';

function EmbedListSkeleton() {
  return (
    <div
      className="divide-y divide-border rounded-xl border border-border bg-card"
      aria-hidden="true"
    >
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 space-y-1">
            <Skeleton className="h-5 w-40 max-w-full" />
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Skeleton className="size-3.5 shrink-0 rounded-sm" />
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-3 w-1 rounded-full" />
              <Skeleton className="h-4 w-24" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <div className="flex items-center gap-0.5">
              <Skeleton className="mr-1 h-3 w-7" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="size-8 rounded-md" />
              <Skeleton className="size-8 rounded-md" />
            </div>
            <Skeleton className="h-8 w-28 rounded-md" />
            <Skeleton className="h-8 w-20 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

interface EmbedsDataProps {
  expectedOrgId: string;
  portalOrigin: string | null;
  convexSiteUrl: string | null;
  isAdmin: boolean;
  highlightedId: Id<'embeds'> | null;
  onRemove: (id: Id<'embeds'>) => Promise<unknown>;
  onRetry: () => void;
}

function EmbedsData({
  expectedOrgId,
  portalOrigin,
  convexSiteUrl,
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
      {result.status === 'pending' ? (
        <div role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading sites</span>
          <EmbedListSkeleton />
        </div>
      ) : result.status === 'error' ? (
        <ErrorNotice
          title="Couldn’t load sites"
          description={toPortalError(result.error).message}
          onRetry={onRetry}
        />
      ) : result.data === null ? null : (
        <EmbedList
          embeds={result.data}
          portalOrigin={portalOrigin}
          convexSiteUrl={convexSiteUrl}
          isAdmin={isAdmin}
          highlightedId={highlightedId}
          onRemove={onRemove}
        />
      )}
    </div>
  );
}

interface SiteConfigurationProps {
  expectedOrgId: string;
  isAdmin: boolean;
}

/**
 * Site configuration for the active workspace.
 *
 * Mounted only from the admin console, under a boundary that has already
 * confirmed the signed organization with `api.workspaces.current`. `isAdmin`
 * is expected to be true here; Convex still rechecks the membership on every
 * write and the admin-only list query.
 */
export function SiteConfiguration({ expectedOrgId, isAdmin }: SiteConfigurationProps) {
  const createEmbed = useMutation(api.embeds.create);
  const removeEmbed = useMutation(api.embeds.remove);
  const portalOrigin = usePortalOrigin();
  const convexSiteUrl = import.meta.env.VITE_CONVEX_SITE_URL ?? null;

  const [highlightedId, setHighlightedId] = useState<Id<'embeds'> | null>(null);
  const [queryAttempt, setQueryAttempt] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  async function handleCreate(draft: EmbedDraft): Promise<Id<'embeds'>> {
    // Keep the existing backend arg shape, but do not expose the retired
    // site-metadata editor. New sites write an empty legacy map.
    const embedId = await createEmbed({ ...draft, metadata: {}, expectedOrgId });
    setHighlightedId(embedId);
    setCreateOpen(false);
    return embedId;
  }

  async function handleRemove(id: Id<'embeds'>) {
    await removeEmbed({ id, expectedOrgId });
    setHighlightedId((current) => (current === id ? null : current));
  }

  return (
    <Dialog open={createOpen} onOpenChange={setCreateOpen}>
      <section aria-labelledby="sites-heading" className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="sites-heading" className="font-serif text-xl font-semibold">
            Registered sites
          </h2>
          {isAdmin ? (
            <DialogTrigger asChild>
              <Button type="button" variant="highlight">
                <Plus aria-hidden="true" />
                Register a site
              </Button>
            </DialogTrigger>
          ) : null}
        </div>
        <p role="status" className="sr-only">
          {highlightedId ? 'Site registered. Its install snippet is ready to copy.' : ''}
        </p>
        <EmbedsData
          key={`${expectedOrgId}-${queryAttempt}`}
          expectedOrgId={expectedOrgId}
          portalOrigin={portalOrigin}
          convexSiteUrl={convexSiteUrl}
          isAdmin={isAdmin}
          highlightedId={highlightedId}
          onRemove={handleRemove}
          onRetry={() => setQueryAttempt((attempt) => attempt + 1)}
        />
      </section>

      {isAdmin && createOpen ? <EmbedForm onCreate={handleCreate} /> : null}
    </Dialog>
  );
}
