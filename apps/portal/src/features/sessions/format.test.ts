import { describe, expect, it } from 'vitest';

import { SESSIONS_MAX_FRAMES } from '@/features/sessions/session-contract';
import {
  displayedFrameNumbers,
  formatBytes,
  formatDuration,
  formatSessionDate,
  frameNarrationByFrame,
  sessionDisplayTitle,
  sessionHost,
} from '@/features/sessions/format';

describe('session formatting', () => {
  it('formats a received date for the reviewer locale', () => {
    const timestamp = new Date(2026, 0, 15, 10, 30).getTime();
    expect(formatSessionDate(timestamp)).toContain('2026');
    expect(formatSessionDate(Number.NaN)).toBe('Unknown date');
  });

  it.each([
    [undefined, '—'],
    [0, '0 ms'],
    [250, '250 ms'],
    [1_500, '1.5 s'],
    [12_400, '12 s'],
    [60_000, '1:00'],
    [65_000, '1:05'],
    [3_665_000, '1:01:05'],
  ])('formats duration %s as %s', (durationMs, expected) => {
    expect(formatDuration(durationMs)).toBe(expected);
  });

  it.each([
    [0, '0 B'],
    [512, '512 B'],
    [1_024, '1.0 KB'],
    [1_536, '1.5 KB'],
    [10 * 1_024, '10 KB'],
    [1_572_864, '1.5 MB'],
    [20 * 1_024 * 1_024, '20 MB'],
  ])('formats %s bytes as %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it('uses a truthful fallback title', () => {
    expect(sessionDisplayTitle({ pageTitle: undefined })).toBe('Untitled session');
    expect(sessionDisplayTitle({ pageTitle: '   ' })).toBe('Untitled session');
    expect(sessionDisplayTitle({ pageTitle: 'Billing settings' })).toBe('Billing settings');
  });

  it('shows only an http(s) host as text', () => {
    expect(sessionHost('https://example.com/a/b?c=1')).toBe('example.com');
    expect(sessionHost('http://127.0.0.1:5173/path')).toBe('127.0.0.1:5173');
    expect(sessionHost('javascript:alert(1)')).toBeNull();
    expect(sessionHost('not a url')).toBeNull();
    expect(sessionHost(undefined)).toBeNull();
  });

  it('produces 1-based bounded frame numbers', () => {
    expect(displayedFrameNumbers(0)).toEqual([]);
    expect(displayedFrameNumbers(-2)).toEqual([]);
    expect(displayedFrameNumbers(3)).toEqual([1, 2, 3]);
    const bounded = displayedFrameNumbers(SESSIONS_MAX_FRAMES + 5);
    expect(bounded).toHaveLength(SESSIONS_MAX_FRAMES);
    expect(bounded.at(-1)).toBe(SESSIONS_MAX_FRAMES);
  });

  it('maps narration only onto its matching frame numbers', () => {
    const byFrame = frameNarrationByFrame([
      { frame: 1, said: 'First.' },
      { frame: 3, said: 'Third.' },
    ]);
    expect(byFrame.get(1)).toBe('First.');
    expect(byFrame.get(2)).toBeUndefined();
    expect(byFrame.get(3)).toBe('Third.');
    expect(frameNarrationByFrame(undefined).size).toBe(0);
  });
});
