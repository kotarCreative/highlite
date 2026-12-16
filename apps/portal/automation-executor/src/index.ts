/**
 * Isolated workflow executor.
 *
 * `POST /actions/run` is a bearer-authenticated, server-to-server dispatch from
 * the operator's Convex action. The request names the canonical `workflow-plan`
 * action and carries a validated, signed plan plus a digest-bound tool grant.
 * The host compiles the plan to a confined script; the request never supplies
 * source. Each run loads a fresh Dynamic Worker with `globalOutbound: null`.
 *
 * The sandbox receives only logical tool names and the bounded recording text.
 * Its only capability is a per-run broker with `tool`, `judge`, and `live`.
 * Provider credentials, MCP tokens, the executor key, the broker URL, the run
 * id, and the permit stay in the host.
 */

import { WorkerEntrypoint } from 'cloudflare:workers';

import {
  compileWorkflowPlanSource,
  workflowPlanGrantMatches,
} from '../../convex/automations/workflowPlan';
import { normalizeAutomationRunOutcome } from '../../convex/automations/runOutcome';
import type { AutomationRunOutcome } from '../../convex/automations/runOutcome';
import { agentFromBroker, judgeFromBroker, liveFromBroker } from './broker';
import { codeModeToolFromBroker } from './codemode-broker';
import {
  CODEMODE_LIMITS,
  CODEMODE_RUN_PATH,
  parseCodeModeOutcome,
  parseCodeModeRunInput,
} from './codemode-protocol';
import {
  authorized,
  isConfiguredExecutorKey,
  normalizeBrokerUrl,
  readBoundedJson,
} from './protocol';
import CODEMODE_BUNDLE from './codemode-runtime.txt';
import type {
  CodeModeBrokerBinding,
  ExecutionContext,
  ExecutorEnv,
  LiveResult,
  ToolResult,
  WorkerStub,
  WorkflowPlanBrokerProps,
  WorkflowPlanExecution,
  WorkflowPlanRunInput,
  WorkflowPlanStatus,
} from './types';

const CODEMODE_MODULE = 'codemode.js';
const CODEMODE_ENTRYPOINT = 'ScriptRunner';
const SANDBOX_COMPATIBILITY_DATE = '2026-11-25';
const MAX_JUDGE_TEXT = 12_000;
const MAX_JUDGE_CONTEXT = 8_000;
const MAX_JUDGE_REASON = 8_000;

function noStore(headers: Record<string, string> = {}): Record<string, string> {
  return {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  };
}

function emptyResponse(status: number, headers?: Record<string, string>): Response {
  return new Response(null, { status, headers: noStore(headers) });
}

function actionStatusResponse(result: WorkflowPlanExecution): Response {
  const outcome = normalizeAutomationRunOutcome(result.outcome);
  return new Response(
    JSON.stringify({
      status: result.status,
      toolCalls: result.toolCalls,
      ...(outcome ? { outcome } : {}),
    }),
    {
      status: 200,
      headers: noStore({ 'content-type': 'application/json' }),
    },
  );
}

function failedExecutionOutcome(value: unknown, status: WorkflowPlanStatus): AutomationRunOutcome {
  if (status === 'failed') {
    const reason =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).reason
        : undefined;
    const stepId =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).stepId
        : undefined;
    if (reason === 'invalid_judgment' || reason === 'unknown_step' || reason === 'step_limit') {
      return normalizeAutomationRunOutcome({ code: reason, stepId }) ?? { code: reason };
    }
    return resolveOutcome({ code: 'execution_failed', stepId });
  }
  if (status === 'skipped') {
    const reason =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).reason
        : undefined;
    const stepId =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).stepId
        : undefined;
    if (reason === 'empty') {
      return resolveOutcome({ code: 'empty_input', stepId });
    }
    return resolveOutcome({ code: 'stop', reason, stepId });
  }
  if (status === 'stopped') return { code: 'inactive' };
  if (status === 'completed') {
    const reason =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).reason
        : undefined;
    const stepId =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>).stepId
        : undefined;
    return resolveOutcome({ code: 'stop', reason, stepId });
  }
  return { code: 'invalid_outcome' };
}

function resolveOutcome(value: unknown): AutomationRunOutcome {
  return normalizeAutomationRunOutcome(value) ?? { code: 'invalid_outcome' };
}

function isJsonRequest(request: Request): boolean {
  const contentType = request.headers.get('content-type');
  return (
    typeof contentType === 'string' &&
    contentType.split(';')[0]!.trim().toLowerCase() === 'application/json'
  );
}

async function executeWorkflowPlan(
  env: ExecutorEnv,
  ctx: ExecutionContext,
  input: WorkflowPlanRunInput,
): Promise<WorkflowPlanExecution> {
  const props: WorkflowPlanBrokerProps = {
    runId: input.runId,
    permit: input.permit,
    grant: input.grant,
    plan: input.plan,
    input: input.input,
  };

  // Stop before loading a sandbox if the activation or capture grant is gone.
  const live = await liveFromBroker(env, props);
  if (!live.ok) return { status: 'stopped', toolCalls: 0, outcome: { code: 'inactive' } };

  let source: string;
  try {
    source = compileWorkflowPlanSource(input.plan);
  } catch {
    return { status: 'failed', toolCalls: 0, outcome: { code: 'compile_failed' } };
  }

  const descriptors = [
    ...input.grant.tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
    {
      name: 'agent.judge',
      description: 'Tool-free model judgment. Returns a typed boolean decision and a short reason.',
      inputSchema: {
        type: 'object',
        properties: {
          step: { type: 'string' },
          text: { type: 'string' },
          context: { type: 'string' },
        },
        required: ['step', 'text', 'context'],
        additionalProperties: false,
      },
    },
    ...(input.plan.steps.some((step) => step.type === 'agent')
      ? [
          {
            name: 'agent.run',
            description: 'Bounded runtime-model action with approved tools. Returns bounded text.',
            inputSchema: {
              type: 'object',
              properties: {
                step: { type: 'string' },
                text: { type: 'string' },
                context: { type: 'string' },
              },
              required: ['step', 'text', 'context'],
              additionalProperties: false,
            },
          },
        ]
      : []),
  ];

  let worker: WorkerStub;
  try {
    const broker = ctx.exports.WorkflowPlanBroker({ props });
    worker = env.LOADER.load({
      compatibilityDate: SANDBOX_COMPATIBILITY_DATE,
      mainModule: CODEMODE_MODULE,
      modules: { [CODEMODE_MODULE]: CODEMODE_BUNDLE },
      env: { BROKER: broker },
      globalOutbound: null,
      limits: {
        cpuMs: CODEMODE_LIMITS.cpuMs,
        subRequests: CODEMODE_LIMITS.subRequests,
      },
    });
  } catch {
    return { status: 'failed', toolCalls: 0, outcome: { code: 'host_error' } };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const entrypoint = worker.getEntrypoint(CODEMODE_ENTRYPOINT, {
      limits: {
        cpuMs: CODEMODE_LIMITS.cpuMs,
        subRequests: CODEMODE_LIMITS.subRequests,
      },
    });
    const result = await Promise.race([
      entrypoint.run({
        source,
        tools: descriptors,
        bindings: { input: { text: input.input } },
        limits: {
          timeoutMs: CODEMODE_LIMITS.timeoutMs,
          maxToolCalls: input.maxToolCalls,
          maxOutputBytes: CODEMODE_LIMITS.maxOutputBytes,
        },
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('action timeout')), CODEMODE_LIMITS.runTimeoutMs);
      }),
    ]);

    const outcome = parseCodeModeOutcome(result);
    if (outcome === null) {
      return { status: 'uncertain', toolCalls: 0, outcome: { code: 'invalid_outcome' } };
    }
    if (outcome.ok) {
      const status = outcome.status ?? 'completed';
      return {
        status,
        toolCalls: outcome.toolCalls,
        outcome: failedExecutionOutcome({ reason: outcome.reason, stepId: outcome.stepId }, status),
      };
    }
    const status = outcome.uncertain ? 'uncertain' : 'failed';
    let code: AutomationRunOutcome['code'];
    if (outcome.kind === 'tool') {
      code =
        outcome.operation === 'judge'
          ? 'judge_failed'
          : outcome.operation === 'agent'
            ? outcome.uncertain
              ? 'tool_uncertain'
              : 'agent_failed'
            : outcome.uncertain
              ? 'tool_uncertain'
              : 'tool_failed';
    } else if (outcome.kind === 'limit') code = 'limit_exceeded';
    else if (outcome.kind === 'script') code = 'script_error';
    else code = 'host_error';
    return {
      status,
      toolCalls: outcome.toolCalls,
      outcome: resolveOutcome({ code, stepId: outcome.stepId }),
    };
  } catch (error) {
    return {
      status: 'uncertain',
      toolCalls: 0,
      outcome: {
        code:
          error instanceof Error && error.message === 'action timeout'
            ? 'executor_timeout'
            : 'execution_failed',
      },
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export default {
  async fetch(request: Request, env: ExecutorEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== CODEMODE_RUN_PATH) return emptyResponse(404);
    if (request.method !== 'POST') return emptyResponse(405, { allow: 'POST' });

    const key = env.HIGHLITE_AUTOMATION_EXECUTOR_KEY;
    if (!isConfiguredExecutorKey(key)) return emptyResponse(503);
    if (!(await authorized(request.headers.get('authorization'), key))) return emptyResponse(401);
    if (normalizeBrokerUrl(env.HIGHLITE_AUTOMATION_BROKER_URL) === null) return emptyResponse(503);
    if (!isJsonRequest(request)) return emptyResponse(415);

    const body = await readBoundedJson(request, CODEMODE_LIMITS.runBodyBytes);
    const input = parseCodeModeRunInput(body);
    if (input === null) return emptyResponse(400);

    // The grant binds the exact plan, recording text, run/permit, and tool
    // authority. Any changed field invalidates both tags.
    const signed = await workflowPlanGrantMatches(
      key,
      {
        runId: input.runId,
        permit: input.permit,
        input: input.input,
        plan: input.plan,
        grant: {
          version: input.grant.version,
          tools: input.grant.tools.map(({ name, alias, readOnly }) => ({
            name,
            alias,
            readOnly,
          })),
        },
      },
      input.grant.digest,
      input.grant.signature,
    );
    if (!signed) return emptyResponse(400);

    const result = await executeWorkflowPlan(env, ctx, input);
    return actionStatusResponse(result);
  },
};

/**
 * The only capability a plan sandbox can call. It exposes logical tools, a
 * tool-free judgment, and liveness. There is no generic RPC, target URL, model
 * selection, run id, permit, alias, credential, or header map.
 */
export class WorkflowPlanBroker extends WorkerEntrypoint<ExecutorEnv, WorkflowPlanBrokerProps> {
  private calls = 0;
  private writeNodes = new Set<string>();
  private judgedSteps = new Set<string>();
  private agentSteps = new Set<string>();

  async tool(name: unknown, args: unknown): Promise<ToolResult> {
    if (this.calls >= CODEMODE_LIMITS.toolCalls) return { ok: false, uncertain: false };
    if (typeof name !== 'string') return { ok: false, uncertain: false };
    const stepId = name.startsWith('step.') ? name.slice('step.'.length) : '';
    const step = this.ctx.props.plan.steps.find((entry) => entry.id === stepId);
    if (!step || step.type !== 'mcp') return { ok: false, uncertain: false };
    if (step.mode === 'write') {
      if (this.writeNodes.has(name)) return { ok: false, uncertain: false };
      this.writeNodes.add(name);
    }
    this.calls += 1;
    return codeModeToolFromBroker(this.env, this.ctx.props, name, args);
  }

  async judge(input: unknown): Promise<import('./types').JudgeResult> {
    const value =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : null;
    if (
      !value ||
      typeof value.step !== 'string' ||
      value.step.length > 64 ||
      typeof value.text !== 'string' ||
      value.text.length > MAX_JUDGE_TEXT ||
      typeof value.context !== 'string' ||
      value.context.length > MAX_JUDGE_CONTEXT
    )
      return { ok: false };
    if (this.judgedSteps.has(value.step)) return { ok: false };
    const judge = this.ctx.props.plan.steps.find(
      (step) => step.type === 'judge' && step.id === value.step,
    );
    if (!judge || judge.type !== 'judge') return { ok: false };
    this.judgedSteps.add(value.step);
    const result = await judgeFromBroker(this.env, this.ctx.props, {
      stepId: judge.id,
      instruction: judge.instruction,
      text: value.text,
      context: value.context,
    });
    if (!result.ok) return result;
    if (result.decision.reason.length > MAX_JUDGE_REASON) return { ok: false };
    return result;
  }

  async agent(input: unknown): Promise<import('./types').AgentResult> {
    const value =
      typeof input === 'object' && input !== null && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : null;
    if (
      !value ||
      typeof value.step !== 'string' ||
      value.step.length > 64 ||
      typeof value.text !== 'string' ||
      value.text.length > MAX_JUDGE_TEXT ||
      typeof value.context !== 'string' ||
      value.context.length > MAX_JUDGE_CONTEXT
    )
      return { ok: false, uncertain: false };
    if (this.agentSteps.has(value.step)) return { ok: false, uncertain: false };
    const step = this.ctx.props.plan.steps.find(
      (entry) => entry.type === 'agent' && entry.id === value.step,
    );
    if (!step || step.type !== 'agent') return { ok: false, uncertain: false };
    this.agentSteps.add(value.step);
    return agentFromBroker(this.env, this.ctx.props, {
      stepId: step.id,
      text: value.text,
      context: value.context,
    });
  }

  async live(): Promise<LiveResult> {
    return liveFromBroker(this.env, this.ctx.props);
  }
}

// Keep the type import local to the class body above without widening the
// public sandbox binding.
export type WorkflowPlanBrokerBinding = CodeModeBrokerBinding;
