import { RefreshCw } from 'lucide-react';

import { StatePanel } from '@/components/portal/state-panel';
import { Button } from '@/components/ui/button';

interface WorkspaceSwitchingProps {
  detail?: string;
  onRetry?: () => void;
}

/**
 * Shown whenever the signed organization does not (yet) match the workspace
 * the screen is asking for. Tenant data must never render in this state.
 */
export function WorkspaceSwitching({ detail, onRetry }: WorkspaceSwitchingProps) {
  return (
    <StatePanel
      className="mx-auto max-w-lg"
      loading
      title="Switching workspace…"
      description={
        detail ??
        'We’ll show this workspace’s data once the signed organization matches. Nothing from the previous workspace is displayed.'
      }
      action={
        onRetry ? (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            <RefreshCw aria-hidden="true" className="size-4" />
            Try again
          </Button>
        ) : null
      }
    />
  );
}
