import { describe, expect, it } from 'vitest';

import {
  filterSessionList,
  isFrameNumber,
  parseFrameNumber,
  parseSessionDetail,
  parseSessionId,
  parseSessionList,
  parseSessionRow,
  sessionBundleUrl,
  sessionDetailUrl,
  sessionFrameUrl,
  sessionListUrl,
  SESSIONS_MAX_FRAME_NARRATION_LENGTH,
  SESSIONS_MAX_LIST_ROWS,
  SESSIONS_MAX_PAGE_TITLE_LENGTH,
  SESSIONS_MAX_SUMMARY_LENGTH,
} from './session-contract';

const ROW = {
  sessionId: 'reviewed-abc_1.z',
  receivedAtMs: 1_700_000_000_000,
  durationMs: 12_000,
  bytes: 2_048,
  pageTitle: 'Checkout review',
  pageUrl: 'https://shop.example.com/cart?token=secret#step',
  summary: 'Reviewed the cart.',
  frameCount: 3,
};

describe('session id and frame rules', () => {
  it.each(['a', 'reviewed-abc_1.z', 'A1._-', 'a'.repeat(128)])('accepts relay-safe id %s', (id) => {
    expect(parseSessionId(id)).toBe(id);
  });

  it.each([
    '',
    '.hidden',
    '-leading',
    '_leading',
    'two..dots',
    'slash/inside',
    'back\\slash',
    'space inside',
    'a'.repeat(129),
    'unicodé',
  ])('rejects non-relay id %s', (id) => {
    expect(parseSessionId(id)).toBeNull();
  });

  it.each(['1', '2', '24'])('accepts frame %s', (frame) => {
    expect(parseFrameNumber(frame)).toBe(Number(frame));
  });

  it.each(['', '0', '01', '25', '1.5', '-1', 'abc', '999'])('rejects frame %s', (frame) => {
    expect(parseFrameNumber(frame)).toBeNull();
  });

  it('exposes the numeric frame guard used by URL helpers', () => {
    expect(isFrameNumber(1)).toBe(true);
    expect(isFrameNumber(24)).toBe(true);
    expect(isFrameNumber(0)).toBe(false);
    expect(isFrameNumber(25)).toBe(false);
    expect(isFrameNumber(1.5)).toBe(false);
  });
});

describe('parseSessionRow', () => {
  it('returns exactly the shared DTO fields', () => {
    const row = parseSessionRow({
      ...ROW,
      source: 'browser-reviewed',
      status: 'ready',
      statusUrl: '/v2/sessions/x',
      bundleUrl: '/v2/sessions/x/bundle.zip',
      frameNarration: [{ frame: 1, said: 'detail only' }],
      secret: 'never-forwarded',
    });

    expect(row).toEqual({
      sessionId: ROW.sessionId,
      receivedAtMs: ROW.receivedAtMs,
      bytes: ROW.bytes,
      frameCount: ROW.frameCount,
      durationMs: ROW.durationMs,
      pageTitle: ROW.pageTitle,
      pageUrl: 'https://shop.example.com/cart',
      summary: ROW.summary,
    });
    expect(Object.keys(row!).sort()).toEqual([
      'bytes',
      'durationMs',
      'frameCount',
      'pageTitle',
      'pageUrl',
      'receivedAtMs',
      'sessionId',
      'summary',
    ]);
  });

  it('drops empty and unsafe optional fields without dropping the row', () => {
    const row = parseSessionRow({
      ...ROW,
      pageTitle: '   ',
      pageUrl: 'https://user:pass@shop.example.com/private?q=1',
      summary: '',
    });

    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty('pageTitle');
    expect(row).not.toHaveProperty('pageUrl');
    expect(row).not.toHaveProperty('summary');
  });

  it('normalizes title whitespace and strips summary controls', () => {
    const row = parseSessionRow({
      ...ROW,
      pageTitle: '  Checkout\n\t review  ',
      summary: 'Line one\r\nLine two\u0000\u0007',
    });

    expect(row?.pageTitle).toBe('Checkout review');
    expect(row?.summary).toBe('Line one\nLine two');
  });

  it('bounds optional text to the shared limits', () => {
    const row = parseSessionRow({
      ...ROW,
      pageTitle: 't'.repeat(5_000),
      summary: 's'.repeat(40_000),
    });

    expect(row?.pageTitle).toHaveLength(1_000);
    expect(row?.summary).toHaveLength(32_768);
  });

  it('bounds optional text by Unicode code points without splitting astral characters', () => {
    const row = parseSessionRow({
      ...ROW,
      pageTitle: '😀'.repeat(SESSIONS_MAX_PAGE_TITLE_LENGTH + 100),
      summary: '😀'.repeat(SESSIONS_MAX_SUMMARY_LENGTH + 100),
    });

    for (const [value, limit] of [
      [row?.pageTitle, SESSIONS_MAX_PAGE_TITLE_LENGTH],
      [row?.summary, SESSIONS_MAX_SUMMARY_LENGTH],
    ] as const) {
      expect(Array.from(value ?? '')).toHaveLength(limit);
      expect(value?.endsWith('😀')).toBe(true);
      expect(value).not.toContain('\uFFFD');
    }
  });

  it.each([
    [{ ...ROW, sessionId: 'bad..id' }],
    [{ ...ROW, receivedAtMs: -1 }],
    [{ ...ROW, receivedAtMs: 1.5 }],
    [{ ...ROW, bytes: '2048' }],
    [{ ...ROW, durationMs: -5 }],
    [{ ...ROW, frameCount: 25 }],
    [{ ...ROW, pageTitle: 7 }],
    [{ ...ROW, summary: {} }],
    [{ ...ROW, source: 'relay-compiled' }],
    [{ ...ROW, status: 'failed' }],
  ])('rejects a row with an invalid exact type or range', (value) => {
    expect(parseSessionRow(value)).toBeNull();
  });
});

describe('list parsing', () => {
  const rows = [
    { ...ROW, sessionId: 'older', receivedAtMs: 1 },
    { ...ROW, sessionId: 'newer', receivedAtMs: 3 },
    { ...ROW, sessionId: 'middle', receivedAtMs: 2 },
  ];

  it('filters malformed rows and orders newest first', () => {
    const result = filterSessionList({
      sessions: [...rows, { sessionId: 'bad/id' }, null],
      source: 'ignored',
    });

    expect(result?.sessions.map((row) => row.sessionId)).toEqual(['newer', 'middle', 'older']);
    expect(result?.truncated).toBe(false);
  });

  it('caps rows and flags truncation', () => {
    const many = Array.from({ length: SESSIONS_MAX_LIST_ROWS + 1 }, (_, index) => ({
      ...ROW,
      sessionId: `s${index}`,
      receivedAtMs: index,
    }));

    const result = filterSessionList({ sessions: many });
    expect(result?.sessions).toHaveLength(SESSIONS_MAX_LIST_ROWS);
    expect(result?.sessions[0]?.sessionId).toBe(`s${SESSIONS_MAX_LIST_ROWS}`);
    expect(result?.truncated).toBe(true);
  });

  it('rejects a payload without a sessions array', () => {
    expect(filterSessionList({})).toBeNull();
    expect(filterSessionList(null)).toBeNull();
    expect(filterSessionList({ sessions: 'nope' })).toBeNull();
  });

  it('strict parsing rejects any malformed row', () => {
    expect(parseSessionList({ sessions: rows })?.truncated).toBe(false);
    expect(parseSessionList({ sessions: [...rows, { sessionId: 'bad/id' }] })).toBeNull();
    expect(parseSessionList({ sessions: rows, truncated: 'yes' })).toBeNull();
  });
});

describe('detail parsing', () => {
  it('preserves plain-text comments exactly', () => {
    const detail = parseSessionDetail({ ...ROW, comments: '  Keep this line.\nAnd this.  ' });
    expect(detail?.comments).toBe('  Keep this line.\nAnd this.  ');
  });

  it('omits whitespace-only comments', () => {
    const detail = parseSessionDetail({ ...ROW, comments: ' \n\t ' });
    expect(detail).not.toBeNull();
    expect(detail).not.toHaveProperty('comments');
  });

  it.each([
    [{ ...ROW, comments: 7 }],
    [{ ...ROW, comments: 'c'.repeat(8_193) }],
    // 2,049 four-byte code points exceed the relay's 8 KiB byte bound even
    // though the string is shorter than 8,192 UTF-16 code units.
    [{ ...ROW, comments: '😀'.repeat(2_049) }],
  ])('rejects an invalid comments field', (value) => {
    expect(parseSessionDetail(value)).toBeNull();
  });

  it('maps compiler narration to its matching frames as escaped plain text', () => {
    const detail = parseSessionDetail({
      ...ROW,
      frameNarration: [
        { frame: 1, said: '  <b>First</b>\u0000 line  ' },
        { frame: 3, said: 'Last line.' },
      ],
    });

    expect(detail?.frameNarration).toEqual([
      { frame: 1, said: '<b>First</b> line' },
      { frame: 3, said: 'Last line.' },
    ]);
  });

  it('omits narration when no frame has an excerpt', () => {
    for (const frameNarration of [undefined, [], [{ frame: 1, said: ' \n\t ' }]]) {
      const detail = parseSessionDetail({ ...ROW, frameNarration });
      expect(detail).not.toBeNull();
      expect(detail).not.toHaveProperty('frameNarration');
    }
  });

  it('bounds one frame excerpt and rejects invalid frame mapping', () => {
    const bounded = parseSessionDetail({
      ...ROW,
      frameNarration: [{ frame: 1, said: 's'.repeat(SESSIONS_MAX_FRAME_NARRATION_LENGTH + 100) }],
    });
    expect(bounded?.frameNarration?.[0]?.said).toHaveLength(SESSIONS_MAX_FRAME_NARRATION_LENGTH);

    // One astral character is two UTF-16 code units. The bound counts code
    // points, so the full excerpt is preserved and no surrogate is split.
    const astral = parseSessionDetail({
      ...ROW,
      frameNarration: [
        {
          frame: 1,
          said: `  ${'😀'.repeat(SESSIONS_MAX_FRAME_NARRATION_LENGTH + 100)}  `,
        },
      ],
    });
    const said = astral?.frameNarration?.[0]?.said;
    expect(Array.from(said ?? '')).toHaveLength(SESSIONS_MAX_FRAME_NARRATION_LENGTH);
    expect(said?.endsWith('😀')).toBe(true);
    expect(said).not.toContain('\uFFFD');
    expect(said?.length).toBe(SESSIONS_MAX_FRAME_NARRATION_LENGTH * 2);

    for (const frameNarration of [
      'not a list',
      [{ frame: 0, said: 'zero' }],
      [{ frame: 4, said: 'past the frame count' }],
      [
        { frame: 2, said: 'second' },
        { frame: 1, said: 'first' },
      ],
      [
        { frame: 1, said: 'first' },
        { frame: 1, said: 'duplicate' },
      ],
      [{ frame: 1, said: 7 }],
    ]) {
      expect(parseSessionDetail({ ...ROW, frameNarration })).toBeNull();
    }
  });
});

describe('same-origin URL helpers', () => {
  it('uses one workspace assertion and encodes the session id', () => {
    expect(sessionListUrl('org_alpha')).toBe('/api/sessions?workspace=org_alpha');
    expect(sessionDetailUrl('org_alpha', 'a.b')).toBe('/api/sessions/a.b?workspace=org_alpha');
    expect(sessionBundleUrl('org_alpha', 'a.b')).toBe(
      '/api/sessions/a.b/bundle.zip?workspace=org_alpha',
    );
    expect(sessionFrameUrl('org_alpha', 'a.b', 2)).toBe(
      '/api/sessions/a.b/frames/2?workspace=org_alpha',
    );
  });

  it('rejects out-of-range frame numbers before building a URL', () => {
    expect(() => sessionFrameUrl('org_alpha', 'session', 0)).toThrow(RangeError);
    expect(() => sessionFrameUrl('org_alpha', 'session', 25)).toThrow(RangeError);
  });
});
