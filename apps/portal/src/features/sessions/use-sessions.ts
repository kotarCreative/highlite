import { useCallback, useEffect, useState } from 'react';

import { fetchSessionDetail, fetchSessionList } from '@/features/sessions/api';
import type { SessionsFailureCode, SessionsRequest } from '@/features/sessions/api';
import type { SessionDetail, SessionList } from '@/features/sessions/session-contract';

/**
 * Read state for one Sessions resource.
 *
 * The state is tagged with the key that produced it, so a workspace switch or
 * a different session id never renders the previous subject while the next
 * request is in flight. Each key owns one fetch and cancels it on cleanup;
 * there is no polling, interval, cache, or stored copy. Retry remounts only the
 * request, not the surrounding portal or Convex client.
 */
export type SessionsResource<T> =
  | { status: 'loading'; retry: () => void }
  | { status: 'ready'; data: T; retry: () => void }
  | { status: 'error'; code: SessionsFailureCode; retry: () => void };

type ResourceState<T> =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; data: T }
  | { key: string; status: 'error'; code: SessionsFailureCode };

function useSessionsResource<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<SessionsRequest<T>>,
): SessionsResource<T> {
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${key}\u0000${attempt}`;
  const [state, setState] = useState<ResourceState<T>>({ key: '', status: 'loading' });

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setState((current) =>
      current.key === requestKey && current.status === 'loading'
        ? current
        : { key: requestKey, status: 'loading' },
    );

    void load(controller.signal)
      .then((result) => {
        if (controller.signal.aborted || result.status === 'aborted') return;
        if (result.status === 'ok') {
          setState({ key: requestKey, status: 'ready', data: result.data });
          return;
        }
        setState({ key: requestKey, status: 'error', code: result.code });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ key: requestKey, status: 'error', code: 'unavailable' });
      });

    return () => {
      controller.abort();
    };
  }, [load, requestKey]);

  // A mismatched key means this render belongs to a new workspace, session, or
  // retry; exposing the old subject for even one frame would leak stale data.
  if (state.key !== requestKey) {
    return { status: 'loading', retry };
  }

  if (state.status === 'ready') {
    return { status: 'ready', data: state.data, retry };
  }

  if (state.status === 'error') {
    return { status: 'error', code: state.code, retry };
  }

  return { status: 'loading', retry };
}

export function useSessionList(orgId: string): SessionsResource<SessionList> {
  const load = useCallback((signal: AbortSignal) => fetchSessionList(orgId, signal), [orgId]);
  return useSessionsResource(`list:${orgId}`, load);
}

export function useSessionDetail(
  orgId: string,
  sessionId: string,
): SessionsResource<SessionDetail> {
  const load = useCallback(
    (signal: AbortSignal) => fetchSessionDetail(orgId, sessionId, signal),
    [orgId, sessionId],
  );
  return useSessionsResource(`detail:${orgId}:${sessionId}`, load);
}
