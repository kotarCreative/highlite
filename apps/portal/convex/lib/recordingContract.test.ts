import { describe, expect, it } from 'vitest';

import sharedArtifactJson from '../../tests/fixtures/recording-artifact.json?raw';
import {
  isRecordingFrameIndex,
  parseRecordingArtifact,
  parseRecordingFrameIndex,
  parseRecordingId,
  recordingDetailUrl,
  recordingFrameUrl,
  RECORDINGS_MAX_FRAMES,
} from './recordingContract';

const CAP_ID = `cap_${'a'.repeat(24)}`;

interface SharedArtifactFrame {
  index: number;
  timestampMs: number;
  caption: string;
  transcript: string;
  path: string;
}

const SHARED_ARTIFACT = JSON.parse(sharedArtifactJson) as {
  sessionId: string;
  expiresAt: number;
  transcriptAvailable: boolean;
  frames: SharedArtifactFrame[];
};

const ARTIFACT = {
  frames: [
    { index: 1, timestampMs: 0, caption: '  Checkout  ', transcript: 'Click the cart.' },
    { index: 2, timestampMs: 4_200, caption: '', transcript: '' },
  ],
  transcriptAvailable: true,
};

describe('recording id and frame rules', () => {
  it.each([CAP_ID, `cap_${'A1_-'.repeat(5)}`, `cap_${'z'.repeat(64)}`])(
    'accepts the exact capture id %s',
    (id) => {
      expect(parseRecordingId(id)).toBe(id);
    },
  );

  it.each([
    '',
    'cap_short',
    `cap_${'a'.repeat(65)}`,
    `CAP_${'a'.repeat(24)}`,
    `cap_${'a'.repeat(23)}/`,
    `cap_${'a'.repeat(23)}..`,
    'reviewed-abc',
    'cap_abc def',
  ])('rejects non-capture id %s', (id) => {
    expect(parseRecordingId(id)).toBeNull();
  });

  it.each(['1', '12', String(RECORDINGS_MAX_FRAMES)])('accepts frame index %s', (index) => {
    expect(parseRecordingFrameIndex(index)).toBe(Number(index));
  });

  it.each(['', '0', '00', '01', '-1', '+1', '1.0', '1e1', '25', '999', 'abc'])(
    'rejects frame index %s',
    (index) => {
      expect(parseRecordingFrameIndex(index)).toBeNull();
    },
  );

  it('exposes the numeric frame guard used by URL helpers', () => {
    expect(isRecordingFrameIndex(1)).toBe(true);
    expect(isRecordingFrameIndex(RECORDINGS_MAX_FRAMES)).toBe(true);
    expect(isRecordingFrameIndex(0)).toBe(false);
    expect(isRecordingFrameIndex(-1)).toBe(false);
    expect(isRecordingFrameIndex(1.5)).toBe(false);
    expect(isRecordingFrameIndex(RECORDINGS_MAX_FRAMES + 1)).toBe(false);
  });
});

describe('artifact payload parsing', () => {
  it('keeps only the fixed DTO and normalizes display text', () => {
    const parsed = parseRecordingArtifact({
      ...ARTIFACT,
      status: 'processed',
      storageUrl: 'https://processor.example.com/secret',
      frames: [
        {
          ...ARTIFACT.frames[0],
          storageId: 'private',
          transcript: '  Click\n\t the   cart.  ',
        },
        { ...ARTIFACT.frames[1], caption: ' \u0000 ', transcript: ' \n ' },
      ],
    });

    expect(parsed).toEqual({
      frames: [
        { index: 1, timestampMs: 0, caption: 'Checkout', transcript: 'Click the cart.' },
        { index: 2, timestampMs: 4_200, caption: '', transcript: '' },
      ],
      transcriptAvailable: true,
    });
    expect(JSON.stringify(parsed)).not.toContain('storage');
  });

  it('preserves a recording-level no-transcript result', () => {
    expect(parseRecordingArtifact({ frames: [], transcriptAvailable: false })).toEqual({
      frames: [],
      transcriptAvailable: false,
    });
  });

  it.each([
    ['missing transcript flag', { frames: [] }],
    ['non-boolean transcript flag', { frames: [], transcriptAvailable: 'yes' }],
    ['missing frames', { transcriptAvailable: true }],
    [
      'too many frames',
      {
        frames: Array.from({ length: RECORDINGS_MAX_FRAMES + 1 }, (_, index) => ({
          ...ARTIFACT.frames[0],
          index,
        })),
        transcriptAvailable: true,
      },
    ],
    ['bad index', { frames: [{ ...ARTIFACT.frames[0], index: -1 }], transcriptAvailable: true }],
    [
      'out-of-range index',
      { frames: [{ ...ARTIFACT.frames[0], index: 25 }], transcriptAvailable: true },
    ],
    [
      'bad timestamp',
      { frames: [{ ...ARTIFACT.frames[0], timestampMs: -1 }], transcriptAvailable: true },
    ],
    [
      'non-string caption',
      { frames: [{ ...ARTIFACT.frames[0], caption: 1 }], transcriptAvailable: true },
    ],
    [
      'non-string transcript',
      { frames: [{ ...ARTIFACT.frames[0], transcript: null }], transcriptAvailable: true },
    ],
    [
      'duplicate index',
      {
        frames: [ARTIFACT.frames[0], { ...ARTIFACT.frames[1], index: 1 }],
        transcriptAvailable: true,
      },
    ],
    ['array root', []],
    ['null root', null],
  ])('rejects %s', (_label, value) => {
    expect(parseRecordingArtifact(value)).toBeNull();
  });
});

describe('shared processor artifact fixture', () => {
  it('accepts the 24-frame producer boundary and drops internal fields', () => {
    const parsed = parseRecordingArtifact(SHARED_ARTIFACT);

    expect(parsed).not.toBeNull();
    expect(parsed?.frames).toHaveLength(RECORDINGS_MAX_FRAMES);
    expect(parsed?.frames[RECORDINGS_MAX_FRAMES - 1]).toEqual({
      index: RECORDINGS_MAX_FRAMES,
      timestampMs: 36_000,
      caption: 'Done',
      transcript: '',
    });
    expect(JSON.stringify(parsed)).not.toContain('frames/frame-');
  });

  it('rejects a 25th frame before rendering any of the artifact', () => {
    const extra: SharedArtifactFrame = {
      index: RECORDINGS_MAX_FRAMES + 1,
      timestampMs: 37_500,
      caption: 'Overflow',
      transcript: '',
      path: 'frames/frame-25.png',
    };

    expect(
      parseRecordingArtifact({
        ...SHARED_ARTIFACT,
        frames: [...SHARED_ARTIFACT.frames, extra],
      }),
    ).toBeNull();
  });

  it('rejects an out-of-range 25th index even with 24 frames', () => {
    const frames = SHARED_ARTIFACT.frames.slice(0, RECORDINGS_MAX_FRAMES - 1);
    expect(
      parseRecordingArtifact({
        ...SHARED_ARTIFACT,
        frames: [...frames, { ...SHARED_ARTIFACT.frames[RECORDINGS_MAX_FRAMES - 1], index: 25 }],
      }),
    ).toBeNull();
  });
});

describe('same-origin read URLs', () => {
  it('builds exact detail and frame paths with the workspace assertion', () => {
    expect(recordingDetailUrl('org_1', CAP_ID)).toBe(`/api/recordings/${CAP_ID}?workspace=org_1`);
    expect(recordingFrameUrl('org_1', CAP_ID, 1)).toBe(
      `/api/recordings/${CAP_ID}/frames/1?workspace=org_1`,
    );
  });

  it('encodes workspace values and rejects an invalid frame index', () => {
    expect(recordingDetailUrl('org&1', CAP_ID)).toBe(`/api/recordings/${CAP_ID}?workspace=org%261`);
    expect(() => recordingFrameUrl('org_1', CAP_ID, 0)).toThrow(RangeError);
    expect(() => recordingFrameUrl('org_1', CAP_ID, 25)).toThrow(RangeError);
  });
});
