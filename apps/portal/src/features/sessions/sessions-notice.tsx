import { ErrorNotice } from '@/components/portal/error-notice';
import { sessionsErrorCopy, type SessionsSubject } from '@/features/sessions/error-copy';
import type { SessionsFailureCode } from '@/features/sessions/api';

export function SessionsErrorNotice({
  code,
  subject,
  onRetry,
}: {
  code: SessionsFailureCode;
  subject: SessionsSubject;
  onRetry: () => void;
}) {
  const copy = sessionsErrorCopy(code, subject);
  return (
    <ErrorNotice
      title={copy.title}
      description={copy.description}
      onRetry={copy.retry ? onRetry : undefined}
    />
  );
}
