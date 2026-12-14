import { useCallback } from 'react';

import { useReadResource } from '@/features/read-gateway/use-read-resource';
import type { ReadResourceState } from '@/features/read-gateway/use-read-resource';
import { fetchSessionDetail, fetchSessionList } from '@/features/sessions/api';
import type { SessionsFailureCode } from '@/features/sessions/api';
import type { SessionDetail, SessionList } from '@/features/sessions/session-contract';

/**
 * Read state for one Sessions resource.
 *
 * The shared `read-gateway/use-read-resource` hook owns the keyed state and
 * abort lifecycle: a workspace switch or a different session id never renders
 * the previous subject while the next request is in flight, and retry remounts
 * only the request. There is no polling, interval, cache, or stored copy.
 */
export type SessionsResource<T> = ReadResourceState<T, SessionsFailureCode>;

export function useSessionList(orgId: string): SessionsResource<SessionList> {
  const load = useCallback((signal: AbortSignal) => fetchSessionList(orgId, signal), [orgId]);
  return useReadResource(`list:${orgId}`, load);
}

export function useSessionDetail(
  orgId: string,
  sessionId: string,
): SessionsResource<SessionDetail> {
  const load = useCallback(
    (signal: AbortSignal) => fetchSessionDetail(orgId, sessionId, signal),
    [orgId, sessionId],
  );
  return useReadResource(`detail:${orgId}:${sessionId}`, load);
}
