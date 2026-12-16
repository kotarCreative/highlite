import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RecordingFetch } from '../captures/recordingArtifacts';
import {
  readWorkflowRecording,
  readWorkflowSessionContext,
  readWorkflowSessionFrame,
  WORKFLOW_FRAME_MAX_BYTES,
  WORKFLOW_RECORDING_MAX_BYTES,
  WORKFLOW_RECORDING_MAX_CHARACTERS,
  workflowRecordingConfig,
} from './workflowRecording';

const ORG = 'org_workflow';
const OTHER_ORG = 'org_other';
const ORIGIN = 'https://processor.example.test';
const READ_TOKEN = 'processor-read-token-0123456789';
const WORK_TOKEN = 'processor_work_token_0123456789abcdefghijklmn';
const SIGNING_SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyz';
const SESSION = `cap_${'a'.repeat(24)}`;

function stubEnv(overrides: Record<string, string | undefined> = {}): void {
  vi.stubEnv('HIGHLITE_CAPTURE_ORG_ID', ORG);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORG_ID', ORG);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORIGIN', ORIGIN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_TOKEN', READ_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', WORK_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', SIGNING_SECRET);
  for (const [name, value] of Object.entries(overrides)) {
    vi.stubEnv(name, value);
  }
}

function artifactResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function artifact(
  frames: Array<{ index: number; timestampMs: number; caption: string; transcript: string }>,
) {
  return {
    frames,
    transcriptAvailable: frames.some((frame) => frame.transcript.length > 0),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('workflowRecordingConfig', () => {
  it('requires both organization pins and independent work/read credentials', () => {
    stubEnv();
    expect(workflowRecordingConfig(ORG)).toEqual({
      origin: new URL(ORIGIN),
      readToken: READ_TOKEN,
      orgId: ORG,
    });

    expect(workflowRecordingConfig(OTHER_ORG)).toBeNull();
  });

  it('fails closed for missing, mismatched, or reused configuration', () => {
    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: undefined });
    expect(workflowRecordingConfig(ORG)).toBeNull();

    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: OTHER_ORG });
    expect(workflowRecordingConfig(ORG)).toBeNull();

    stubEnv({ HIGHLITE_CAPTURE_ORG_ID: OTHER_ORG });
    expect(workflowRecordingConfig(ORG)).toBeNull();

    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'http://processor.example.test' });
    expect(workflowRecordingConfig(ORG)).toBeNull();

    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_TOKEN: WORK_TOKEN });
    expect(workflowRecordingConfig(ORG)).toBeNull();

    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_TOKEN: SIGNING_SECRET });
    expect(workflowRecordingConfig(ORG)).toBeNull();

    stubEnv({ HIGHLITE_CAPTURE_PROCESSOR_TOKEN: undefined });
    expect(workflowRecordingConfig(ORG)).toBeNull();
  });

  it('accepts a loopback HTTP processor for local development', () => {
    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'http://127.0.0.1:8787' });
    expect(workflowRecordingConfig(ORG)?.origin.origin).toBe('http://127.0.0.1:8787');
  });
});

describe('readWorkflowRecording', () => {
  it('reads only bounded caption and narration text', async () => {
    stubEnv();
    const fetchMock = vi.fn<RecordingFetch>(async () =>
      artifactResponse(
        artifact([
          { index: 2, timestampMs: 9_000, caption: 'Second frame', transcript: 'Then submit.' },
          { index: 1, timestampMs: 1_000, caption: 'First frame', transcript: 'First frame' },
        ]),
      ),
    );

    const text = await readWorkflowRecording(ORG, SESSION, fetchMock);

    expect(text).toBe('First frame\nSecond frame\nThen submit.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${ORIGIN}/recordings/${SESSION}`);
    expect(init?.headers).toMatchObject({
      Authorization: `Bearer ${READ_TOKEN}`,
      Accept: 'application/json',
    });
    expect(init?.credentials).toBe('omit');
    expect(init?.redirect).toBe('manual');
    expect(JSON.stringify(init?.headers)).not.toContain(WORK_TOKEN);
  });

  it('returns null for empty, invalid, unavailable, or malformed recordings', async () => {
    stubEnv();
    const empty = vi.fn<RecordingFetch>(async () => artifactResponse(artifact([])));
    expect(await readWorkflowRecording(ORG, SESSION, empty)).toBeNull();

    const missing = vi.fn<RecordingFetch>(async () => new Response(null, { status: 404 }));
    expect(await readWorkflowRecording(ORG, SESSION, missing)).toBeNull();

    const redirected = vi.fn<RecordingFetch>(
      async () => new Response(null, { status: 302, headers: { Location: ORIGIN } }),
    );
    expect(await readWorkflowRecording(ORG, SESSION, redirected)).toBeNull();

    const html = vi.fn<RecordingFetch>(
      async () =>
        new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    expect(await readWorkflowRecording(ORG, SESSION, html)).toBeNull();

    const malformed = vi.fn<RecordingFetch>(async () =>
      artifactResponse({ frames: [{ index: 0, caption: 'x' }] }),
    );
    expect(await readWorkflowRecording(ORG, SESSION, malformed)).toBeNull();

    const offline = vi.fn<RecordingFetch>(async () => {
      throw new Error('offline');
    });
    expect(await readWorkflowRecording(ORG, SESSION, offline)).toBeNull();
  });

  it('never contacts the processor without valid configuration or session shape', async () => {
    stubEnv({ HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: OTHER_ORG });
    const configured = vi.fn<RecordingFetch>(async () => artifactResponse(artifact([])));
    expect(await readWorkflowRecording(ORG, SESSION, configured)).toBeNull();
    expect(configured).not.toHaveBeenCalled();

    stubEnv();
    expect(await readWorkflowRecording(ORG, '../secret', configured)).toBeNull();
    expect(configured).not.toHaveBeenCalled();
  });

  it('reads bounded session context and one signature-checked screenshot', async () => {
    stubEnv();
    const context = {
      schemaVersion: 1,
      durationMs: 12_000,
      page: { initialUrl: 'https://app.example.test/settings', title: 'Settings' },
      environment: [],
      context: [],
      notes: [],
      limitations: [],
      actions: [
        {
          seq: 1,
          atMs: 1_500,
          kind: 'click',
          action: 'Clicked button “Save”',
          frameIndexes: [1],
        },
      ],
      narration: [],
      annotations: [],
      frames: [
        {
          index: 1,
          timestampMs: 1_500,
          caption: 'Clicked Save',
          transcript: 'The save button does nothing.',
        },
      ],
    };
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const fetchMock = vi.fn<RecordingFetch>(async (input) => {
      if (input.endsWith('/context')) return artifactResponse(context);
      if (input.endsWith('/frames/1'))
        return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
      return new Response(null, { status: 404 });
    });
    expect(await readWorkflowSessionContext(ORG, SESSION, fetchMock)).toEqual(context);
    expect(await readWorkflowSessionFrame(ORG, SESSION, 1, fetchMock)).toEqual(png);
    expect(
      fetchMock.mock.calls.map(([url]) => url).filter((url) => url.endsWith('/context')),
    ).toHaveLength(1);
    expect(await readWorkflowSessionFrame(ORG, SESSION, 2, fetchMock)).toBeNull();
  });

  it('rejects oversized or non-PNG frames without sending them to a model', async () => {
    stubEnv();
    const oversized = new Uint8Array(WORKFLOW_FRAME_MAX_BYTES + 1);
    const fetchMock = vi.fn<RecordingFetch>(
      async () =>
        new Response(oversized, { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    expect(await readWorkflowSessionFrame(ORG, SESSION, 1, fetchMock)).toBeNull();

    const notPng = vi.fn<RecordingFetch>(
      async () =>
        new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }),
    );
    expect(await readWorkflowSessionFrame(ORG, SESSION, 1, notPng)).toBeNull();
  });

  it('bounds the concatenated text by characters and bytes without splitting a character', async () => {
    stubEnv();
    const frames = Array.from({ length: 24 }, (_, index) => ({
      index: index + 1,
      timestampMs: index * 1_000,
      caption: `Frame ${index + 1} ${'😀'.repeat(900)}`,
      transcript: `Narration ${index + 1} ${'ok '.repeat(600)}`,
    }));
    const fetchMock = vi.fn<RecordingFetch>(async () => artifactResponse(artifact(frames)));

    const text = await readWorkflowRecording(ORG, SESSION, fetchMock);

    expect(text).not.toBeNull();
    expect([...text!].length).toBeLessThanOrEqual(WORKFLOW_RECORDING_MAX_CHARACTERS);
    expect(new TextEncoder().encode(text!).byteLength).toBeLessThanOrEqual(
      WORKFLOW_RECORDING_MAX_BYTES,
    );
    expect(text!.startsWith('Frame 1 😀')).toBe(true);
    expect(text).not.toMatch(/timestamp|9000/);
    // No unpaired surrogate from a byte or code-point split.
    for (const character of text!) {
      const code = character.codePointAt(0)!;
      expect(code >= 0xd800 && code <= 0xdfff).toBe(false);
    }
  });
});
