import { Highlighter, Plus } from 'lucide-react';

import { EmptyState } from '@/components/portal/state-panel';
import { Button } from '@/components/ui/button';
import { EmbedCard } from '@/features/embeds/embed-card';
import type { EmbedSummary } from '@/features/embeds/types';

interface EmbedListProps {
  embeds: EmbedSummary[];
  portalOrigin: string | null;
  convexSiteUrl: string | null;
  isAdmin: boolean;
  highlightedId: string | null;
  onRemove: (id: EmbedSummary['_id']) => Promise<unknown>;
}

export function EmbedList({
  embeds,
  portalOrigin,
  convexSiteUrl,
  isAdmin,
  highlightedId,
  onRemove,
}: EmbedListProps) {
  if (embeds.length === 0) {
    return (
      <EmptyState
        icon={Highlighter}
        titleAs="h3"
        title="No sites yet"
        description="Add your first site to get an install snippet."
        action={
          isAdmin ? (
            <Button asChild variant="outline" size="sm">
              <a href="#add-site">
                <Plus aria-hidden="true" className="size-4" />
                Add your first site
              </a>
            </Button>
          ) : null
        }
      />
    );
  }

  return (
    <div className="grid gap-4 2xl:grid-cols-2">
      {embeds.map((embed) => (
        <EmbedCard
          key={embed._id}
          embed={embed}
          portalOrigin={portalOrigin}
          convexSiteUrl={convexSiteUrl}
          isAdmin={isAdmin}
          highlighted={highlightedId === embed._id}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}
