/** Presentation-only helpers for embed rows. */

export function embedHostname(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function formatEmbedDate(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(timestamp));
}
