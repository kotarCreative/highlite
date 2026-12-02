/**
 * Response headers for the private Integrations page.
 *
 * The page renders admin-only provider configuration and a write-only
 * credential form. It must never be cached, leak a portal URL as a referrer, or
 * be indexed.
 */
export function integrationsRouteHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  };
}
