import { describe, expect, it } from 'vitest';

import { parseRecordingResource } from './admission';

const CAP_ID = `cap_${'a'.repeat(24)}`;

describe('parseRecordingResource', () => {
  it.each([
    [`/api/recordings/${CAP_ID}`, { kind: 'detail', sessionId: CAP_ID }],
    [`/api/recordings/${CAP_ID}/frames/1`, { kind: 'frame', sessionId: CAP_ID, index: 1 }],
    [`/api/recordings/${CAP_ID}/frames/24`, { kind: 'frame', sessionId: CAP_ID, index: 24 }],
  ])('maps %s to the exact resource', (path, expected) => {
    expect(parseRecordingResource(path)).toEqual(expected);
  });

  it.each([
    '/api/recordings',
    '/api/recordings/',
    '/api/recordings//x',
    '/api/recordings/../admin',
    '/api/recordings/%2e%2e/admin',
    '/api/recordings/a%2Fb',
    '/api/recordings/a%5cb',
    '/api/recordings/reviewed-abc',
    '/api/recordings/cap_short',
    `/api/recordings/cap_${'a'.repeat(65)}`,
    `/api/recordings/${CAP_ID}/bundle.zip`,
    `/api/recordings/${CAP_ID}/extra`,
    `/api/recordings/${CAP_ID}/frames/0`,
    `/api/recordings/${CAP_ID}/frames/01`,
    `/api/recordings/${CAP_ID}/frames/25`,
    `/api/recordings/${CAP_ID}/frames/abc`,
    `/api/recordings/${CAP_ID}/frames/1/extra`,
    '/api/recording',
    '/api/recordings-other',
  ])('rejects unknown or malformed path %s', (path) => {
    expect(parseRecordingResource(path)).toBeNull();
  });
});
