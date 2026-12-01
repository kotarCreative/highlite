import type { SessionsFailureCode } from '@/features/sessions/api';

/**
 * Stable reviewer-facing copy for every transport outcome.
 *
 * Upstream status text, server messages, and relay details are never shown.
 * `retry` is false when a repeat request cannot change the outcome.
 */
export interface SessionsErrorCopy {
  title: string;
  description: string;
  retry: boolean;
}

export type SessionsSubject = 'list' | 'session';

export function sessionsErrorCopy(
  code: SessionsFailureCode,
  subject: SessionsSubject,
): SessionsErrorCopy {
  switch (code) {
    case 'unauthenticated':
      return {
        title: 'Your sign-in expired',
        description: 'Reload the page and sign in again to continue.',
        retry: true,
      };
    case 'forbidden':
      return {
        title:
          subject === 'session'
            ? 'You don’t have access to this session'
            : 'You don’t have access to sessions',
        description: 'Your workspace role doesn’t include viewing sessions.',
        retry: false,
      };
    case 'not_found':
      return {
        title: subject === 'session' ? 'Session not found' : 'Sessions aren’t available',
        description:
          subject === 'session'
            ? 'It may have been removed.'
            : 'There are no sessions to show for this workspace.',
        retry: false,
      };
    case 'invalid_response':
      return {
        title: subject === 'session' ? 'Couldn’t load this session' : 'Couldn’t load sessions',
        description:
          subject === 'session'
            ? 'The session couldn’t be read. Try again.'
            : 'The session list couldn’t be read. Try again.',
        retry: true,
      };
    case 'not_configured':
      return {
        title:
          subject === 'session'
            ? 'Compiled sessions aren’t available here'
            : 'Compiled sessions aren’t set up yet',
        description:
          'This deployment shows queued recordings only. An operator can enable compiled sessions for this workspace.',
        retry: false,
      };
    case 'unavailable':
      return {
        title: subject === 'session' ? 'Couldn’t load this session' : 'Couldn’t load sessions',
        description: 'The connection failed. Try again in a moment.',
        retry: true,
      };
  }
}
