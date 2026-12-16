/**
 * A raw source waiting for processing.
 *
 * This is the backend queue DTO, not a compiled relay session. It deliberately
 * carries no preview, bundle, or storage location. `metadata` is the bounded
 * host-label map supplied at Stop & upload; labels are untrusted display text,
 * never markup, a URL, or an authorization input.
 */
export interface QueuedRecording {
  sessionId: string;
  createdAt: number;
  sizeBytes: number;
  status: 'queued';
  metadata: Record<string, string>;
}

export type QueuedRecordingsState =
  | { status: 'loading' }
  | { status: 'ready'; recordings: readonly QueuedRecording[] }
  | { status: 'unavailable' };
