import { Pause, Play, Save, Workflow } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { WorkflowPlanPreview } from './types';

type Activation = {
  label: string;
  variant: 'outline' | 'secondary' | 'success' | 'warning';
};

export function WorkflowActions({
  activation,
  status,
  configured,
  ready,
  pending,
  dirty,
  generatedCurrent,
  generated,
  judgeIncluded,
  showEnable,
  canEnable,
  activeRevision,
  activeSame,
  rateLimited,
  preview,
  approvalConfirmed,
  onGenerate,
  onEnable,
  onPause,
  onApprovalChange,
}: {
  activation: Activation;
  status: string;
  configured: boolean;
  ready: boolean;
  pending: 'generate' | 'save' | 'enable' | 'pause' | null;
  dirty: boolean;
  generatedCurrent: boolean;
  generated: boolean;
  judgeIncluded: boolean;
  showEnable: boolean;
  canEnable: boolean;
  activeRevision: number | null;
  activeSame: boolean;
  rateLimited: boolean;
  preview: WorkflowPlanPreview | null;
  approvalConfirmed: boolean;
  onGenerate: () => void;
  onEnable: () => void;
  onPause: () => void;
  onApprovalChange: (confirmed: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card px-3 py-2">
        <Badge variant={activation.variant} className="font-normal">
          {activation.label}
        </Badge>
        <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
          {status}
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!ready || pending !== null}
            onClick={onGenerate}
          >
            <Workflow aria-hidden="true" /> Generate
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={!dirty || !generatedCurrent || pending !== null}
          >
            <Save aria-hidden="true" /> Save plan
          </Button>
          {showEnable ? (
            <Button type="button" size="sm" disabled={!canEnable} onClick={onEnable}>
              <Play aria-hidden="true" /> Approve &amp; enable
            </Button>
          ) : null}
          {activeRevision !== null ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending !== null}
              onClick={onPause}
            >
              <Pause aria-hidden="true" /> Pause
            </Button>
          ) : null}
        </div>
      </div>

      {!configured ? (
        <Alert variant="warning">
          <AlertTitle>Automations aren&apos;t configured</AlertTitle>
          <AlertDescription>Operator setup required to enable workflows.</AlertDescription>
        </Alert>
      ) : null}

      {!ready ? (
        <p role="status" className="text-xs text-muted-foreground">
          Enter a prompt, choose an authoring model, and select at least one MCP connection.
        </p>
      ) : generated && !generatedCurrent ? (
        <p className="text-xs text-muted-foreground">Generate again after edits.</p>
      ) : dirty && generatedCurrent ? (
        <p className="text-xs text-muted-foreground">
          Save the generated plan to issue an approval.
        </p>
      ) : null}

      {generated ? (
        <p className="text-xs text-muted-foreground">
          {judgeIncluded
            ? 'This plan includes runtime model steps (judgment or bounded agent actions).'
            : 'This plan is deterministic and makes no runtime model call.'}
        </p>
      ) : null}

      {rateLimited ? (
        <p className="text-xs text-muted-foreground">Hourly run limit reached.</p>
      ) : null}

      {activeRevision !== null && !activeSame ? (
        <p className="text-xs text-muted-foreground">Revision {activeRevision} stays active.</p>
      ) : null}

      {preview && showEnable ? (
        <div className="flex flex-wrap items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
          <label className="flex min-w-0 flex-1 items-start gap-2.5">
            <input
              type="checkbox"
              checked={approvalConfirmed}
              disabled={pending !== null}
              onChange={(event) => onApprovalChange(event.target.checked)}
              className="mt-0.5 size-4 accent-primary"
            />
            <span className="min-w-0 text-xs leading-5">
              I approve running exactly the steps shown in the canvas for revision{' '}
              {preview.revision}.
            </span>
          </label>
          <Badge variant="outline" className="font-normal">
            Revision {preview.revision}
          </Badge>
        </div>
      ) : null}
    </div>
  );
}
