import { describe, expect, it } from 'vitest';

import {
  parseTrialResponse,
  processTrialArchive,
  readTrialEndpoint,
  TRIAL_INPUT_MAX_BYTES,
  TRIAL_MAX_CAPTION_CHARS,
  TRIAL_MAX_FRAMES,
  TRIAL_MAX_TRANSCRIPT_CHARS,
  TrialCompilerError,
} from './trial-compiler';

/** A real 1×1 PNG, used only to exercise the data-URL guard. */
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

describe('trial compiler endpoint', () => {
  it('requires an explicit URL', () => {
    expect(readTrialEndpoint(undefined)).toEqual({ kind: 'missing' });
    expect(readTrialEndpoint('   ')).toEqual({ kind: 'missing' });
  });

  it('accepts HTTPS and normalized loopback HTTP endpoints', () => {
    expect(readTrialEndpoint('https://trial.example/compile')).toEqual({
      kind: 'ok',
      endpoint: 'https://trial.example/compile',
    });
    expect(readTrialEndpoint('http://127.0.0.1:8787/compile')).toEqual({
      kind: 'ok',
      endpoint: 'http://127.0.0.1:8787/compile',
    });
    expect(readTrialEndpoint('http://localhost:8787/')).toEqual({
      kind: 'ok',
      endpoint: 'http://localhost:8787/',
    });
  });

  it('rejects non-loopback HTTP and URL decoration', () => {
    expect(readTrialEndpoint('http://trial.example/compile')).toMatchObject({ kind: 'invalid' });
    expect(readTrialEndpoint('ftp://trial.example/compile')).toMatchObject({ kind: 'invalid' });
    expect(readTrialEndpoint('https://user:secret@trial.example/compile')).toMatchObject({
      kind: 'invalid',
    });
    expect(readTrialEndpoint('https://trial.example/compile?key=1')).toMatchObject({
      kind: 'invalid',
    });
    expect(readTrialEndpoint('https://trial.example/compile#result')).toMatchObject({
      kind: 'invalid',
    });
  });
});

describe('trial compiler response', () => {
  it('returns only bounded plain frames and transcript', () => {
    const review = parseTrialResponse({
      frames: [{ image: PNG_DATA_URL, caption: '  A   useful   note  ' }],
      transcript: 'This is the narration.',
      ignored: 'not rendered',
    });

    expect(review).toEqual({
      frames: [{ image: PNG_DATA_URL, caption: 'A useful note' }],
      transcript: 'This is the narration.',
    });
  });

  it('rejects a response outside the compiler contract', () => {
    expect(() => parseTrialResponse(null)).toThrow(TrialCompilerError);
    expect(() => parseTrialResponse({ frames: [], transcript: 1 })).toThrow(TrialCompilerError);
    expect(() =>
      parseTrialResponse({
        frames: [{ image: 'data:image/svg+xml;base64,PHN2Zz4=', caption: 'x' }],
        transcript: '',
      }),
    ).toThrow(TrialCompilerError);
    expect(() =>
      parseTrialResponse({
        frames: [{ image: 'data:image/png;base64,not-base64!', caption: 'x' }],
        transcript: '',
      }),
    ).toThrow(TrialCompilerError);
    expect(() =>
      parseTrialResponse({
        frames: [{ image: 'data:image/png;base64,AAAA', caption: 4 }],
        transcript: '',
      }),
    ).toThrow(TrialCompilerError);
  });

  it('caps frames, captions, and transcript instead of rendering unbounded data', () => {
    const frames = Array.from({ length: TRIAL_MAX_FRAMES + 6 }, () => ({
      image: PNG_DATA_URL,
      caption: 'x'.repeat(TRIAL_MAX_CAPTION_CHARS + 20),
    }));
    const review = parseTrialResponse({
      frames,
      transcript: 'y'.repeat(TRIAL_MAX_TRANSCRIPT_CHARS + 20),
    });

    expect(review.frames).toHaveLength(TRIAL_MAX_FRAMES);
    expect(review.frames[0]?.caption).toHaveLength(TRIAL_MAX_CAPTION_CHARS);
    expect(review.frames[0]?.caption.endsWith('…')).toBe(true);
    expect(review.transcript).toHaveLength(TRIAL_MAX_TRANSCRIPT_CHARS);
    expect(review.transcript.endsWith('…')).toBe(true);
  });
});

describe('trial compiler request', () => {
  it('posts one ZIP to the configured endpoint and parses its JSON', async () => {
    const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ input, init });
      return new Response(
        JSON.stringify({
          frames: [{ image: PNG_DATA_URL, caption: 'Clicked Export CSV' }],
          transcript: 'I export this every week.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const review = await processTrialArchive(
      'https://trial.example/compile',
      new Blob(['zip-bytes'], { type: 'application/zip' }),
      { fetchImpl },
    );

    expect(review.frames[0]?.caption).toBe('Clicked Export CSV');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.input).toBe('https://trial.example/compile');
    expect(requests[0]?.init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    expect(requests[0]?.init?.headers).toMatchObject({ 'Content-Type': 'application/zip' });
  });

  it('refuses an oversized source before making a request', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response('{}');
    }) as unknown as typeof fetch;

    await expect(
      processTrialArchive(
        'https://trial.example/compile',
        { size: TRIAL_INPUT_MAX_BYTES + 1 } as Blob,
        { fetchImpl },
      ),
    ).rejects.toThrow('12 MiB');
    expect(called).toBe(false);
  });

  it('keeps server failures generic and rejects malformed JSON', async () => {
    const serverError = (async () =>
      new Response('upstream detail', { status: 500 })) as unknown as typeof fetch;
    await expect(
      processTrialArchive('https://trial.example/compile', new Blob(['zip']), {
        fetchImpl: serverError,
      }),
    ).rejects.toThrow('HTTP 500');

    const malformed = (async () =>
      new Response('{nope', { status: 200 })) as unknown as typeof fetch;
    await expect(
      processTrialArchive('https://trial.example/compile', new Blob(['zip']), {
        fetchImpl: malformed,
      }),
    ).rejects.toThrow('unexpected response');
  });
});
