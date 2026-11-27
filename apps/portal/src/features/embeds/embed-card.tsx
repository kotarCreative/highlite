import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe2,
  KeyRound,
  LoaderCircle,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { toPortalError } from '@/features/backend/errors';
import { EmbedSnippet } from '@/features/embeds/embed-snippet';
import { embedHostname, formatEmbedDate } from '@/features/embeds/format';
import type { EmbedSummary } from '@/features/embeds/types';
import { CopyButton } from '@/features/portal/copy-button';

interface EmbedCardProps {
  embed: EmbedSummary;
  portalOrigin: string | null;
  isAdmin: boolean;
  highlighted: boolean;
  onRemove: (id: EmbedSummary['_id']) => Promise<unknown>;
}

export function EmbedCard({ embed, portalOrigin, isAdmin, highlighted, onRemove }: EmbedCardProps) {
  const [showSnippet, setShowSnippet] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (highlighted) {
      setShowSnippet(true);
    }
  }, [highlighted]);

  const metadataEntries = Object.entries(embed.metadata).sort(([a], [b]) => a.localeCompare(b));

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
    <Card
      className={
        highlighted ? 'gap-4 ring-2 ring-primary/35 ring-offset-2 ring-offset-background' : 'gap-4'
      }
    >
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="font-serif text-lg font-semibold break-words">
                {embed.name}
              </CardTitle>
              {highlighted ? (
                <Badge variant="highlight" className="font-normal">
                  New
                </Badge>
              ) : null}
            </div>
            <a
              href={embed.origin}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-full items-center gap-1.5 rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
              aria-label={`Open ${embed.origin} in a new tab`}
            >
              <Globe2 aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate font-mono">{embedHostname(embed.origin)}</span>
              <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
            </a>
          </div>

          <Badge variant="outline" className="gap-1.5 font-normal">
            <KeyRound aria-hidden="true" className="size-3" />
            Embed key
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
              Publishable key
            </p>
            <CopyButton
              value={embed.publicKey}
              label="Copy key"
              copiedLabel="Key copied"
              size="xs"
              variant="ghost"
            />
          </div>
          <code
            className="mt-2 block truncate font-mono text-xs text-foreground"
            title={embed.publicKey}
          >
            {embed.publicKey}
          </code>
        </div>

        {metadataEntries.length > 0 ? (
          <div className="space-y-2">
            <p className="text-[0.6875rem] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
              Public metadata
            </p>
            <div className="flex flex-wrap gap-1.5">
              {metadataEntries.map(([key, value]) => (
                <Badge
                  key={key}
                  variant="outline"
                  className="max-w-full gap-0 font-mono font-normal"
                  title={`${key}=${value}`}
                >
                  <span className="text-muted-foreground">{key}</span>
                  <span className="mx-1 text-muted-foreground">=</span>
                  <span className="truncate">{value || '""'}</span>
                </Badge>
              ))}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowSnippet((current) => !current)}
            aria-expanded={showSnippet}
            aria-controls={`embed-snippet-${embed._id}`}
          >
            {showSnippet ? (
              <ChevronUp aria-hidden="true" className="size-4" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
            {showSnippet ? 'Hide snippet' : 'Show snippet'}
          </Button>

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

        <div id={`embed-snippet-${embed._id}`}>
          {showSnippet ? (
            <EmbedSnippet portalOrigin={portalOrigin} publicKey={embed.publicKey} />
          ) : null}
        </div>

        {confirming ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
            <p className="text-sm font-medium text-foreground">Revoke this site?</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              The embed key stops bootstrapping immediately. This cannot be undone.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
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
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirming(false)}
                disabled={pending}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Couldn’t revoke the site</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>

      <CardFooter className="border-t border-border/70 pt-3">
        <p className="text-xs text-muted-foreground">
          Registered {formatEmbedDate(embed.createdAt)}
        </p>
      </CardFooter>
    </Card>
  );
}
