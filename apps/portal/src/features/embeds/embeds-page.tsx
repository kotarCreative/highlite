import { useMutation, useQuery_experimental } from 'convex/react';
import { useState } from 'react';

import { ErrorNotice } from '@/components/portal/error-notice';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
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
    <div className="grid gap-4 2xl:grid-cols-2" aria-hidden="true">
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
      <h2 id="sites-heading" className="font-serif text-xl font-semibold">
        Registered sites
      </h2>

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

  async function handleCreate(draft: EmbedDraft): Promise<Id<'embeds'>> {
    // Keep the existing backend arg shape, but do not expose the retired
    // site-metadata editor. New sites write an empty legacy map.
    const embedId = await createEmbed({ ...draft, metadata: {}, expectedOrgId });
    setHighlightedId(embedId);
    return embedId;
  }

  async function handleRemove(id: Id<'embeds'>) {
    await removeEmbed({ id, expectedOrgId });
    setHighlightedId((current) => (current === id ? null : current));
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] lg:items-start">
      <section aria-labelledby="sites-heading" className="min-w-0">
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

      <aside className="min-w-0 lg:sticky lg:top-24">
        <EmbedForm isAdmin={isAdmin} onCreate={handleCreate} />
      </aside>
    </div>
  );
}
