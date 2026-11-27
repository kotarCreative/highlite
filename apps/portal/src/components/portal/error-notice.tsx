import { RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface ErrorNoticeProps {
  title: string;
  description?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * Shared destructive notice with an optional retry.
 *
 * Portal errors already map backend codes to safe copy before reaching this
 * component, so the title and description must stay caller-provided; raw
 * exception text is never rendered here.
 */
export function ErrorNotice({
  title,
  description,
  onRetry,
  retryLabel = 'Try again',
  className,
  children,
}: ErrorNoticeProps) {
  return (
    <Alert variant="destructive" className={cn('w-full', className)}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {description ? <p>{description}</p> : null}
        {children}
        {onRetry ? (
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={onRetry}>
            <RefreshCw aria-hidden="true" className="size-4" />
            {retryLabel}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
