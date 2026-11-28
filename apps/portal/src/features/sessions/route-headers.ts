/**
 * Response headers for the private Sessions pages.
 *
 * These are HTML pages behind the signed portal shell. They must never be
 * cached by a shared proxy or the browser, and they must not leak a portal URL
 * as a referrer to any origin. TanStack Start merges these into the SSR
 * response; every fetch and native subresource also sets its own no-cache or
 * no-referrer policy.
 */
export function sessionsRouteHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  };
}
