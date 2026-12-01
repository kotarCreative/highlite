import type { RecordingsFailureCode } from '@/features/recordings/api';

/**
 * Stable reviewer-facing copy for processed-recording read outcomes.
 *
 * Processor status text, server messages, storage paths, and credentials are
 * never shown. `retry` is false when a repeat read cannot change the outcome,
 * and there is never a retry-processing action.
 */
export interface RecordingsErrorCopy {
  title: string;
  description: string;
  retry: boolean;
}

export type RecordingsSubject = 'list' | 'recording';

export function recordingsErrorCopy(
  code: RecordingsFailureCode,
  subject: RecordingsSubject,
): RecordingsErrorCopy {
  const recording = subject === 'recording';

  switch (code) {
    case 'unauthenticated':
      return {
        title: 'Your sign-in expired',
        description: 'Reload the page and sign in again to continue.',
        retry: true,
      };
    case 'forbidden':
      return {
        title: recording ? 'You don’t have access to this recording' : 'You don’t have access',
        description: 'Your workspace membership doesn’t include this recording.',
        retry: false,
      };
    case 'not_found':
      return {
        title: recording ? 'Recording not found' : 'Processed recordings aren’t available',
        description: recording
          ? 'It may have been removed or reached the end of its retention window.'
          : 'There are no processed recordings to show for this workspace.',
        retry: false,
      };
    case 'invalid_response':
      return {
        title: recording ? 'Couldn’t load this recording' : 'Couldn’t load processed recordings',
        description: 'The recording couldn’t be read. Try again.',
        retry: true,
      };
    case 'unavailable':
      return {
        title: recording ? 'Couldn’t load this recording' : 'Couldn’t load processed recordings',
        description:
          'The recording service is unavailable. Try again in a moment. Processing isn’t retried from here.',
        retry: true,
      };
  }
}
