/**
 * Shared capture-budget policy for the SDK and the portal upload flow.
 *
 * The browser selects continuous source video and builds a store-only ZIP for
 * the raw upload. This module owns the one set of byte/time caps and the
 * provable STORE-size estimator so the recorder, the upload preflight, and the
 * portal's visible feedback cannot drift apart.
 *
 * Sizes are bytes. The estimator deliberately returns a lower bound: it may
 * under-promise but never claims an archive is larger than it really is. The
 * upload path still checks the exact generated Blob afterwards.
 */

import type { HighliteBundle } from '@highlite/core';

/** Hard ceiling for one raw source ZIP, shared with the Convex intake. */
export const RAW_CAPTURE_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

/** Show approaching-limit feedback at 90% of the hard raw-upload ceiling. */
export const RAW_CAPTURE_UPLOAD_WARNING_BYTES = Math.floor(RAW_CAPTURE_UPLOAD_MAX_BYTES * 0.9);

/** The display recorder stops before the upload archive needs to be abandoned. */
export const VIDEO_CAPTURE_MAX_BYTES = 8 * 1024 * 1024;
export const VIDEO_CAPTURE_MAX_DURATION_MS = 120_000;

/** Approaching-limit thresholds for recorder feedback and diagnostics. */
export const VIDEO_CAPTURE_WARNING_BYTES = Math.floor(VIDEO_CAPTURE_MAX_BYTES * 0.9);
export const VIDEO_CAPTURE_WARNING_DURATION_MS = Math.floor(VIDEO_CAPTURE_MAX_DURATION_MS * 0.9);

export type CaptureSizePhase = 'ok' | 'near_limit' | 'over_limit';

export interface CaptureArchiveEntry {
  path: string;
  /** Generated JSON/Markdown or a captured Blob; both are stored verbatim. */
  data: string | Blob;
}

export interface RawCaptureSizeEstimate {
  /** Sum of entry payload bytes, before ZIP container overhead. */
  payloadBytes: number;
  /** A provable lower bound on the final STORE archive size. */
  lowerBoundBytes: number;
  limitBytes: number;
  /** Bytes left before the hard ceiling; negative once over it. */
  remainingBytes: number;
  phase: CaptureSizePhase;
}

export type VideoCaptureTruncation = 'bytes' | 'duration' | null;

export interface VideoCaptureStatus {
  maxBytes: number;
  maxDurationMs: number;
  bytes: number;
  elapsedMs: number;
  /** True once the recording has crossed the early-warning threshold. */
  nearLimit: boolean;
  truncation: VideoCaptureTruncation;
}

/** Minimum ZIP end-of-central-directory record. */
const ZIP_MIN_END_BYTES = 22;
/** Local file header (30) plus central directory header (46), excluding names. */
const ZIP_MIN_ENTRY_OVERHEAD_BYTES = 30 + 46;

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function entryPayloadBytes(entry: CaptureArchiveEntry): number {
  return typeof entry.data === 'string' ? utf8ByteLength(entry.data) : entry.data.size;
}

/**
 * The exact generated entries, in archive order. The SDK upload/export writer
 * and the size estimator both use this list so a preflight cannot measure a
 * different archive from the one that is eventually built.
 */
export function captureArchiveEntries(
  bundle: HighliteBundle,
  extraFiles: ReadonlyArray<readonly [string, Blob]> = [],
): CaptureArchiveEntry[] {
  const entries: CaptureArchiveEntry[] = [
    { path: 'manifest.json', data: JSON.stringify(bundle.manifest, null, 2) },
    { path: 'summary.md', data: bundle.summary },
    { path: 'web/interactions.json', data: JSON.stringify(bundle.manifest.timeline, null, 2) },
    { path: 'web/targets.json', data: JSON.stringify(bundle.manifest.targets, null, 2) },
    { path: 'web/annotations.json', data: JSON.stringify(bundle.manifest.annotations, null, 2) },
  ];
  for (const [path, blob] of Object.entries(bundle.files)) entries.push({ path, data: blob });
  for (const [name, blob] of extraFiles) entries.push({ path: name, data: blob });
  return entries;
}

/**
 * Measure the archive that would be produced from these entries. Payload sizes
 * are exact; ZIP overhead is counted conservatively, so `over_limit` is a
 * provable verdict and `near_limit` can only arrive early, never late.
 */
export function estimateRawCaptureEntries(
  entries: ReadonlyArray<CaptureArchiveEntry>,
): RawCaptureSizeEstimate {
  let payloadBytes = 0;
  let lowerBoundBytes = ZIP_MIN_END_BYTES;

  for (const entry of entries) {
    const payload = entryPayloadBytes(entry);
    payloadBytes += payload;
    lowerBoundBytes += payload + ZIP_MIN_ENTRY_OVERHEAD_BYTES + utf8ByteLength(entry.path) * 2;
  }

  const phase: CaptureSizePhase =
    payloadBytes >= RAW_CAPTURE_UPLOAD_MAX_BYTES || lowerBoundBytes > RAW_CAPTURE_UPLOAD_MAX_BYTES
      ? 'over_limit'
      : lowerBoundBytes >= RAW_CAPTURE_UPLOAD_WARNING_BYTES
        ? 'near_limit'
        : 'ok';

  return {
    payloadBytes,
    lowerBoundBytes,
    limitBytes: RAW_CAPTURE_UPLOAD_MAX_BYTES,
    remainingBytes: RAW_CAPTURE_UPLOAD_MAX_BYTES - lowerBoundBytes,
    phase,
  };
}

/** Estimate the portal's raw upload from a completed bundle. */
export function estimateRawCaptureSize(
  bundle: HighliteBundle,
  extraFiles?: Readonly<Record<string, Blob>>,
): RawCaptureSizeEstimate {
  const extras = extraFiles
    ? Object.entries(extraFiles).map(([name, blob]) => [name, blob] as const)
    : [];
  return estimateRawCaptureEntries(captureArchiveEntries(bundle, extras));
}

/** Snapshot one continuous-video recording for truncation feedback. */
export function videoCaptureStatus(
  bytes: number,
  elapsedMs: number,
  truncation: VideoCaptureTruncation = null,
): VideoCaptureStatus {
  const boundedBytes = Math.max(0, Math.trunc(bytes));
  const boundedElapsed = Math.max(0, Math.trunc(elapsedMs));
  return {
    maxBytes: VIDEO_CAPTURE_MAX_BYTES,
    maxDurationMs: VIDEO_CAPTURE_MAX_DURATION_MS,
    bytes: boundedBytes,
    elapsedMs: boundedElapsed,
    nearLimit:
      truncation === null &&
      (boundedBytes >= VIDEO_CAPTURE_WARNING_BYTES ||
        boundedElapsed >= VIDEO_CAPTURE_WARNING_DURATION_MS),
    truncation,
  };
}

/** Stable copy used by the SDK warning and the portal's upload panel. */
export function videoCaptureLimitMessage(
  truncation: Exclude<VideoCaptureTruncation, null>,
): string {
  return truncation === 'bytes'
    ? 'Source video reached the 8 MiB recording cap and was truncated. The captured portion is kept.'
    : 'Source video reached the 2 minute recording cap and was truncated. The captured portion is kept.';
}
