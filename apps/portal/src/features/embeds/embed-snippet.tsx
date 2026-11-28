import { TriangleAlert } from 'lucide-react';
import { useMemo } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { createEmbedSnippet, isSupportedPortalOrigin } from '@/lib/embed';
import { CopyButton } from '@/features/portal/copy-button';

interface EmbedSnippetProps {
  portalOrigin: string | null;
  publicKey: string;
}

/**
 * Renders the versioned script tag for one registered origin.
 *
 * The shared helper is the single source of truth for snippet shape. It is
 * called in `useMemo` so a bad key, an unhydrated portal origin, or a portal
 * served from an origin browsers would block is visible as an inline state
 * instead of crashing the list.
 */
export function EmbedSnippet({ portalOrigin, publicKey }: EmbedSnippetProps) {
  const result = useMemo(() => {
    if (!portalOrigin) {
      return null;
    }

    if (!isSupportedPortalOrigin(portalOrigin)) {
      return { unsupported: true as const };
    }

    try {
      return { snippet: createEmbedSnippet(portalOrigin, publicKey) };
    } catch {
      return { error: true as const };
    }
  }, [portalOrigin, publicKey]);

  if (result === null) {
    return (
      <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3" role="status">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  if ('unsupported' in result) {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Embed unavailable from this address</AlertTitle>
        <AlertDescription>
          Highlite is open over plain HTTP on a network address, so browsers will block the script
          on HTTPS sites. Open it over HTTPS or a localhost development origin, then copy the
          snippet.
        </AlertDescription>
      </Alert>
    );
  }

  if ('error' in result) {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Snippet unavailable</AlertTitle>
        <AlertDescription>
          The install snippet couldn’t be built for this key. Check the site configuration and try
          again.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">Install snippet</p>
        <CopyButton
          value={result.snippet}
          label="Copy snippet"
          copiedLabel="Snippet copied"
          size="xs"
          variant="secondary"
        />
      </div>
      <pre className="overflow-x-auto rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-xs leading-5 text-foreground">
        <code className="font-mono break-all whitespace-pre-wrap">{result.snippet}</code>
      </pre>
      <p className="text-[0.6875rem] leading-4 text-muted-foreground">
        Paste this before the closing body tag. Captures save locally by default; to send compiled
        captures to your relay, add <code className="font-mono">data-highlite-relay-endpoint</code>{' '}
        and <code className="font-mono">data-highlite-relay-token</code> to this tag.
      </p>
    </div>
  );
}
