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
        <AlertTitle>Embed unavailable from this portal address</AlertTitle>
        <AlertDescription>
          This portal is open over plain HTTP on a network address, and browsers block that script
          on HTTPS sites. Open the portal over HTTPS or a localhost development origin, then copy
          the snippet. No install snippet is shown here because it would not work.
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
          The shared embed helper could not build a snippet for this key. Ask an admin to check the
          embed configuration.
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
        Paste this before the closing body tag. The runtime reads the public key from the script
        tag.
      </p>
    </div>
  );
}
