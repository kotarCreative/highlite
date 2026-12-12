import JSZip from 'jszip';
import type { HighliteBundle } from '@highlite/core';
import { captureArchiveEntries, type CaptureArchiveEntry } from './capture-budget';
import { isRecord } from './guards';

export type ArchiveCompression = 'DEFLATE' | 'STORE';

const SDK_ARCHIVE_PATHS = [
  'manifest.json',
  'summary.md',
  'web/interactions.json',
  'web/targets.json',
  'web/annotations.json',
] as const;

function validateExtraFileName(name: string): void {
  if (name.length === 0) {
    throw new TypeError('Extra file names must not be empty.');
  }
  if (name === '.' || name === '..') {
    throw new TypeError(`Extra file name "${name}" is not a file name.`);
  }
  if (name.trim() !== name) {
    throw new TypeError('Extra file names must not start or end with whitespace.');
  }
  if (name.includes('/') || name.includes('\\')) {
    throw new TypeError(`Extra file name "${name}" must be a plain file name at the archive root.`);
  }
  for (const character of name) {
    const code = character.codePointAt(0)!;
    if (code <= 0x1f || code === 0x7f) {
      throw new TypeError('Extra file names must not contain control characters.');
    }
  }
}

/**
 * Every generated entry, bundle file, and bundle directory that an extra root-level
 * file could overwrite. Paths are compared case-insensitively to match common ZIP
 * readers and to prevent names from differing only by case.
 */
function archiveEntryConflicts(bundle: HighliteBundle): Set<string> {
  const conflicts = new Set<string>();
  for (const path of [...SDK_ARCHIVE_PATHS, ...Object.keys(bundle.files)]) {
    const segments = path.split(/[\\/]+/).filter(Boolean);
    for (let index = 1; index <= segments.length; index += 1) {
      conflicts.add(segments.slice(0, index).join('/').toLowerCase());
    }
  }
  return conflicts;
}

function collectExtraFiles(
  bundle: HighliteBundle,
  extraFiles: Readonly<Record<string, Blob>> | undefined,
): Array<readonly [string, Blob]> {
  if (extraFiles === undefined) return [];
  if (!isRecord(extraFiles) || Array.isArray(extraFiles)) {
    throw new TypeError('extraFiles must be a record of file names to Blobs.');
  }

  const conflicts = archiveEntryConflicts(bundle);
  const names = new Set<string>();
  const entries: Array<readonly [string, Blob]> = [];
  for (const [name, blob] of Object.entries(extraFiles)) {
    validateExtraFileName(name);
    const key = name.toLowerCase();
    if (names.has(key)) {
      throw new Error(`Extra file name "${name}" is duplicated.`);
    }
    if (conflicts.has(key)) {
      throw new Error(`Extra file name "${name}" conflicts with an existing archive entry.`);
    }
    if (typeof Blob === 'undefined' || !(blob instanceof Blob)) {
      throw new TypeError(`Extra file "${name}" must be a Blob.`);
    }
    names.add(key);
    entries.push([name, blob]);
  }
  return entries;
}

/**
 * Validate optional root-level attachments and produce the exact archive entry
 * list, in order. Validation happens before any ZIP work or file access.
 */
export function archiveEntries(
  bundle: HighliteBundle,
  extraFiles?: Readonly<Record<string, Blob>>,
): CaptureArchiveEntry[] {
  return captureArchiveEntries(bundle, collectExtraFiles(bundle, extraFiles));
}

/**
 * Build one ZIP from already-validated entries. Relay uploads use DEFLATE;
 * the raw source upload uses STORE because video is already compressed and the
 * backend needs unchanged bytes.
 */
export async function buildArchive(
  entries: ReadonlyArray<CaptureArchiveEntry>,
  compression: ArchiveCompression,
): Promise<Blob> {
  const zip = new JSZip();
  for (const entry of entries) zip.file(entry.path, entry.data);
  return zip.generateAsync({ type: 'blob', compression });
}

/** Validate attachments and build a complete bundle archive in one step. */
export async function createBundleArchive(
  bundle: HighliteBundle,
  extraFiles?: Readonly<Record<string, Blob>>,
  compression: ArchiveCompression = 'DEFLATE',
): Promise<Blob> {
  return buildArchive(archiveEntries(bundle, extraFiles), compression);
}
