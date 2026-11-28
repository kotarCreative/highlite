import {
  SESSIONS_MAX_FRAMES,
  type SessionFrameNarration,
  type SessionRow,
} from '@/features/sessions/session-contract';

/** Presentation-only helpers for reviewed session rows and detail. */

const UNTITLED_SESSION = 'Untitled session';

export function formatSessionDate(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return '—';
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`;
  if (durationMs < 60_000) {
    const seconds = durationMs / 1_000;
    return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  }

  const totalSeconds = Math.round(durationMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}:${String(seconds).padStart(2, '0')}`;

  const hours = Math.floor(minutes / 60);
  return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1_024) return `${Math.round(bytes)} B`;

  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1_024;
  let unitIndex = 0;
  while (value >= 1_024 && unitIndex < units.length - 1) {
    value /= 1_024;
    unitIndex += 1;
  }

  const digits = value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

/** Title shown to the reviewer; never derived from HTML or a URL. */
export function sessionDisplayTitle(row: Pick<SessionRow, 'pageTitle'>): string {
  const title = row.pageTitle?.trim();
  return title ? title : UNTITLED_SESSION;
}

/**
 * Host of the captured page as plain display text. It is never turned into an
 * anchor, so a capture cannot navigate the reviewer to another origin.
 */
export function sessionHost(pageUrl: string | undefined): string | null {
  if (!pageUrl) return null;
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.host || null;
  } catch {
    return null;
  }
}

/** Deterministic frame numbers bounded by the shared relay/compiler ceiling. */
export function displayedFrameNumbers(frameCount: number): number[] {
  if (!Number.isSafeInteger(frameCount) || frameCount <= 0) return [];
  const count = Math.min(frameCount, SESSIONS_MAX_FRAMES);
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** Map detail-only excerpts onto their one-based frame numbers. */
export function frameNarrationByFrame(
  narration: readonly SessionFrameNarration[] | undefined,
): ReadonlyMap<number, string> {
  const byFrame = new Map<number, string>();
  for (const entry of narration ?? []) {
    byFrame.set(entry.frame, entry.said);
  }
  return byFrame;
}
