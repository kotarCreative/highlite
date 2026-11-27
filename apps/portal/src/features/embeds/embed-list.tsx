import { Highlighter, Plus } from 'lucide-react';

import { EmptyState } from '@/components/portal/state-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmbedCard } from '@/features/embeds/embed-card';
import type { EmbedSummary } from '@/features/embeds/types';

interface EmbedListProps {
  embeds: EmbedSummary[];
  portalOrigin: string | null;
  isAdmin: boolean;
  highlightedId: string | null;
  onRemove: (id: EmbedSummary['_id']) => Promise<unknown>;
}

export function EmbedList({
  embeds,
  portalOrigin,
  isAdmin,
  highlightedId,
  onRemove,
}: EmbedListProps) {
  if (embeds.length === 0) {
    return (
      <EmptyState
        icon={Highlighter}
        titleAs="h2"
        title="No sites yet"
        description="Register the first origin where your team wants the recorder. Each site gets its own publishable key and install snippet."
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
    <div className="space-y-4">
      {embeds.map((embed) => (
        <EmbedCard
          key={embed._id}
          embed={embed}
          portalOrigin={portalOrigin}
          isAdmin={isAdmin}
          highlighted={highlightedId === embed._id}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}

export function EmbedCountBadge({ count }: { count: number }) {
  return (
    <Badge variant="secondary" className="font-normal">
      {count} {count === 1 ? 'site' : 'sites'}
    </Badge>
  );
}
