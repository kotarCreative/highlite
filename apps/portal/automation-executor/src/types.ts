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

export type WorkerStub = {
  getEntrypoint(name?: string | null, options?: { limits?: ResourceLimits }): SandboxEntrypoint;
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
  };
};

/** The credential-free capability handed to the sandbox. */
export type BrokerBinding = {
  model(input: Record<string, unknown>): Promise<ModelBindingResult>;
  tool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  live(): Promise<LiveResult>;
};
