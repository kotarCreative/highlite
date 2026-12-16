import { ExternalLink, Eye, EyeOff, Globe2, LoaderCircle, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toPortalError } from '@/features/backend/errors';
import { EmbedSnippet } from '@/features/embeds/embed-snippet';
import { embedHostname, formatEmbedDate } from '@/features/embeds/format';
import type { EmbedSummary } from '@/features/embeds/types';
import { CopyButton } from '@/features/portal/copy-button';

interface EmbedCardProps {
  embed: EmbedSummary;
  portalOrigin: string | null;
  convexSiteUrl: string | null;
  isAdmin: boolean;
  highlighted: boolean;
  onRemove: (id: EmbedSummary['_id']) => Promise<unknown>;
}

export function EmbedCard({
  embed,
  portalOrigin,
  convexSiteUrl,
  isAdmin,
  highlighted,
  onRemove,
}: EmbedCardProps) {
  const [revealed, setRevealed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isWildcard = embed.origin.includes('*');

  async function handleRemove() {
    if (pending) {
      return;
    }

    setPending(true);
    setError(null);
    try {
      await onRemove(embed._id);
    } catch (caught) {
      const mapped = toPortalError(caught);
      setError(
        mapped.code === 'workspace_changed'
          ? 'Your active workspace changed before the site was revoked. Nothing was removed.'
          : mapped.message,
      );
      setPending(false);
    }
  }

  return (
    <li
      className={
        highlighted
          ? 'rounded-lg px-4 py-3 ring-2 ring-primary/35 ring-offset-2 ring-offset-background'
          : 'px-4 py-3'
      }
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-serif text-base font-semibold break-words">{embed.name}</h3>
            {highlighted ? (
              <Badge variant="highlight" className="font-normal">
                New
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {isWildcard ? (
              <span className="inline-flex max-w-full items-center gap-1.5" title={embed.origin}>
                <Globe2 aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate font-mono">{embedHostname(embed.origin)}</span>
              </span>
            ) : (
              <a
                href={embed.origin}
                target="_blank"
                rel="noreferrer"
                className="inline-flex max-w-full items-center gap-1.5 rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
                aria-label={`Open ${embed.origin} in a new tab`}
              >
                <Globe2 aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate font-mono">{embedHostname(embed.origin)}</span>
                <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
              </a>
            )}
            <span aria-hidden="true">·</span>
            <span>Added {formatEmbedDate(embed.createdAt)}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <div className="flex items-center gap-0.5">
            <span className="mr-1 text-[0.6875rem] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
              Key
            </span>
            <code
              className="max-w-40 truncate font-mono text-xs text-foreground"
              title={revealed ? embed.publicKey : undefined}
            >
              {revealed ? embed.publicKey : '••••••••••••••••'}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setRevealed((current) => !current)}
              aria-label={revealed ? 'Hide publishable key' : 'Reveal publishable key'}
              aria-pressed={revealed}
              title={revealed ? 'Hide publishable key' : 'Reveal publishable key'}
            >
              {revealed ? (
                <EyeOff aria-hidden="true" className="size-4" />
              ) : (
                <Eye aria-hidden="true" className="size-4" />
              )}
            </Button>
            <CopyButton
              value={embed.publicKey}
              label="Copy publishable key"
              copiedLabel="Key copied"
              iconOnly
              size="icon-sm"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
            />
          </div>

          <EmbedSnippet
            portalOrigin={portalOrigin}
            publicKey={embed.publicKey}
            installToken={embed.installToken}
            convexSiteUrl={convexSiteUrl}
          />

          {isAdmin ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => {
                setConfirming(true);
                setError(null);
              }}
              aria-expanded={confirming}
            >
              <Trash2 aria-hidden="true" className="size-4" />
              Revoke
            </Button>
          ) : null}
        </div>
      </div>

      {confirming ? (
        <div className="mt-3 border-t pt-3">
          <p className="text-sm font-medium text-foreground">Revoke this site?</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            The install snippet stops working immediately. This can’t be undone.
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirming(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                void handleRemove();
              }}
              disabled={pending}
            >
              {pending ? (
                <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Trash2 aria-hidden="true" className="size-4" />
              )}
              {pending ? 'Revoking…' : 'Revoke site'}
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <Alert variant="destructive" className="mt-3">
          <AlertTitle>Couldn’t revoke the site</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </li>
  );
}
