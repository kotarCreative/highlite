import { ChevronDown } from 'lucide-react';
import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { RUN_STATUS } from './automation-model';
import type { RunStatusTone } from './automation-model';
import type { SessionAutomationRun } from './types';

const formatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatRunDate(timestamp: number): string {
  return formatter.format(new Date(timestamp));
}

function runBadgeVariant(
  tone: RunStatusTone,
): 'outline' | 'secondary' | 'success' | 'destructive' | 'warning' {
  switch (tone) {
    case 'active':
      return 'secondary';
    case 'success':
      return 'success';
    case 'danger':
      return 'destructive';
    case 'warning':
      return 'warning';
    default:
      return 'outline';
  }
}

export function RecentRuns({
  runs,
  defaultOpen = false,
}: {
  runs: readonly SessionAutomationRun[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section aria-labelledby="automation-runs-heading" className="space-y-2">
      <div className="flex items-center justify-between gap-2 border-b pb-2">
        <div className="flex items-center gap-2">
          <h2 id="automation-runs-heading" className="font-serif text-lg font-semibold">
            Recent runs
          </h2>
          <Badge variant="outline" className="font-normal">
            {runs.length}
          </Badge>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-expanded={open}
          aria-controls="automation-runs-list"
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn('transition-transform', open && 'rotate-180')}
          />
          <span className="sr-only">{open ? 'Collapse recent runs' : 'Expand recent runs'}</span>
        </Button>
      </div>

      <div id="automation-runs-list" hidden={!open}>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No runs yet. New processed sessions will appear here after this workflow is enabled.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {runs.map((run) => {
              const status = RUN_STATUS[run.status];
              return (
                <li
                  key={run.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Badge variant={runBadgeVariant(status.tone)} className="font-normal">
                      {status.label}
                    </Badge>
                    <span className="max-w-[14rem] truncate font-mono text-xs text-muted-foreground sm:max-w-sm">
                      {run.sessionId}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      {run.toolCalls} tool call{run.toolCalls === 1 ? '' : 's'}
                    </span>
                    <time dateTime={new Date(run.createdAt).toISOString()}>
                      {formatRunDate(run.createdAt)}
                    </time>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
