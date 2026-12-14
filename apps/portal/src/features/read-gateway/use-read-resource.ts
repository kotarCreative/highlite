import { useCallback, useEffect, useState } from 'react';

import type { ReadFailureCode } from './client';
import {
  startRead,
  visibleRead,
  type KeyedRead,
  type ReadLoader,
  type ReadSnapshot,
} from './read-attempt';

export type ReadResourceState<T, Code extends string = ReadFailureCode> = ReadSnapshot<T, Code> & {
  retry: () => void;
};

/** The key identifies the workspace and resource; load must be stable for that key. */
export function useReadResource<T, Extra extends string = never>(
  key: string,
  load: ReadLoader<T, ReadFailureCode | Extra>,
): ReadResourceState<T, ReadFailureCode | Extra> {
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${key}\u0000${attempt}`;
  const [current, setCurrent] = useState<KeyedRead<T, ReadFailureCode | Extra> | null>(null);
  const retry = useCallback(() => setAttempt((previous) => previous + 1), []);

  useEffect(() => startRead(requestKey, load, setCurrent), [load, requestKey]);
  return { ...visibleRead(requestKey, current), retry };
}
