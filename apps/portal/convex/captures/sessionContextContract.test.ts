import { describe, expect, it } from 'vitest';

import sharedSuiteJson from '../../../../fixtures/contracts/v1/session-context.json?raw';
import {
  parseSessionContext,
  SESSION_CONTEXT_MAX_ACTIONS,
  SESSION_CONTEXT_MAX_FRAMES,
  SESSION_CONTEXT_SCHEMA_VERSION,
} from './sessionContextContract';

interface SharedSuite {
  contract: string;
  version: number;
  valid: Array<{ name: string; context: unknown }>;
}

const SUITE = JSON.parse(sharedSuiteJson) as SharedSuite;
const VALID = SUITE.valid[0]!.context as Record<string, unknown>;

describe('session context contract', () => {
  it('declares the shared fixture contract and version', () => {
    expect(SUITE.contract).toBe('session-context');
    expect(SUITE.version).toBe(1);
    expect(SESSION_CONTEXT_SCHEMA_VERSION).toBe(1);
  });

  it.each(SUITE.valid)('accepts $name and keeps only the bounded DTO', ({ context }) => {
    const parsed = parseSessionContext(context);
    expect(parsed).toEqual(context);
  });

  it('normalizes display text and drops unknown fields', () => {
    const parsed = parseSessionContext({
      ...VALID,
      storagePath: '/private/secret',
      page: { ...(VALID.page as object), initialUrl: ' https://app.example.test/a?token=secret ' },
      actions: [
        {
          ...((VALID.actions as unknown[])[0] as object),
          action: '  Clicked\n\tSave  ',
          extra: 'drop me',
        },
      ],
    });
    expect(parsed?.page.initialUrl).toBe('https://app.example.test/a?token=secret');
    expect(parsed?.actions[0]?.action).toBe('Clicked Save');
    expect(JSON.stringify(parsed)).not.toContain('storagePath');
    expect(JSON.stringify(parsed)).not.toContain('extra');
  });

  it.each([
    ['wrong schema version', { ...VALID, schemaVersion: 2 }],
    ['non-count duration', { ...VALID, durationMs: -1 }],
    ['missing page', { ...VALID, page: null }],
    [
      'too many actions',
      {
        ...VALID,
        actions: Array.from({ length: SESSION_CONTEXT_MAX_ACTIONS + 1 }, () => ({
          seq: 1,
          atMs: 1,
          kind: 'click',
          action: 'Clicked',
          frameIndexes: [],
        })),
      },
    ],
    [
      'invalid action frame index',
      {
        ...VALID,
        actions: [
          {
            seq: 1,
            atMs: 1,
            kind: 'click',
            action: 'Clicked',
            frameIndexes: [SESSION_CONTEXT_MAX_FRAMES + 1],
          },
        ],
      },
    ],
    ['negative viewport width', { ...VALID, viewport: { x: 0, y: 0, width: -1, height: 1 } }],
    [
      'duplicate frame index',
      {
        ...VALID,
        frames: [
          { index: 1, timestampMs: 0, caption: 'one', transcript: '' },
          { index: 1, timestampMs: 1, caption: 'two', transcript: '' },
        ],
      },
    ],
    [
      'reversed narration timing',
      {
        ...VALID,
        narration: [{ startMs: 2, endMs: 1, text: 'backwards' }],
      },
    ],
    ['array root', []],
  ])('rejects %s', (_label, value) => {
    expect(parseSessionContext(value)).toBeNull();
  });
});
