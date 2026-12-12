import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { HighliteBundle } from '@highlite/core';
import { archiveEntries, buildArchive, createBundleArchive } from '../src/capture-archive';

function bundle(): HighliteBundle {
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
      artifacts: {},
      captureWarnings: [],
    },
    summary: '# Capture',
    files: {
      'frames/0001.png': new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    },
    processing: { kind: 'raw' },
  };
}

async function read(blob: Blob): Promise<Map<string, Uint8Array>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const entries = new Map<string, Uint8Array>();
  for (const [path, file] of Object.entries(zip.files)) {
    if (!file.dir) entries.set(path, await file.async('uint8array'));
  }
  return entries;
}

describe('SDK capture archive', () => {
  it('orders generated entries, bundle files, then validated extras', () => {
    const entries = archiveEntries(bundle(), {
      'comments.txt': new Blob(['notes']),
    });

    expect(entries.map((entry) => entry.path)).toEqual([
      'manifest.json',
      'summary.md',
      'web/interactions.json',
      'web/targets.json',
      'web/annotations.json',
      'frames/0001.png',
      'comments.txt',
    ]);
  });

  it('preserves bytes in STORE archives and reads back DEFLATE archives', async () => {
    const entries = archiveEntries(bundle(), { 'comments.txt': new Blob(['notes']) });
    const stored = await read(await buildArchive(entries, 'STORE'));
    const deflated = await read(await buildArchive(entries, 'DEFLATE'));

    expect([...stored.get('frames/0001.png')!]).toEqual([1, 2, 3]);
    expect([...deflated.get('frames/0001.png')!]).toEqual([1, 2, 3]);
    expect(new TextDecoder().decode(stored.get('comments.txt'))).toBe('notes');
    expect(new TextDecoder().decode(stored.get('summary.md'))).toBe('# Capture');
  });

  it('validates names and collisions before creating an archive', async () => {
    await expect(
      createBundleArchive(bundle(), { 'manifest.json': new Blob(['x']) }),
    ).rejects.toThrow(/conflicts with an existing archive entry/);
    await expect(
      createBundleArchive(bundle(), { 'nested/notes.txt': new Blob(['x']) }),
    ).rejects.toThrow(/plain file name/);
    await expect(
      createBundleArchive(bundle(), {
        'notes.txt': new Blob(['first']),
        'Notes.txt': new Blob(['second']),
      }),
    ).rejects.toThrow(/duplicated/);
  });
});
