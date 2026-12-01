import { useState } from 'react';

import { ProcessedRecordingsSection } from '@/features/recordings/processed-recordings';
import { useProcessedRecordings } from '@/features/recordings/use-processed-recordings';

function ProcessedRecordingsQuery({ orgId, onRetry }: { orgId: string; onRetry: () => void }) {
  const state = useProcessedRecordings(orgId);
  return <ProcessedRecordingsSection state={state} onRetry={onRetry} />;
}

/**
 * Data-connected processed-recording outcomes for one workspace.
 *
 * Retry remounts only this read. The queued and relay sections keep their own
 * requests and are not reset by a processing-list failure. The attempt key is
 * scoped by organization, so switching workspaces never shows the previous
 * tenant's rows while the next read settles.
 */
export function ProcessedRecordingsPanel({ orgId }: { orgId: string }) {
  const [attempt, setAttempt] = useState(0);

  return (
    <ProcessedRecordingsQuery
      key={`${orgId}:${attempt}`}
      orgId={orgId}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
