import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { CopyButton } from '@/features/portal/copy-button';
import {
  createEmbedSnippet,
  createEmbedUploadEndpoint,
  isSupportedPortalOrigin,
} from '@/lib/embed';

interface EmbedSnippetProps {
  portalOrigin: string | null;
  publicKey: string;
  /** Site-scoped upload capability from `embeds.list`, or null if unconfigured. */
  installToken: string | null;
  /** Public Convex `.site` origin from `VITE_CONVEX_SITE_URL`. */
  convexSiteUrl: string | null;
}

type SnippetResult =
  | { status: 'loading' }
  | { status: 'unsupported' }
  | { status: 'missing-endpoint' }
  | { status: 'missing-token' }
  | { status: 'invalid' }
  | { status: 'ready'; snippet: string };

/**
 * Renders the versioned script tag for one registered origin.
 *
 * The shared helper is the single source of truth for snippet shape. The exact
 * raw-source upload endpoint is derived from the portal's public Convex site
 * URL, and the token is the site-scoped capability the admin list already
 * derived for this origin. There is nothing to edit: the snippet is ready to
 * paste, and a missing endpoint or signing configuration hides the copy action
 * with a short status instead of showing a placeholder.
 */
export function EmbedSnippet({
  portalOrigin,
  publicKey,
  installToken,
  convexSiteUrl,
}: EmbedSnippetProps) {
  const [microphone, setMicrophone] = useState(false);
  const result = useMemo<SnippetResult>(() => {
    if (!portalOrigin) {
      return { status: 'loading' };
    }

    if (!convexSiteUrl) {
      return { status: 'missing-endpoint' };
    }

    if (!isSupportedPortalOrigin(portalOrigin)) {
      return { status: 'unsupported' };
    }

    if (!installToken) {
      return { status: 'missing-token' };
    }

    try {
      const uploadEndpoint = createEmbedUploadEndpoint(convexSiteUrl);
      return {
        status: 'ready',
        snippet: createEmbedSnippet(portalOrigin, publicKey, uploadEndpoint, installToken, {
          microphone,
        }),
      };
    } catch {
      return { status: 'invalid' };
    }
  }, [convexSiteUrl, installToken, microphone, portalOrigin, publicKey]);

  if (result.status === 'loading') {
    return (
      <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3" role="status">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  if (result.status === 'unsupported') {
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

  if (result.status === 'missing-endpoint') {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Upload endpoint unavailable</AlertTitle>
        <AlertDescription>
          This portal does not have its public Convex site URL yet, so a ready-to-paste snippet
          isn’t available.
        </AlertDescription>
      </Alert>
    );
  }

  if (result.status === 'missing-token') {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Upload capability unavailable</AlertTitle>
        <AlertDescription>
          Upload signing is not configured for this deployment, so this site’s snippet can’t be
          issued yet.
        </AlertDescription>
      </Alert>
    );
  }

  if (result.status === 'invalid') {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertTitle>Snippet unavailable</AlertTitle>
        <AlertDescription>
          A ready-to-paste snippet couldn’t be built for this site. Reload the portal and try again.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-3">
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
      <Label>
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={microphone}
          onChange={(event) => setMicrophone(event.currentTarget.checked)}
        />
        Ask visitors for microphone access when they start recording
      </Label>
      <pre className="overflow-x-auto rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-xs leading-5 text-foreground">
        <code className="font-mono break-all whitespace-pre-wrap">{result.snippet}</code>
      </pre>
      <Alert variant="success">
        <CircleCheck aria-hidden="true" />
        <AlertTitle>Ready to paste</AlertTitle>
        <AlertDescription>
          <p>
            This snippet already carries this site’s upload capability, limited to{' '}
            <code className="font-mono">{publicKey}</code> on this exact origin. Copy it as-is.
          </p>
          <p>
            The embed records raw source and uploads it to this Convex deployment when the visitor
            chooses Stop &amp; upload.
          </p>
        </AlertDescription>
      </Alert>
    </div>
  );
}
