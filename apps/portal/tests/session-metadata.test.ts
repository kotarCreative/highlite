import { describe, expect, it } from 'vitest';

import {
  decodeSessionMetadataHeader,
  encodeBase64Url,
  encodeSessionMetadataHeader,
  normalizeSessionMetadata,
  removeSessionMetadataValue,
  SESSION_METADATA_LIMITS,
  setSessionMetadataValue,
} from '../convex/captures/sessionMetadata';

describe('session metadata policy', () => {
  it('round-trips UTF-8 labels through the exact base64url header spelling', () => {
    const labels = {
      env: 'production',
      user: 'Zoë ✅',
      'app.version': '2.1.0',
    };
    const header = encodeSessionMetadataHeader(labels);

    expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeSessionMetadataHeader(header)).toEqual({ status: 'ok', value: labels });
  });

  it('treats a missing header as absent for older clients', () => {
    expect(decodeSessionMetadataHeader(null)).toEqual({ status: 'absent' });
  });

  it('rejects malformed, padded, oversized, and non-canonical headers', () => {
    const header = encodeSessionMetadataHeader({ env: 'prod' })!;
    const padded = `${header}=`;
    const alternateJson = encodeBase64Url(new TextEncoder().encode('{"env" : "prod"}'));

    for (const value of [
      '',
      ` ${header}`,
      padded,
      'not+base64url',
      'a',
      'A'.repeat(SESSION_METADATA_LIMITS.maxHeaderLength + 1),
      alternateJson,
    ]) {
      expect(decodeSessionMetadataHeader(value)).toEqual({ status: 'invalid' });
    }
  });

  it('rejects prototype keys and control characters on both add and decode', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(normalizeSessionMetadata({ [key]: 'x' }).ok).toBe(false);
      expect(setSessionMetadataValue({}, key, 'x').ok).toBe(false);
    }
    expect(normalizeSessionMetadata({ env: 'a\u0007b' }).ok).toBe(false);
    expect(normalizeSessionMetadata({ env: 'a\nb' }).ok).toBe(false);
    expect(normalizeSessionMetadata({ 'bad key': 'x' }).ok).toBe(false);
  });

  it('enforces entry, key, value, serialized-byte, and header bounds', () => {
    const maxKey = 'k'.repeat(SESSION_METADATA_LIMITS.maxKeyLength);
    const maxValue = 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength);
    expect(normalizeSessionMetadata({ [maxKey]: maxValue }).ok).toBe(true);

    const tooMany = Object.fromEntries(
      Array.from({ length: SESSION_METADATA_LIMITS.maxEntries + 1 }, (_, index) => [
        `k${index}`,
        'v',
      ]),
    );
    expect(normalizeSessionMetadata(tooMany).ok).toBe(false);

    expect(
      normalizeSessionMetadata({ key: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength + 1) }).ok,
    ).toBe(false);
    expect(
      normalizeSessionMetadata({
        key: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        second: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        third: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        fourth: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        fifth: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        sixth: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        seventh: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        eighth: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
        ninth: 'x'.repeat(SESSION_METADATA_LIMITS.maxValueLength),
      }).ok,
    ).toBe(false);
  });

  it('updates and removes one label without mutating the previous map', () => {
    const original = { env: 'prod' };
    const updated = setSessionMetadataValue(original, 'user', 'sam');
    expect(updated).toEqual({ ok: true, value: { env: 'prod', user: 'sam' } });
    expect(original).toEqual({ env: 'prod' });

    const removed = removeSessionMetadataValue(updated.ok ? updated.value : {}, 'env');
    expect(removed).toEqual({ ok: true, value: { user: 'sam' } });
    expect(removeSessionMetadataValue({ env: 'prod' }, 'absent')).toEqual({
      ok: true,
      value: { env: 'prod' },
    });
  });

  it('keeps adding a new key atomic when the map is already at the cap', () => {
    const full = Object.fromEntries(
      Array.from({ length: SESSION_METADATA_LIMITS.maxEntries }, (_, index) => [`k${index}`, 'v']),
    );
    const result = setSessionMetadataValue(full, 'one-more', 'v');
    expect(result.ok).toBe(false);
    expect(setSessionMetadataValue(full, 'k0', 'changed')).toMatchObject({
      ok: true,
      value: { k0: 'changed' },
    });
  });
});
