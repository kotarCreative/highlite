/** Shared, serializable types for the executor host and its sandbox entry. */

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
 * One tool in an approved action grant. The logical `name` is the only
 * identifier the script sees; `alias` is the Convex-discovered tool name and
 * stays in the host/broker. Read actions require `readOnly: true`; the one
 * reviewed write action requires `readOnly: false` and is signed separately.
 */
export type CodeModeToolGrant = {
  name: string;
  alias: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
};

/**
 * A versioned, digest-bound set of tools for one action run.
 *
 * `signature` is an HMAC-SHA256 over the canonical authority with the shared
 * executor key. It proves the grant came from the Convex action holder; the
 * key itself never enters the sandbox. Read grants keep the original authority
 * basis. The reviewed write grant binds the action, destination, and
 * run/permit/input in `convex/lib/reviewedActionPlan.ts`.
 */
export type CodeModeGrant = {
  version: number;
  digest: string;
  signature: string;
  tools: CodeModeToolGrant[];
};

/** The exact read-action body accepted by `POST /actions/run`. */
export type CodeModeReadRunInput = {
  mode: 'read';
  runId: string;
  permit: string;
  actionId: string;
  actionVersion: number;
  input: Record<string, unknown>;
  grant: CodeModeGrant;
  maxToolCalls: number;
};

/** The exact reviewed write-action body accepted by `POST /actions/run`. */
export type CodeModeWriteRunInput = {
  mode: 'write';
  runId: string;
  permit: string;
  actionId: string;
  actionVersion: number;
  destination: string;
  input: string;
  grant: CodeModeGrant;
  maxToolCalls: number;
};

export type CodeModeRunInput = CodeModeReadRunInput | CodeModeWriteRunInput;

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
  | { ok: true; toolCalls: number }
  | {
      ok: false;
      kind: 'script' | 'tool' | 'limit' | 'host';
      uncertain: boolean;
      toolCalls: number;
    };

/**
 * Props reachable only from the host WorkerEntrypoint, never from the child.
 * A write run carries the signed destination and recording text so the bridge
 * can derive-and-replace the connector arguments host-side.
 */
export type CodeModeBrokerProps = {
  runId: string;
  permit: string;
  grant: CodeModeGrant;
  write?: {
    destination: string;
    input: string;
  };
};

export type CodeModeBrokerBinding = {
  tool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  live(): Promise<LiveResult>;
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
    AutomationBroker(input: { props: BrokerProps }): BrokerBinding;
    CodeModeBroker(input: { props: CodeModeBrokerProps }): CodeModeBrokerBinding;
  };
};

/** The credential-free capability handed to the sandbox. */
export type BrokerBinding = {
  model(input: Record<string, unknown>): Promise<ModelBindingResult>;
  tool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  live(): Promise<LiveResult>;
};
