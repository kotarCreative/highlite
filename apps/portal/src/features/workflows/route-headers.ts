/**
 * Response headers for the private Automations pages.
 *
 * Automations show admin-only generated plans, connection labels, and run
 * metadata. They must never be cached, leak a portal URL as a referrer, or be
 * indexed.
 */
export function workflowsRouteHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  };
}
