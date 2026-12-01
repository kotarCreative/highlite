import { useState } from 'react';

import { QueuedRecordingsSection } from '@/features/sessions/queued-recordings';
import { useQueuedRecordings } from '@/features/sessions/use-queued-recordings';

function QueuedRecordingsQuery({
  orgId,
  compiledSessionsAvailable,
  onRetry,
}: {
  orgId: string;
  compiledSessionsAvailable: boolean;
  onRetry: () => void;
}) {
  const state = useQueuedRecordings(orgId);
  return (
    <QueuedRecordingsSection
      state={state}
      compiledSessionsAvailable={compiledSessionsAvailable}
      onRetry={onRetry}
    />
  );
}

/**
 * Data-connected pending queue for one workspace.
 *
 * Retry remounts only the queue query. The compiled session list keeps its own
 * request and is not reset by a queue failure. `compiledSessionsAvailable` is
 * false only when the deployment itself has no compiled-session reads, in which
 * case the queue section owns the whole empty and setup story.
 */
export function QueuedRecordingsPanel({
  orgId,
  compiledSessionsAvailable,
}: {
  orgId: string;
  compiledSessionsAvailable: boolean;
}) {
  const [attempt, setAttempt] = useState(0);

  return (
    <QueuedRecordingsQuery
      key={`${orgId}:${attempt}`}
      orgId={orgId}
      compiledSessionsAvailable={compiledSessionsAvailable}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
