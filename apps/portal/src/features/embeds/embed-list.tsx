import { Highlighter } from 'lucide-react';

import { EmptyState } from '@/components/portal/state-panel';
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
        description="Register your first site to get an install snippet."
      />
    );
  }

  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card">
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
    </ul>
  );
}
