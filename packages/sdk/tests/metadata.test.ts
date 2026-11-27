import { describe, expect, it } from 'vitest';
import {
  METADATA_LIMITS,
  MetadataValidationError,
  MetadataWriter,
  decodeMetadataValue,
  encodeMetadataValue,
  normalizeMetadataScope,
  validateMetadata,
} from '../src/metadata';

function writeAll(
  writer: MetadataWriter,
  scope: string,
  values: Record<string, string>,
  events: Array<[string, string]> = [],
): Array<[string, string]> {
  writer.record(scope, values, (writtenScope, value) => events.push([writtenScope, value]));
  return events;
}

function decodeEvents(events: Array<[string, string]>): Record<string, string> {
  const chunks = new Map<string, string>();
  for (const [, value] of events) {
    const separator = value.indexOf('=');
    expect(separator).toBeGreaterThan(0);
    const key = value.slice(0, separator);
    chunks.set(key, `${chunks.get(key) ?? ''}${value.slice(separator + 1)}`);
  }
  return Object.fromEntries(
    [...chunks].map(([key, encoded]) => [key, decodeMetadataValue(encoded)]),
  );
}

describe('metadata codec', () => {
  it('round-trips whitespace, percent signs, equals, and Unicode code units', () => {
    const value = '  a=b\tc%d\n\uD800✅ café \u{1F600} ';
    expect(decodeMetadataValue(encodeMetadataValue(value))).toBe(value);
  });

  it('uses the legacy %XXXX encoding for anything outside safe printable ASCII', () => {
    expect(encodeMetadataValue('a b%c✅')).toBe('a%0020b%0025c%2705');
  });

  it('decodes a chunk boundary that splits an escape sequence', () => {
    // The chunk size leaves a partial %XXXX across two events.
    const value = ' '.repeat(60);
    const events = writeAll(new MetadataWriter(), 'embed', { note: value });
    expect(events.length).toBeGreaterThan(1);
    expect(decodeEvents(events)).toEqual({ note: value });
  });
});

describe('MetadataWriter', () => {
  it('writes ordered, bounded chunks that concatenate losslessly', () => {
    const note = `a=b  ${'x'.repeat(460)}\t café ✅ \uD800`;
    expect(note.length).toBeLessThanOrEqual(METADATA_LIMITS.maxValueLength);
    expect(note.length).toBeGreaterThan(METADATA_LIMITS.contextChunkLength);

    const events = writeAll(new MetadataWriter(), 'embed', { plan: 'pro', note });
    expect(events.length).toBeGreaterThan(2);
    expect(events.every(([scope]) => scope === 'embed')).toBe(true);
    expect(events.every(([, value]) => value.length <= 140)).toBe(true);
    expect(events.every(([, value]) => value.length < 160)).toBe(true);
    expect(events.some(([, value]) => value.includes('…'))).toBe(false);
    expect(decodeEvents(events)).toEqual({ plan: 'pro', note });
  });

  it('keeps keys with dots, dashes, and underscores distinct', () => {
    const values = { 'app.version': '2.1', 'app-version': '2.1', app_version: '2.1' };
    expect(decodeEvents(writeAll(new MetadataWriter(), 'embed', values))).toEqual(values);
  });

  it('accepts an empty map without writing anything', () => {
    expect(writeAll(new MetadataWriter(), 'embed', {})).toEqual([]);
  });

  it('accepts the portal policy bounds', () => {
    const key = 'a'.repeat(METADATA_LIMITS.maxKeyLength);
    const value = 'x'.repeat(METADATA_LIMITS.maxValueLength);
    expect(decodeEvents(writeAll(new MetadataWriter(), 'embed', { [key]: value }))).toEqual({
      [key]: value,
    });

    const entries = Object.fromEntries(
      Array.from({ length: METADATA_LIMITS.maxEntries }, (_, index) => [`k${index}`, 'v']),
    );
    expect(decodeEvents(writeAll(new MetadataWriter(), 'embed', entries))).toEqual(entries);
  });

  it('normalizes only the surrounding whitespace of a scope', () => {
    expect(normalizeMetadataScope('  embed  ')).toBe('embed');
    expect(writeAll(new MetadataWriter(), '  embed  ', { plan: 'pro' })[0]?.[0]).toBe('embed');
  });

  it('runs the pre-write hook only after a batch is accepted', () => {
    const writer = new MetadataWriter();
    const events: Array<[string, string]> = [];
    let eventsAtHook = -1;
    const hook = (): void => {
      eventsAtHook = events.length;
    };

    writer.record('embed', { plan: 'pro' }, (scope, value) => events.push([scope, value]), hook);
    expect(eventsAtHook).toBe(0);

    eventsAtHook = -1;
    expect(() =>
      writer.record('embed', { plan: 'team' }, (scope, value) => events.push([scope, value]), hook),
    ).toThrow(MetadataValidationError);
    expect(eventsAtHook).toBe(-1);
  });
});

describe('session metadata claims', () => {
  it('rejects a second write to the same scope and key without writing', () => {
    const writer = new MetadataWriter();
    const events = writeAll(writer, 'embed', { plan: 'pro' });

    expect(() => writeAll(writer, 'embed', { plan: 'team' }, events)).toThrow(
      MetadataValidationError,
    );
    expect(decodeEvents(events)).toEqual({ plan: 'pro' });
  });

  it('rejects a duplicate batch atomically so unused keys stay available', () => {
    const writer = new MetadataWriter();
    const events = writeAll(writer, 'embed', { plan: 'pro' });

    expect(() => writeAll(writer, 'embed', { note: 'hello', plan: 'team' }, events)).toThrow(
      MetadataValidationError,
    );
    expect(decodeEvents(events)).toEqual({ plan: 'pro' });

    // The rejected batch claimed nothing, so its new key can still be written.
    writeAll(writer, 'embed', { note: 'hello' }, events);
    expect(decodeEvents(events)).toEqual({ plan: 'pro', note: 'hello' });
  });

  it('allows disjoint keys in the same scope', () => {
    const writer = new MetadataWriter();
    const events = writeAll(writer, 'embed', { plan: 'pro' });
    writeAll(writer, 'embed', { workspace: 'alpha' }, events);

    expect(decodeEvents(events)).toEqual({ plan: 'pro', workspace: 'alpha' });
  });

  it('allows the same key in different scopes', () => {
    const writer = new MetadataWriter();
    const events = writeAll(writer, 'embed', { plan: 'pro' });
    writeAll(writer, 'product', { plan: 'team' }, events);

    const byScope = (scope: string): Array<[string, string]> =>
      events.filter(([writtenScope]) => writtenScope === scope);
    expect(decodeEvents(byScope('embed'))).toEqual({ plan: 'pro' });
    expect(decodeEvents(byScope('product'))).toEqual({ plan: 'team' });
  });

  it('leaves claims untouched when validation fails', () => {
    const writer = new MetadataWriter();
    const events = writeAll(writer, 'embed', { plan: 'pro' });

    expect(() => writeAll(writer, 'embed', { note: 'hello', 'bad key': 'v' }, events)).toThrow(
      MetadataValidationError,
    );

    // The valid key from the rejected batch was not claimed.
    writeAll(writer, 'embed', { note: 'hello' }, events);
    expect(decodeEvents(events)).toEqual({ plan: 'pro', note: 'hello' });
  });

  it('releases every claim on reset for the next session', () => {
    const writer = new MetadataWriter();
    writeAll(writer, 'embed', { plan: 'pro' });
    expect(() => writeAll(writer, 'embed', { plan: 'pro' })).toThrow(MetadataValidationError);

    writer.reset();
    const events = writeAll(writer, 'embed', { plan: 'pro' });
    expect(decodeEvents(events)).toEqual({ plan: 'pro' });
  });
});

describe('metadata validation', () => {
  const valid = { plan: 'pro' };

  it('rejects invalid input without writing a partial set', () => {
    const tooMany = Object.fromEntries(
      Array.from({ length: METADATA_LIMITS.maxEntries + 1 }, (_, index) => [`k${index}`, 'v']),
    );
    const tooManyBytes = Object.fromEntries(
      Array.from({ length: METADATA_LIMITS.maxEntries }, (_, index) => [
        `k${index}`,
        'x'.repeat(METADATA_LIMITS.maxValueLength),
      ]),
    );
    const cases: Array<[string, Record<string, string>]> = [
      ['embed', tooMany],
      ['embed', tooManyBytes],
      ['embed', { 'bad key': 'value' }],
      ['embed', { '.leading': 'value' }],
      ['embed', Object.fromEntries([['__proto__', 'value']])],
      ['embed', { plan: 42 as unknown as string }],
      ['embed', { plan: 'x'.repeat(METADATA_LIMITS.maxValueLength + 1) }],
      ['embed', { plan: 'bell\u0007' }],
      ['', valid],
      ['   ', valid],
      ['x'.repeat(METADATA_LIMITS.maxScopeLength + 1), valid],
    ];

    for (const [scope, values] of cases) {
      const events: Array<[string, string]> = [];
      expect(() => writeAll(new MetadataWriter(), scope, values, events)).toThrow(
        MetadataValidationError,
      );
      expect(events).toEqual([]);
    }
  });

  it('accepts tab, newline, and carriage return in values', () => {
    const value = 'line one\nline two\r\n\tindented';
    expect(decodeEvents(writeAll(new MetadataWriter(), 'embed', { note: value }))).toEqual({
      note: value,
    });
  });

  it('rejects a non-record value atomically', () => {
    expect(() => validateMetadata(null as unknown as Record<string, string>)).toThrow(
      MetadataValidationError,
    );
    expect(() => validateMetadata([] as unknown as Record<string, string>)).toThrow(
      MetadataValidationError,
    );
    expect(() =>
      validateMetadata(new Map([['plan', 'pro']]) as unknown as Record<string, string>),
    ).toThrow(MetadataValidationError);
  });
});
