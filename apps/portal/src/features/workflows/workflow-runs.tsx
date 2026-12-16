import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';

import type { AutomationRunTraceEntry } from '../../../convex/automations/runTrace';
import type { WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { RUN_STATUS, runOutcomeDetail } from './automation-model';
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

function traceStatusLabel(status: AutomationRunTraceEntry['status']): string {
  switch (status) {
    case 'ok':
      return 'OK';
    case 'uncertain':
      return 'Uncertain';
    default:
      return 'Failed';
  }
}

function traceStatusTone(status: AutomationRunTraceEntry['status']): string {
  switch (status) {
    case 'ok':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'uncertain':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-destructive';
  }
}

export function RunTraceList({
  trace,
  steps = [],
}: {
  trace: readonly AutomationRunTraceEntry[];
  steps?: readonly WorkflowPlanFlowStep[];
}) {
  return (
    <div className="space-y-2 border-t pt-2.5">
      <p className="text-[0.68rem] font-medium tracking-wide text-muted-foreground uppercase">
        Run trace
      </p>
      <ol className="space-y-2">
        {trace.map((entry, index) => {
          const step = steps.find((candidate) => candidate.id === entry.stepId);
          return (
            <li
              key={`${entry.stepId}-${index}`}
              className="rounded-lg border bg-background/60 p-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{step?.title ?? `Step ${entry.stepId}`}</span>
                    <span className="font-mono text-[0.68rem] text-muted-foreground">
                      {entry.stepId}
                    </span>
                  </div>
                  {step?.detail ? (
                    <p className="mt-0.5 break-words text-muted-foreground">{step.detail}</p>
                  ) : null}
                </div>
                <span
                  className={cn(
                    'text-[0.68rem] font-medium tracking-wide uppercase',
                    traceStatusTone(entry.status),
                  )}
                >
                  {traceStatusLabel(entry.status)}
                </span>
              </div>
              {entry.kind === 'tool' || entry.kind === 'agent' ? (
                entry.text ? (
                  <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[0.7rem] leading-4 break-words whitespace-pre-wrap">
                    {entry.text}
                    {entry.truncated ? '\n… truncated' : ''}
                  </pre>
                ) : (
                  <p className="mt-1.5 text-muted-foreground">
                    {entry.status === 'ok' ? 'No result text returned.' : 'No error text returned.'}
                  </p>
                )
              ) : (
                <div className="mt-1.5 space-y-1">
                  {entry.decision !== undefined ? (
                    <p>
                      <span className="text-muted-foreground">Decision </span>
                      <span className="font-medium">{entry.decision ? 'True' : 'False'}</span>
                    </p>
                  ) : null}
                  {entry.reason ? (
                    <p className="break-words whitespace-pre-wrap">
                      <span className="text-muted-foreground">Reason </span>
                      {entry.reason}
                      {entry.truncated ? '…' : ''}
                    </p>
                  ) : entry.status === 'ok' ? (
                    <p className="text-muted-foreground">No reason returned.</p>
                  ) : (
                    <p className="text-muted-foreground">The judgment call did not complete.</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function RunOutcomeDetails({
  run,
  steps = [],
}: {
  run: SessionAutomationRun;
  steps?: readonly WorkflowPlanFlowStep[];
}) {
  if (run.status === 'queued' || run.status === 'running') {
    return (
      <p className="text-xs leading-5 text-muted-foreground">
        This run is still in progress. Result details will appear when it finishes.
      </p>
    );
  }
  if (!run.outcome) {
    return (
      <p className="text-xs leading-5 text-muted-foreground">
        No result detail was recorded for this run. Earlier runs predate result details.
      </p>
    );
  }
  const detail = runOutcomeDetail(run.outcome, steps);
  return (
    <div className="space-y-3">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="text-sm font-medium">{detail.description}</p>
          <code className="rounded bg-background px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground ring-1 ring-border">
            {detail.code}
          </code>
        </div>
        {detail.reason || detail.step ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
            {detail.reason ? (
              <>
                <dt className="text-muted-foreground">Reason</dt>
                <dd className="min-w-0 break-words">{detail.reason}</dd>
              </>
            ) : null}
            {detail.step ? (
              <>
                <dt className="text-muted-foreground">Step</dt>
                <dd className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{detail.step.title}</span>
                    <span className="font-mono text-[0.68rem] text-muted-foreground">
                      {detail.step.id}
                    </span>
                  </div>
                  {detail.step.detail ? (
                    <p className="break-words text-muted-foreground">{detail.step.detail}</p>
                  ) : null}
                </dd>
              </>
            ) : null}
          </dl>
        ) : null}
      </div>
      {run.trace?.length ? <RunTraceList trace={run.trace} steps={steps} /> : null}
    </div>
  );
}

export function RecentRuns({
  runs,
  steps = [],
  defaultOpen = false,
}: {
  runs: readonly SessionAutomationRun[];
  steps?: readonly WorkflowPlanFlowStep[];
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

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
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {runs.map((run) => {
              const status = RUN_STATUS[run.status];
              const expanded = expandedRunId === run.id;
              const detailId = `automation-run-${run.id}-details`;
              return (
                <li key={run.id} className="recent-run-enter">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={detailId}
                    onClick={() =>
                      setExpandedRunId((current) => (current === run.id ? null : run.id))
                    }
                    className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left text-sm transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <ChevronRight
                        aria-hidden="true"
                        className={cn(
                          'size-4 shrink-0 text-muted-foreground transition-transform motion-safe:duration-200',
                          expanded && 'rotate-90',
                        )}
                      />
                      <Badge
                        key={run.status}
                        variant={runBadgeVariant(status.tone)}
                        className="font-normal motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-200"
                      >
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
                  </button>
                  <div
                    key={`${run.id}-${expanded ? 'open' : 'closed'}`}
                    id={detailId}
                    hidden={!expanded}
                    className="border-t bg-muted/20 px-4 py-3 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-200 motion-safe:ease-out"
                  >
                    <RunOutcomeDetails run={run} steps={steps} />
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
