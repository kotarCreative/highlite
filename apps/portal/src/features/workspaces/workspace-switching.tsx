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
      title="Loading workspace…"
      description={detail ?? 'This workspace’s sites and sessions will appear when it’s ready.'}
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
