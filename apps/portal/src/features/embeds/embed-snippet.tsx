import { useMemo } from 'react';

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
 * Build the ready-to-paste snippet for one site. The microphone opt-in is part
 * of the issued snippet so copied installs always allow narration.
 */
export function createSiteInstallSnippet(
  portalOrigin: string,
  publicKey: string,
  uploadEndpoint: string,
  installToken: string,
): string {
  return createEmbedSnippet(portalOrigin, publicKey, uploadEndpoint, installToken, {
    microphone: true,
  });
}

/**
 * Renders the copy action for one registered site's install snippet.
 *
 * The shared helper is the single source of truth for snippet shape. The exact
 * raw-source upload endpoint is derived from the portal's public Convex site
 * URL, and the token is the site-scoped capability the admin list already
 * derived for this site. There is nothing to edit: the snippet is ready to
 * paste, and a missing endpoint or signing configuration hides the copy action
 * with a short status instead of showing a placeholder.
 */
export function EmbedSnippet({
  portalOrigin,
  publicKey,
  installToken,
  convexSiteUrl,
}: EmbedSnippetProps) {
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
        snippet: createSiteInstallSnippet(portalOrigin, publicKey, uploadEndpoint, installToken),
      };
    } catch {
      return { status: 'invalid' };
    }
  }, [convexSiteUrl, installToken, portalOrigin, publicKey]);

  if (result.status === 'loading') {
    return (
      <div className="inline-flex" role="status" aria-label="Loading install snippet">
        <Skeleton className="h-8 w-28 rounded-md" />
      </div>
    );
  }

  if (result.status === 'unsupported') {
    return (
      <span role="alert" className="max-w-xs text-xs leading-5 text-destructive">
        Embed unavailable from this address. Highlite must be opened over HTTPS or a localhost
        origin before the snippet can be copied.
      </span>
    );
  }

  if (result.status === 'missing-endpoint') {
    return (
      <span role="alert" className="max-w-xs text-xs leading-5 text-destructive">
        Upload endpoint unavailable. This portal does not have its public Convex site URL yet, so
        its install snippet isn’t available.
      </span>
    );
  }

  if (result.status === 'missing-token') {
    return (
      <span role="alert" className="max-w-xs text-xs leading-5 text-destructive">
        Upload capability unavailable. Upload signing is not configured for this deployment, so this
        site’s snippet can’t be issued yet.
      </span>
    );
  }

  if (result.status === 'invalid') {
    return (
      <span role="alert" className="max-w-xs text-xs leading-5 text-destructive">
        Snippet unavailable. The install snippet couldn’t be built for this site. Reload the portal
        and try again.
      </span>
    );
  }

  return (
    <CopyButton
      value={result.snippet}
      label="Copy snippet"
      copiedLabel="Snippet copied"
      size="sm"
      variant="secondary"
    />
  );
}
