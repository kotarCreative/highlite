import { describe, expect, it } from 'vitest';

import { parseSessionResource } from './admission';

describe('parseSessionResource', () => {
  it.each([
    ['/api/sessions', { kind: 'list' }],
    ['/api/sessions/reviewed-1', { kind: 'detail', sessionId: 'reviewed-1' }],
    ['/api/sessions/reviewed-1/bundle.zip', { kind: 'bundle', sessionId: 'reviewed-1' }],
    ['/api/sessions/reviewed-1/frames/2', { kind: 'frame', sessionId: 'reviewed-1', frame: 2 }],
  ])('maps %s to the exact resource', (path, expected) => {
    expect(parseSessionResource(path)).toEqual(expected);
  });

  it.each([
    '/api/sessions/',
    '/api/sessions//x',
    '/api/sessions/../admin',
    '/api/sessions/%2e%2e/admin',
    '/api/sessions/a%2Fb',
    '/api/sessions/a%5cb',
    '/api/sessions/-bad',
    '/api/sessions/two..dots',
    '/api/sessions/x/bundle',
    '/api/sessions/x/bundle.zip/extra',
    '/api/sessions/x/frames/0',
    '/api/sessions/x/frames/25',
    '/api/sessions/x/frames/01',
    '/api/sessions/x/frames/abc',
    '/api/sessions/x/frames/2/extra',
    '/api/session',
    '/api/sessions-other',
  ])('rejects unknown or malformed path %s', (path) => {
    expect(parseSessionResource(path)).toBeNull();
  });
});
