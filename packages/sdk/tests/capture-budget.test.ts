import { describe, expect, it } from 'vitest';
import type { HighliteBundle } from '@highlite/core';
import {
  RAW_CAPTURE_UPLOAD_MAX_BYTES,
  RAW_CAPTURE_UPLOAD_WARNING_BYTES,
  VIDEO_CAPTURE_MAX_BYTES,
  VIDEO_CAPTURE_MAX_DURATION_MS,
  estimateRawCaptureSize,
  videoCaptureLimitMessage,
  videoCaptureStatus,
} from '../src/index';
import { captureArchiveEntries, estimateRawCaptureEntries } from '../src/capture-budget';

function bundle(videoBytes = 3): HighliteBundle {
  return {
    manifest: {
      schemaVersion: '0.1.0',
      sessionId: 'session-1',
      createdAt: '2026-12-11T00:00:00.000Z',
      page: { initialUrl: 'https://app.example.com/', title: 'App' },
      durationMs: 1_000,
      timeline: [],
      targets: [],
      annotations: [],
      transcript: [],
      keyframes: [],
      artifacts: { video: 'video.webm' },
      videoOffsetMs: 0,
      captureWarnings: [],
    },
    summary: '# Capture',
    files: {
      'video.webm': new Blob([new Uint8Array(videoBytes)], { type: 'video/webm' }),
    },
    processing: { kind: 'raw' },
  };
}

describe('raw capture size policy', () => {
  it('measures the exact entries the upload writer builds', () => {
    const entries = captureArchiveEntries(bundle(), [['comments.txt', new Blob(['notes'])]]);
    expect(entries.map((entry) => entry.path)).toEqual([
      'manifest.json',
      'summary.md',
      'web/interactions.json',
      'web/targets.json',
      'web/annotations.json',
      'video.webm',
      'comments.txt',
    ]);
  });

  it('classifies ordinary, approaching, and provably oversized archives', () => {
    const ordinary = estimateRawCaptureSize(bundle(1_024));
    expect(ordinary.phase).toBe('ok');
    expect(ordinary.remainingBytes).toBeGreaterThan(0);

    const near = estimateRawCaptureEntries([
      {
        path: 'video.webm',
        data: new Blob([new Uint8Array(RAW_CAPTURE_UPLOAD_WARNING_BYTES)]),
      },
    ]);
    expect(near.payloadBytes).toBe(RAW_CAPTURE_UPLOAD_WARNING_BYTES);
    expect(near.phase).toBe('near_limit');
    expect(near.lowerBoundBytes).toBeGreaterThan(RAW_CAPTURE_UPLOAD_WARNING_BYTES);

    const over = estimateRawCaptureSize(bundle(RAW_CAPTURE_UPLOAD_MAX_BYTES));
    expect(over.payloadBytes).toBeGreaterThanOrEqual(RAW_CAPTURE_UPLOAD_MAX_BYTES);
    expect(over.phase).toBe('over_limit');
    expect(over.remainingBytes).toBeLessThan(0);
  });

  it('counts ZIP container overhead in the lower bound, never above the real archive', () => {
    const entries = captureArchiveEntries(bundle(64));
    const estimate = estimateRawCaptureEntries(entries);
    const payload = entries.reduce((total, entry) => {
      return (
        total +
        (typeof entry.data === 'string'
          ? new TextEncoder().encode(entry.data).byteLength
          : entry.data.size)
      );
    }, 0);
    expect(estimate.payloadBytes).toBe(payload);
    expect(estimate.lowerBoundBytes).toBeGreaterThan(payload);
  });
});

describe('continuous video budget', () => {
  it('exposes the shared byte and time caps', () => {
    const status = videoCaptureStatus(1_500, 42_000);
    expect(status).toEqual({
      maxBytes: VIDEO_CAPTURE_MAX_BYTES,
      maxDurationMs: VIDEO_CAPTURE_MAX_DURATION_MS,
      bytes: 1_500,
      elapsedMs: 42_000,
      nearLimit: false,
      truncation: null,
    });
    expect(videoCaptureStatus(VIDEO_CAPTURE_MAX_BYTES - 1, 1_000).nearLimit).toBe(true);
    expect(videoCaptureStatus(1_500, VIDEO_CAPTURE_MAX_DURATION_MS - 1).nearLimit).toBe(true);
  });

  it('reports a stable message for byte and time truncation', () => {
    expect(videoCaptureLimitMessage('bytes')).toContain('8 MiB');
    expect(videoCaptureLimitMessage('duration')).toContain('2 minute');
    expect(videoCaptureLimitMessage('bytes')).toContain('truncated');
    expect(videoCaptureLimitMessage('duration')).toContain('truncated');
  });
});
