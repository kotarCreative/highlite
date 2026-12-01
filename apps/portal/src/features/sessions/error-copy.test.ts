import { describe, expect, it } from 'vitest';

import { sessionsErrorCopy } from '@/features/sessions/error-copy';
import type { SessionsFailureCode } from '@/features/sessions/api';

const CODES: SessionsFailureCode[] = [
  'unauthenticated',
  'forbidden',
  'not_found',
  'unavailable',
  'invalid_response',
  'not_configured',
];

describe('sessions error copy', () => {
  it('provides stable, non-empty copy for every failure code', () => {
    for (const code of CODES) {
      for (const subject of ['list', 'session'] as const) {
        const copy = sessionsErrorCopy(code, subject);
        expect(copy.title.length).toBeGreaterThan(0);
        expect(copy.description.length).toBeGreaterThan(0);
        expect(copy.description).not.toMatch(/<[a-z]/i);
      }
    }
  });

  it('does not offer a pointless retry for a missing session or a forbidden workspace', () => {
    expect(sessionsErrorCopy('not_found', 'session').retry).toBe(false);
    expect(sessionsErrorCopy('forbidden', 'list').retry).toBe(false);
    expect(sessionsErrorCopy('not_configured', 'list').retry).toBe(false);
    expect(sessionsErrorCopy('unavailable', 'list').retry).toBe(true);
  });

  it('distinguishes list and detail copy', () => {
    expect(sessionsErrorCopy('not_found', 'list').title).not.toBe(
      sessionsErrorCopy('not_found', 'session').title,
    );
    expect(sessionsErrorCopy('unavailable', 'list').title).not.toBe(
      sessionsErrorCopy('unavailable', 'session').title,
    );
  });

  it('keeps copy free of relay, cache, and compiler internals', () => {
    for (const code of CODES) {
      for (const subject of ['list', 'session'] as const) {
        const copy = sessionsErrorCopy(code, subject);
        expect(`${copy.title} ${copy.description}`).not.toMatch(
          /relay|portal|cache|compiler|upstream/i,
        );
      }
    }
  });
});
