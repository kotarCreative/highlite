/** Shared, serializable types for the executor host and its sandbox entry. */

import type { WorkflowPlan } from '../../convex/automations/workflowPlan';
import type { AutomationRunOutcome } from '../../convex/automations/runOutcome';

export type ProviderId = 'openai' | 'anthropic';

export type AutomationTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type RunModel = {
  providerId: ProviderId;
  config: Record<string, string>;
};

/** The exact body accepted by `POST /run`. */
export type RunInput = {
  runId: string;
  permit: string;
  model: RunModel;
  prompt: string;
  recordingText: string;
  tools: AutomationTool[];
};

/** The only result the executor returns to the operator Convex action. */
export type RunStatus = 'done' | 'failed' | 'uncertain' | 'stopped';

/** Terminal status for a reviewed CodeMode action. It never has a model turn. */
export type ActionStatus = 'completed' | 'failed' | 'uncertain' | 'stopped';

/** Props reachable only from the host WorkerEntrypoint, never from the child. */
export type BrokerProps = {
  runId: string;
  permit: string;
};

export type ModelBindingResult = { ok: true; status: number; body: string } | { ok: false };

export type ToolResult = { ok: true; text: string } | { ok: false; uncertain: boolean };

export type LiveResult = { ok: boolean };

export type SandboxRunInput = {
  model: RunModel;
  prompt: string;
  recordingText: string;
  tools: AutomationTool[];
};

export type SandboxEntrypoint = {
  run(input: SandboxRunInput): Promise<unknown>;
};

/**
 * One tool in an approved plan grant. The logical `name` is the only
 * identifier the script sees; `alias` is the Convex-discovered tool name and
 * stays in the host/broker. Read steps require `readOnly: true`; write steps
 * require `readOnly: false` and are signed as part of the plan grant.
 */
export type CodeModeToolGrant = {
  name: string;
  alias: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
};

/**
 * A versioned, digest-bound set of tools for one plan run.
 *
 * `signature` is an HMAC-SHA256 over the canonical plan authority with the
 * shared executor key. It proves the grant came from the Convex action holder;
 * the key itself never enters the sandbox. The generic plan grant binds the
 * plan, destination text, run/permit/input, and tool authority.
 */
export type CodeModeGrant = {
  version: number;
  digest: string;
  signature: string;
  tools: CodeModeToolGrant[];
};

/** The exact generic-plan body accepted by `POST /actions/run`. */
export type WorkflowPlanRunInput = {
  mode: 'plan';
  runId: string;
  permit: string;
  actionId: string;
  actionVersion: number;
  input: string;
  plan: WorkflowPlan;
  grant: CodeModeGrant;
  maxToolCalls: number;
};

/** One terminal outcome of a generic plan run. */
export type WorkflowPlanStatus = 'completed' | 'skipped' | 'failed' | 'uncertain' | 'stopped';

export type JudgeDecision = {
  decision: boolean;
  reason: string;
};

export type JudgeResult = { ok: true; decision: JudgeDecision } | { ok: false };

export type AgentResult = { ok: true; text: string } | { ok: false; uncertain: boolean };

/** Tool metadata handed to the sandbox. It deliberately has no alias/grant. */
export type CodeModeToolDescriptor = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type CodeModeSandboxInput = {
  source: string;
  tools: CodeModeToolDescriptor[];
  bindings: { input: Record<string, unknown> };
  limits: {
    timeoutMs: number;
    maxToolCalls: number;
    maxOutputBytes: number;
  };
};

export type CodeModeSandboxEntrypoint = {
  run(input: CodeModeSandboxInput): Promise<unknown>;
};

export type CodeModeSandboxOutcome =
  | { ok: true; toolCalls: number; status?: WorkflowPlanStatus; reason?: string; stepId?: string }
  | {
      ok: false;
      kind: 'script' | 'tool' | 'limit' | 'host';
      uncertain: boolean;
      toolCalls: number;
      operation?: 'tool' | 'judge' | 'agent';
      stepId?: string;
    };

export type WorkflowPlanExecution = {
  status: WorkflowPlanStatus;
  toolCalls: number;
  outcome: AutomationRunOutcome;
};

/** Props reachable only from the host WorkerEntrypoint, never from the child. */
export type CodeModeBrokerProps = {
  runId: string;
  permit: string;
  grant: CodeModeGrant;
  plan?: WorkflowPlan;
  input?: string;
};

export type CodeModeBrokerBinding = {
  tool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  judge(input: { step: string; text: string; context: string }): Promise<JudgeResult>;
  agent(input: { step: string; text: string; context: string }): Promise<AgentResult>;
  live(): Promise<LiveResult>;
};

export type WorkflowPlanBrokerProps = {
  runId: string;
  permit: string;
  grant: CodeModeGrant;
  plan: WorkflowPlan;
  input: string;
};

export type ResourceLimits = {
  cpuMs?: number;
  subRequests?: number;
};

export type WorkerCode = {
  compatibilityDate: string;
  compatibilityFlags?: string[];
  mainModule: string;
  modules: Record<string, string | { js: string } | { text: string }>;
  env?: Record<string, unknown>;
  globalOutbound: unknown | null;
  limits?: ResourceLimits;
};

export type WorkerEntrypointStub = {
  run(input: unknown): Promise<unknown>;
};

export type WorkerStub = {
  getEntrypoint(name?: string | null, options?: { limits?: ResourceLimits }): WorkerEntrypointStub;
};

export type WorkerLoader = {
  load(code: WorkerCode): WorkerStub;
};

/** The host environment. No value here is ever exposed to the sandbox. */
export type ExecutorEnv = {
  LOADER: WorkerLoader;
  HIGHLITE_AUTOMATION_EXECUTOR_KEY?: string;
  HIGHLITE_AUTOMATION_BROKER_URL?: string;
};

export type ExecutionContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  exports: {
    WorkflowPlanBroker(input: { props: WorkflowPlanBrokerProps }): CodeModeBrokerBinding;
  };
};

/** The credential-free capability handed to the sandbox. */
export type BrokerBinding = {
  model(input: Record<string, unknown>): Promise<ModelBindingResult>;
  tool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  live(): Promise<LiveResult>;
};
