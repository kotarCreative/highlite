import { WORKFLOW_PLAN_LIMITS, workflowPlanFlow } from '../../../convex/automations/workflowPlan';
import type {
  WorkflowAgentStep,
  WorkflowArgumentBinding,
  WorkflowJudgeStep,
  WorkflowMcpStep,
  WorkflowPlan,
  WorkflowPlanFlowStep,
  WorkflowStep,
} from '../../../convex/automations/workflowPlan';

/**
 * Local, side-effect-free exploration of an already-authored workflow plan.
 *
 * This module walks the validated plan directly. It never evaluates the
 * compiled Code Mode source, calls MCP tools or models, loads selected frame
 * bytes, reads session context, or touches the Convex broker. Every result is
 * supplied by synthetic local mocks so the admin can inspect branch behavior.
 */

export const DEFAULT_SYNTHETIC_INPUT =
  'Synthetic recording: the checkout button did not respond on the second attempt.';

export type WorkflowSimulationJudgmentMock = {
  decision: boolean;
  reason: string;
};

export type WorkflowSimulationMocks = {
  input: string;
  toolResults: Record<string, string>;
  judgments: Record<string, WorkflowSimulationJudgmentMock>;
  agentResults: Record<string, string>;
};

export type WorkflowSimulationTraceEntry = {
  stepId: string;
  type: WorkflowStep['type'];
  title: string;
  detail: string;
  summary: string;
  nextStepId: string | null;
  branch: string | null;
  arguments: Record<string, string | number | boolean> | null;
  output: string | null;
  decision: boolean | null;
};

export type WorkflowSimulationStatus = 'completed' | 'skipped' | 'failed';

export type WorkflowSimulationResult = {
  status: WorkflowSimulationStatus;
  reason: string;
  stopStepId: string | null;
  /** True when the empty-input guard stopped the run before any graph step. */
  emptyInput: boolean;
  trace: WorkflowSimulationTraceEntry[];
};

export function defaultToolResult(step: WorkflowMcpStep): string {
  return JSON.stringify({
    id: `mock-${step.id}`,
    ok: true,
    tool: step.toolName,
    summary: `Synthetic ${step.mode} response for ${step.toolName}.`,
  });
}

export function defaultJudgmentMock(step: WorkflowJudgeStep): WorkflowSimulationJudgmentMock {
  return {
    decision: true,
    reason: `Synthetic judgment for ${step.id}.`,
  };
}

export function defaultAgentResult(step: WorkflowAgentStep): string {
  return `Synthetic agent result for ${step.id}.`;
}

export function defaultSimulationMocks(plan: WorkflowPlan): WorkflowSimulationMocks {
  const mocks: WorkflowSimulationMocks = {
    input: DEFAULT_SYNTHETIC_INPUT,
    toolResults: {},
    judgments: {},
    agentResults: {},
  };
  for (const step of plan.steps) {
    if (step.type === 'mcp') mocks.toolResults[step.id] = defaultToolResult(step);
    if (step.type === 'judge') mocks.judgments[step.id] = defaultJudgmentMock(step);
    if (step.type === 'agent') mocks.agentResults[step.id] = defaultAgentResult(step);
  }
  return mocks;
}

type SimulatedResult = {
  text?: string;
  decision?: boolean;
  reason?: string;
};

function resultField(
  results: Readonly<Record<string, SimulatedResult>>,
  stepId: string,
  field: string,
): string {
  const raw = results[stepId]?.text ?? '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    const value = (parsed as Record<string, unknown>)[field];
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';
  } catch {
    return '';
  }
}

function simulationFrameValue(index: number, part: 'base64' | 'sha256' | 'filename'): string {
  if (part === 'filename') {
    return `frame-${index < 10 ? `0${index}` : index}.png`;
  }
  // Matches the canonical compiler's placeholder-only preview contract: frame
  // bytes and hashes are never loaded in the portal preview.
  return `[selected frame ${index} ${part} not loaded]`;
}

function resolveSource(
  source: WorkflowArgumentBinding['source'],
  input: string,
  results: Readonly<Record<string, SimulatedResult>>,
): string | number | boolean {
  switch (source.kind) {
    case 'input':
      return input.slice(0, WORKFLOW_PLAN_LIMITS.toolArgumentChars);
    case 'literal':
      return source.value;
    case 'judge_reason':
      return (results[source.stepId]?.reason ?? '').slice(0, WORKFLOW_PLAN_LIMITS.judgeReasonChars);
    case 'result_text':
      return (results[source.stepId]?.text ?? '').slice(0, WORKFLOW_PLAN_LIMITS.toolArgumentChars);
    case 'result_field':
      return resultField(results, source.stepId, source.field);
    case 'session_frame':
      return simulationFrameValue(source.index, source.part);
  }
}

function resolveArguments(
  bindings: readonly WorkflowArgumentBinding[],
  input: string,
  results: Readonly<Record<string, SimulatedResult>>,
): Record<string, string | number | boolean> {
  const resolved: Record<string, string | number | boolean> = {};
  for (const binding of bindings) {
    resolved[binding.name] = resolveSource(binding.source, input, results);
  }
  return resolved;
}

function contextText(
  contextStepId: string | null,
  results: Readonly<Record<string, SimulatedResult>>,
): string {
  if (contextStepId === null) return '';
  return (results[contextStepId]?.text ?? '').slice(0, WORKFLOW_PLAN_LIMITS.resultTextChars);
}

function traceEntry(
  flowById: ReadonlyMap<string, WorkflowPlanFlowStep>,
  step: WorkflowStep,
  entry: Omit<WorkflowSimulationTraceEntry, 'stepId' | 'type' | 'title' | 'detail'>,
): WorkflowSimulationTraceEntry {
  const flow = flowById.get(step.id);
  return {
    stepId: step.id,
    type: step.type,
    title: flow?.title ?? step.id,
    detail: flow?.detail ?? '',
    ...entry,
  };
}

export function simulateWorkflowPlan(
  plan: WorkflowPlan,
  mocks?: Partial<WorkflowSimulationMocks>,
): WorkflowSimulationResult {
  const input = mocks?.input ?? DEFAULT_SYNTHETIC_INPUT;
  const stepById = new Map(plan.steps.map((step) => [step.id, step]));
  const flowById = new Map(workflowPlanFlow(plan).map((step) => [step.id, step]));
  const trace: WorkflowSimulationTraceEntry[] = [];

  if (input.trim().length === 0) {
    const skipped = plan.steps.find((step) => step.type === 'stop' && step.outcome === 'skipped');
    return {
      status: 'skipped',
      reason: skipped?.type === 'stop' ? skipped.reason || 'empty' : 'empty',
      stopStepId: null,
      emptyInput: true,
      trace,
    };
  }

  const results: Record<string, SimulatedResult> = {};
  let current = plan.start;
  let visits = 0;

  while (visits <= plan.steps.length) {
    visits += 1;
    const step = stepById.get(current);
    if (!step) {
      return {
        status: 'failed',
        reason: 'unknown_step',
        stopStepId: null,
        emptyInput: false,
        trace,
      };
    }

    if (step.type === 'stop') {
      trace.push(
        traceEntry(flowById, step, {
          summary: `Stop · ${step.outcome}`,
          nextStepId: null,
          branch: null,
          arguments: null,
          output: step.reason,
          decision: null,
        }),
      );
      return {
        status: step.outcome,
        reason: step.reason,
        stopStepId: step.id,
        emptyInput: false,
        trace,
      };
    }

    if (step.type === 'mcp') {
      const args = resolveArguments(step.arguments, input, results);
      const text = (mocks?.toolResults?.[step.id] ?? defaultToolResult(step)).slice(
        0,
        WORKFLOW_PLAN_LIMITS.resultTextChars,
      );
      results[step.id] = { text };
      trace.push(
        traceEntry(flowById, step, {
          summary: `Mock ${step.mode} response used · no external call.`,
          nextStepId: step.next,
          branch: null,
          arguments: args,
          output: text,
          decision: null,
        }),
      );
      current = step.next;
      continue;
    }

    if (step.type === 'judge') {
      const mock = mocks?.judgments?.[step.id] ?? defaultJudgmentMock(step);
      const decision = typeof mock.decision === 'boolean' ? mock.decision : true;
      const reason = String(mock.reason ?? '').slice(0, WORKFLOW_PLAN_LIMITS.judgeReasonChars);
      results[step.id] = { decision, reason };
      trace.push(
        traceEntry(flowById, step, {
          summary: `Mock judgment: ${decision ? 'true' : 'false'} · context length ${contextText(step.contextStepId, results).length}.`,
          nextStepId: step.next,
          branch: null,
          arguments: null,
          output: reason,
          decision,
        }),
      );
      current = step.next;
      continue;
    }

    if (step.type === 'agent') {
      const text = (mocks?.agentResults?.[step.id] ?? defaultAgentResult(step)).slice(
        0,
        WORKFLOW_PLAN_LIMITS.judgeReasonChars,
      );
      results[step.id] = { text };
      trace.push(
        traceEntry(flowById, step, {
          summary: `Mock agent result used · context length ${contextText(step.contextStepId, results).length}.`,
          nextStepId: step.next,
          branch: null,
          arguments: null,
          output: text,
          decision: null,
        }),
      );
      current = step.next;
      continue;
    }

    const source = results[step.sourceStepId];
    const matched = source !== undefined && source.decision === step.equals;
    const branch = matched ? 'True' : 'False';
    const nextStepId = matched ? step.trueNext : step.falseNext;
    trace.push(
      traceEntry(flowById, step, {
        summary: `Decision ${source?.decision === true ? 'true' : source?.decision === false ? 'false' : 'unknown'} · took the ${branch} branch.`,
        nextStepId,
        branch,
        arguments: null,
        output: source?.reason ?? null,
        decision: source?.decision ?? null,
      }),
    );
    current = nextStepId;
  }

  return {
    status: 'failed',
    reason: 'step_limit',
    stopStepId: null,
    emptyInput: false,
    trace,
  };
}
