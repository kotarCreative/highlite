import type { ReadFailureCode, ReadResult } from './client';

export type ReadSnapshot<T, Code extends string> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; code: Code };

export type ReadLoader<T, Code extends string> = (
  signal: AbortSignal,
) => Promise<ReadResult<T, Code>>;

/** Snapshot identity includes the workspace, resource and retry attempt. During
 * render the old effect may still be active, so cleanup alone isn't sufficient. */
export interface KeyedRead<T, Code extends string> {
  key: string;
  snapshot: ReadSnapshot<T, Code>;
}

export function visibleRead<T, Code extends string>(
  key: string,
  current: KeyedRead<T, Code> | null,
): ReadSnapshot<T, Code> {
  return current?.key === key ? current.snapshot : { status: 'loading' };
}

/** Each start owns its abort signal. Even a loader that ignores cancellation
 * cannot publish data or errors after cleanup. */
export function startRead<T, Extra extends string = never>(
  key: string,
  load: ReadLoader<T, ReadFailureCode | Extra>,
  publish: (state: KeyedRead<T, ReadFailureCode | Extra>) => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  publish({ key, snapshot: { status: 'loading' } });
  async function run() {
    let result: ReadResult<T, ReadFailureCode | Extra>;
    try {
      result = await load(signal);
    } catch {
      result = { status: 'error', code: 'unavailable' };
    }
    if (signal.aborted || result.status === 'aborted') return;
    publish({
      key,
      snapshot: result.status === 'ok' ? { status: 'ready', data: result.data } : result,
    });
  }
  void run();
  return () => controller.abort();
}
