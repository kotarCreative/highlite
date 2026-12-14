import { expect, it, vi } from 'vitest';

import { startRead, visibleRead, type KeyedRead } from './read-attempt';
import type { ReadFailureCode, ReadResult } from './client';

it('hides completed results immediately on workspace change or retry, before cleanup', async () => {
  let current: KeyedRead<string, ReadFailureCode> | null = null;
  const result = Promise.resolve({ status: 'ok', data: 'private' } as const);
  const cancel = startRead(
    'alpha:0',
    () => result,
    (state) => {
      current = state;
    },
  );
  await result;
  expect(visibleRead('alpha:0', current)).toEqual({ status: 'ready', data: 'private' });
  expect(visibleRead('beta:0', current)).toEqual({ status: 'loading' });
  expect(visibleRead('alpha:1', current)).toEqual({ status: 'loading' });
  cancel();
});

it('rejects late completions even when the same resource is opened again', async () => {
  const publish = vi.fn();
  let finish!: (result: ReadResult<string>) => void;
  const pending = new Promise<ReadResult<string>>((resolve) => {
    finish = resolve;
  });
  const load = vi.fn((_signal: AbortSignal) => pending);
  const cancel = startRead('alpha', load, publish);
  cancel();
  expect(load.mock.calls[0][0].aborted).toBe(true);
  const next = Promise.resolve({ status: 'ok', data: 'new' } as const);
  const close = startRead('alpha', () => next, publish);
  await next;
  finish({ status: 'ok', data: 'stale' });
  await pending;
  expect(publish).toHaveBeenLastCalledWith({
    key: 'alpha',
    snapshot: { status: 'ready', data: 'new' },
  });
  close();
});

it('distinguishes a cancelled read, a typed failure, and a rejected loader', async () => {
  const publish = vi.fn();
  startRead('one', async () => ({ status: 'aborted' }), publish);
  startRead('two', async () => ({ status: 'error', code: 'not_configured' }), publish);
  startRead(
    'three',
    async () => {
      throw new Error('private');
    },
    publish,
  );
  await Promise.resolve();
  expect(publish.mock.calls.filter(([state]) => state.snapshot.status !== 'loading')).toEqual([
    [{ key: 'two', snapshot: { status: 'error', code: 'not_configured' } }],
    [{ key: 'three', snapshot: { status: 'error', code: 'unavailable' } }],
  ]);
});
