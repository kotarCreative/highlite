/**
 * Canonical, provider-agnostic workflow plan.
 *
 * A plan is a small, versioned, side-effect-free description of what one
 * processed recording may do. It is authored in the portal, validated on the
 * server, rendered as the exact flowchart the admin approves, and compiled to
 * a confined `@opencode/codemode` script by one canonical compiler. The plan
 * never contains JavaScript and the browser never supplies runner source.
 *
 * The supported family is a forward-only graph over MCP calls, optional
 * tool-free judgments, deterministic conditions, and stops:
 *
 *   empty input guard
 *     -> any ordered/reachable reads, judgments, and conditions
 *     -> any approved writes on permitted paths
 *     -> stop
 *
 * Graph size is bounded separately from the shared per-run broker-call,
 * judgment, and write budgets. A tool step names a workspace connection, an
 * exact tool, and a typed set of argument sources. `read` steps may only use
 * tools the operator reviewed as read-only. Catalog `write` steps may only use
 * operator-reviewed `automatic` tools; workspace endpoints follow the configured preset. This
 * module is framework-free so the Convex action, the isolated executor, and
 * tests share one validator/compiler.
 */

export const WORKFLOW_PLAN_VERSION = 1;

export const WORKFLOW_PLAN_ACTION = {
  id: 'workflow-plan',
  version: 1,
} as const;

export const WORKFLOW_PLAN_LIMITS = {
  /** Graph size bound. Large graphs are allowed; execution budgets are separate. */
  steps: 64,
  /** Shared per-run broker calls (MCP + judgment). */
  calls: 20,
  judgments: 8,
  agents: 4,
  writes: 10,
  /** Shared serialized-plan payload budget for dispatch and grants. */
  planBytes: 200_000,
  argumentBindings: 8,
  agentTools: 8,
  instructionChars: 2_000,
  literalChars: 2_000,
  /** Bounded stop reason text. */
  reasonChars: 300,
  /** Bounded judge-generated content (including multiline Markdown). */
  judgeReasonChars: 8_000,
  toolArgumentChars: 4_000,
  maxArgumentChars: 24_000,
  inputChars: 12_000,
  resultTextChars: 8_000,
  toolResultChars: 8_000,
  stepIdChars: 32,
  argumentNameChars: 64,
  toolNameChars: 128,
  connectionIdChars: 191,
  modelReasonChars: 300,
} as const;

const STEP_ID_PATTERN = /^[a-z][a-z0-9]{0,31}$/;
const ARGUMENT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,191}$/;
const RESERVED_ARGUMENT_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

export type WorkflowArgumentSource =
  | { kind: 'input' }
  | { kind: 'literal'; value: string | number | boolean }
  | { kind: 'judge_reason'; stepId: string }
  | { kind: 'result_text'; stepId: string }
  | { kind: 'result_field'; stepId: string; field: string }
  | { kind: 'session_frame'; index: number; part: 'base64' | 'sha256' | 'filename' };

export const WORKFLOW_SESSION_FRAME_LIMIT = 24;
const RESULT_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Opaque argument token resolved server-side by the broker into selected-frame data. */
export function workflowFrameSentinel(index: number, part: 'base64' | 'sha256'): string {
  return `__highlite_frame_v1__:${index}:${part}`;
}

/** Logical broker name for one tool granted to an agent step. */
export function workflowAgentToolName(stepId: string, index: number): string {
  return `agent.${stepId}.${index}`;
}

export type WorkflowArgumentBinding = {
  name: string;
  source: WorkflowArgumentSource;
};

export type WorkflowMcpStep = {
  id: string;
  type: 'mcp';
  connectionId: string;
  toolName: string;
  mode: 'read' | 'write';
  arguments: WorkflowArgumentBinding[];
  next: string;
};

export type WorkflowAgentTool = {
  connectionId: string;
  toolName: string;
  mode: 'read' | 'write';
};

export type WorkflowAgentStep = {
  id: string;
  type: 'agent';
  connectionId: string;
  instruction: string;
  /** Earlier read step whose bounded text is included as context, or null. */
  contextStepId: string | null;
  /** Exact tools the runtime model may choose from within this step. */
  tools: WorkflowAgentTool[];
  next: string;
};

export type WorkflowJudgeStep = {
  id: string;
  type: 'judge';
  connectionId: string;
  instruction: string;
  /** Earlier read step whose bounded text is included as context, or null. */
  contextStepId: string | null;
  next: string;
};

export type WorkflowConditionStep = {
  id: string;
  type: 'condition';
  sourceStepId: string;
  /** Only the judge's boolean decision is a deterministic condition source. */
  path: 'decision';
  equals: boolean;
  trueNext: string;
  falseNext: string;
};

export type WorkflowStopStep = {
  id: string;
  type: 'stop';
  outcome: 'completed' | 'skipped';
  reason: string;
};

export type WorkflowStep =
  | WorkflowMcpStep
  | WorkflowJudgeStep
  | WorkflowAgentStep
  | WorkflowConditionStep
  | WorkflowStopStep;

export type WorkflowPlan = {
  version: typeof WORKFLOW_PLAN_VERSION;
  start: string;
  steps: WorkflowStep[];
};

/** A tool binding supplied by the builder before a plan is generated. */
export type WorkflowToolBindingInput = {
  connectionId: string;
  toolName: string;
  arguments: WorkflowArgumentBinding[];
};

export type WorkflowPlanBuildInput = {
  instruction: string;
  modelConnectionId: string;
  read: WorkflowToolBindingInput | null;
  write: WorkflowToolBindingInput | null;
};

export type WorkflowPlanValidation =
  | { ok: true; value: WorkflowPlan }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

function hasUnsupportedControlCharacters(value: string, allowLineBreaks: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (allowLineBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

function readBoundedText(
  value: unknown,
  options: { label: string; max: number; allowLineBreaks: boolean; optional?: boolean },
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== 'string') return fail(`${options.label} must be text.`);
  const text = value.trim();
  if (!options.optional && text.length === 0) return fail(`Enter ${options.label}.`);
  if (text.length > options.max) {
    return fail(`${options.label} must be at most ${options.max} characters.`);
  }
  if (hasUnsupportedControlCharacters(text, options.allowLineBreaks)) {
    return fail(`${options.label} contains unsupported characters.`);
  }
  return { ok: true, value: text };
}

function readSource(value: unknown):
  | { ok: true; value: WorkflowArgumentSource }
  | {
      ok: false;
      message: string;
    } {
  if (!isRecord(value)) return fail('Each argument source must be an object.');
  if (value.kind === 'input') {
    return hasOnlyKeys(value, ['kind'])
      ? { ok: true, value: { kind: 'input' } }
      : fail('Invalid input source.');
  }
  if (value.kind === 'literal') {
    if (!hasOnlyKeys(value, ['kind', 'value'])) return fail('Invalid literal source.');
    if (typeof value.value === 'string') {
      if (value.value.length > WORKFLOW_PLAN_LIMITS.literalChars) {
        return fail('A literal value is too long.');
      }
      if (hasUnsupportedControlCharacters(value.value, true)) {
        return fail('A literal value contains unsupported characters.');
      }
      return { ok: true, value: { kind: 'literal', value: value.value } };
    }
    if (typeof value.value === 'number' && Number.isFinite(value.value)) {
      return { ok: true, value: { kind: 'literal', value: value.value } };
    }
    if (typeof value.value === 'boolean') {
      return { ok: true, value: { kind: 'literal', value: value.value } };
    }
    return fail('A literal value must be text, a finite number, or a boolean.');
  }
  if (value.kind === 'judge_reason' || value.kind === 'result_text') {
    if (!hasOnlyKeys(value, ['kind', 'stepId'])) return fail('Invalid step source.');
    if (typeof value.stepId !== 'string' || !STEP_ID_PATTERN.test(value.stepId)) {
      return fail('A step source needs a valid step id.');
    }
    return { ok: true, value: { kind: value.kind, stepId: value.stepId } };
  }
  if (value.kind === 'result_field') {
    if (!hasOnlyKeys(value, ['kind', 'stepId', 'field']))
      return fail('Invalid result field source.');
    if (typeof value.stepId !== 'string' || !STEP_ID_PATTERN.test(value.stepId)) {
      return fail('A result field source needs a valid step id.');
    }
    if (typeof value.field !== 'string' || !RESULT_FIELD_PATTERN.test(value.field)) {
      return fail('A result field source needs a valid field name.');
    }
    return { ok: true, value: { kind: 'result_field', stepId: value.stepId, field: value.field } };
  }
  if (value.kind === 'session_frame') {
    if (!hasOnlyKeys(value, ['kind', 'index', 'part']))
      return fail('Invalid session frame source.');
    if (
      typeof value.index !== 'number' ||
      !Number.isSafeInteger(value.index) ||
      value.index < 1 ||
      value.index > WORKFLOW_SESSION_FRAME_LIMIT
    ) {
      return fail('A session frame source needs a selected frame index from 1 to 24.');
    }
    if (value.part !== 'base64' && value.part !== 'sha256' && value.part !== 'filename') {
      return fail('A session frame source needs a supported part.');
    }
    return { ok: true, value: { kind: 'session_frame', index: value.index, part: value.part } };
  }
  return fail('Unsupported argument source.');
}

function readArgumentBindings(
  value: unknown,
): { ok: true; value: WorkflowArgumentBinding[] } | { ok: false; message: string } {
  if (!Array.isArray(value)) return fail('Tool arguments must be a list.');
  if (value.length > WORKFLOW_PLAN_LIMITS.argumentBindings) {
    return fail(`A tool step may have at most ${WORKFLOW_PLAN_LIMITS.argumentBindings} arguments.`);
  }
  const names = new Set<string>();
  const bindings: WorkflowArgumentBinding[] = [];
  let maximumCharacters = 0;
  for (const raw of value) {
    if (!isRecord(raw) || !hasOnlyKeys(raw, ['name', 'source'])) {
      return fail('Each tool argument must have a name and a source.');
    }
    const { name } = raw;
    if (
      typeof name !== 'string' ||
      name.length > WORKFLOW_PLAN_LIMITS.argumentNameChars ||
      !ARGUMENT_NAME_PATTERN.test(name) ||
      RESERVED_ARGUMENT_NAMES.has(name) ||
      names.has(name)
    ) {
      return fail('Tool argument names must be unique, safe identifiers.');
    }
    const source = readSource(raw.source);
    if (!source.ok) return source;
    maximumCharacters +=
      source.value.kind === 'literal'
        ? typeof source.value.value === 'string'
          ? source.value.value.length
          : 32
        : source.value.kind === 'judge_reason'
          ? WORKFLOW_PLAN_LIMITS.judgeReasonChars
          : source.value.kind === 'session_frame'
            ? 0
            : source.value.kind === 'result_field'
              ? WORKFLOW_PLAN_LIMITS.toolResultChars
              : WORKFLOW_PLAN_LIMITS.toolArgumentChars;
    if (maximumCharacters > WORKFLOW_PLAN_LIMITS.maxArgumentChars) {
      return fail('The combined tool arguments are too large.');
    }
    names.add(name);
    bindings.push({ name, source: source.value });
  }
  return { ok: true, value: bindings };
}

function readMcpStep(
  value: Record<string, unknown>,
): { ok: true; value: WorkflowMcpStep } | { ok: false; message: string } {
  if (
    !hasOnlyKeys(value, ['id', 'type', 'connectionId', 'toolName', 'mode', 'arguments', 'next'])
  ) {
    return fail('An MCP step has an unsupported field.');
  }
  if (typeof value.connectionId !== 'string' || !CONNECTION_ID_PATTERN.test(value.connectionId)) {
    return fail('An MCP step needs a valid connection.');
  }
  if (
    typeof value.toolName !== 'string' ||
    value.toolName.length > WORKFLOW_PLAN_LIMITS.toolNameChars ||
    !TOOL_NAME_PATTERN.test(value.toolName)
  ) {
    return fail('An MCP step needs a valid tool name.');
  }
  if (value.mode !== 'read' && value.mode !== 'write') {
    return fail('An MCP step must be a read or write step.');
  }
  const args = readArgumentBindings(value.arguments);
  if (!args.ok) return args;
  if (typeof value.next !== 'string' || !STEP_ID_PATTERN.test(value.next)) {
    return fail('An MCP step needs a valid next step.');
  }
  return {
    ok: true,
    value: {
      id: value.id as string,
      type: 'mcp',
      connectionId: value.connectionId,
      toolName: value.toolName,
      mode: value.mode,
      arguments: args.value,
      next: value.next,
    },
  };
}

function readJudgeStep(
  value: Record<string, unknown>,
): { ok: true; value: WorkflowJudgeStep } | { ok: false; message: string } {
  if (!hasOnlyKeys(value, ['id', 'type', 'connectionId', 'instruction', 'contextStepId', 'next'])) {
    return fail('A judgment step has an unsupported field.');
  }
  if (typeof value.connectionId !== 'string' || !CONNECTION_ID_PATTERN.test(value.connectionId)) {
    return fail('A judgment step needs a valid model connection.');
  }
  const instruction = readBoundedText(value.instruction, {
    label: 'the judgment instruction',
    max: WORKFLOW_PLAN_LIMITS.instructionChars,
    allowLineBreaks: true,
  });
  if (!instruction.ok) return instruction;
  if (value.contextStepId !== null) {
    if (typeof value.contextStepId !== 'string' || !STEP_ID_PATTERN.test(value.contextStepId)) {
      return fail('A judgment step needs a valid context step or null.');
    }
  }
  if (typeof value.next !== 'string' || !STEP_ID_PATTERN.test(value.next)) {
    return fail('A judgment step needs a valid next step.');
  }
  return {
    ok: true,
    value: {
      id: value.id as string,
      type: 'judge',
      connectionId: value.connectionId,
      instruction: instruction.value,
      contextStepId: value.contextStepId as string | null,
      next: value.next,
    },
  };
}

function readAgentTools(
  value: unknown,
): { ok: true; value: WorkflowAgentTool[] } | { ok: false; message: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return fail('An agent step needs at least one approved tool.');
  }
  if (value.length > WORKFLOW_PLAN_LIMITS.agentTools) {
    return fail(`An agent step may use at most ${WORKFLOW_PLAN_LIMITS.agentTools} tools.`);
  }
  const tools: WorkflowAgentTool[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isRecord(raw) || !hasOnlyKeys(raw, ['connectionId', 'toolName', 'mode'])) {
      return fail('Each agent tool must name a connection, tool, and mode.');
    }
    if (typeof raw.connectionId !== 'string' || !CONNECTION_ID_PATTERN.test(raw.connectionId)) {
      return fail('An agent tool needs a valid connection.');
    }
    if (
      typeof raw.toolName !== 'string' ||
      raw.toolName.length > WORKFLOW_PLAN_LIMITS.toolNameChars ||
      !TOOL_NAME_PATTERN.test(raw.toolName)
    ) {
      return fail('An agent tool needs a valid tool name.');
    }
    if (raw.mode !== 'read' && raw.mode !== 'write') {
      return fail('An agent tool must be a read or write tool.');
    }
    const key = `${raw.connectionId}\u0000${raw.toolName}\u0000${raw.mode}`;
    if (seen.has(key)) return fail('Agent tools must be unique.');
    seen.add(key);
    tools.push({ connectionId: raw.connectionId, toolName: raw.toolName, mode: raw.mode });
  }
  return { ok: true, value: tools };
}

function readAgentStep(
  value: Record<string, unknown>,
): { ok: true; value: WorkflowAgentStep } | { ok: false; message: string } {
  if (
    !hasOnlyKeys(value, [
      'id',
      'type',
      'connectionId',
      'instruction',
      'contextStepId',
      'tools',
      'next',
    ])
  ) {
    return fail('An agent step has an unsupported field.');
  }
  if (typeof value.connectionId !== 'string' || !CONNECTION_ID_PATTERN.test(value.connectionId)) {
    return fail('An agent step needs a valid model connection.');
  }
  const instruction = readBoundedText(value.instruction, {
    label: 'the agent instruction',
    max: WORKFLOW_PLAN_LIMITS.instructionChars,
    allowLineBreaks: true,
  });
  if (!instruction.ok) return instruction;
  if (value.contextStepId !== null) {
    if (typeof value.contextStepId !== 'string' || !STEP_ID_PATTERN.test(value.contextStepId)) {
      return fail('An agent step needs a valid context step or null.');
    }
  }
  const tools = readAgentTools(value.tools);
  if (!tools.ok) return tools;
  if (typeof value.next !== 'string' || !STEP_ID_PATTERN.test(value.next)) {
    return fail('An agent step needs a valid next step.');
  }
  return {
    ok: true,
    value: {
      id: value.id as string,
      type: 'agent',
      connectionId: value.connectionId,
      instruction: instruction.value,
      contextStepId: value.contextStepId as string | null,
      tools: tools.value,
      next: value.next,
    },
  };
}

function readConditionStep(
  value: Record<string, unknown>,
): { ok: true; value: WorkflowConditionStep } | { ok: false; message: string } {
  if (
    !hasOnlyKeys(value, ['id', 'type', 'sourceStepId', 'path', 'equals', 'trueNext', 'falseNext'])
  ) {
    return fail('A condition step has an unsupported field.');
  }
  if (typeof value.sourceStepId !== 'string' || !STEP_ID_PATTERN.test(value.sourceStepId)) {
    return fail('A condition needs a valid judgment step.');
  }
  if (value.path !== 'decision' || typeof value.equals !== 'boolean') {
    return fail('A condition must compare the judgment decision to true or false.');
  }
  if (
    typeof value.trueNext !== 'string' ||
    !STEP_ID_PATTERN.test(value.trueNext) ||
    typeof value.falseNext !== 'string' ||
    !STEP_ID_PATTERN.test(value.falseNext)
  ) {
    return fail('A condition needs valid true and false branches.');
  }
  return {
    ok: true,
    value: {
      id: value.id as string,
      type: 'condition',
      sourceStepId: value.sourceStepId,
      path: 'decision',
      equals: value.equals,
      trueNext: value.trueNext,
      falseNext: value.falseNext,
    },
  };
}

function readStopStep(
  value: Record<string, unknown>,
): { ok: true; value: WorkflowStopStep } | { ok: false; message: string } {
  if (!hasOnlyKeys(value, ['id', 'type', 'outcome', 'reason'])) {
    return fail('A stop step has an unsupported field.');
  }
  if (value.outcome !== 'completed' && value.outcome !== 'skipped') {
    return fail('A stop step must complete or skip.');
  }
  const reason = readBoundedText(value.reason, {
    label: 'the stop reason',
    max: WORKFLOW_PLAN_LIMITS.reasonChars,
    allowLineBreaks: false,
    optional: true,
  });
  if (!reason.ok) return reason;
  return {
    ok: true,
    value: { id: value.id as string, type: 'stop', outcome: value.outcome, reason: reason.value },
  };
}

function readStep(
  value: unknown,
): { ok: true; value: WorkflowStep } | { ok: false; message: string } {
  if (!isRecord(value) || typeof value.id !== 'string' || !STEP_ID_PATTERN.test(value.id)) {
    return fail('Each workflow step needs a valid id.');
  }
  if (value.type === 'mcp') return readMcpStep(value);
  if (value.type === 'judge') return readJudgeStep(value);
  if (value.type === 'agent') return readAgentStep(value);
  if (value.type === 'condition') return readConditionStep(value);
  if (value.type === 'stop') return readStopStep(value);
  return fail('Unsupported workflow step type.');
}

/**
 * Validate the exact plan shape. The plan must be a forward-only graph whose
 * last step is a stop, so every compiled path terminates within the bound.
 */
export function validateWorkflowPlan(value: unknown): WorkflowPlanValidation {
  if (!isRecord(value) || !hasOnlyKeys(value, ['version', 'start', 'steps'])) {
    return fail('The workflow plan has an unsupported shape.');
  }
  if (value.version !== WORKFLOW_PLAN_VERSION) return fail('Unsupported workflow plan version.');
  if (typeof value.start !== 'string' || !STEP_ID_PATTERN.test(value.start)) {
    return fail('The workflow plan needs a valid start step.');
  }
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    return fail('The workflow plan needs at least one step.');
  }
  if (value.steps.length > WORKFLOW_PLAN_LIMITS.steps) {
    return fail(
      `A workflow can have at most ${WORKFLOW_PLAN_LIMITS.steps} graph steps; split it into smaller workflows.`,
    );
  }

  const steps: WorkflowStep[] = [];
  const indexById = new Map<string, number>();
  for (const raw of value.steps) {
    const step = readStep(raw);
    if (!step.ok) return step;
    if (indexById.has(step.value.id)) return fail('Each step id must be unique.');
    indexById.set(step.value.id, steps.length);
    steps.push(step.value);
  }

  if (steps[0]?.id !== value.start) return fail('The start step must be the first step.');
  if (steps.at(-1)?.type !== 'stop') return fail('The last step must be a stop step.');
  if (
    new TextEncoder().encode(
      JSON.stringify({ version: WORKFLOW_PLAN_VERSION, start: value.start, steps }),
    ).byteLength > WORKFLOW_PLAN_LIMITS.planBytes
  ) {
    return fail(
      `The serialized workflow exceeds the shared ${WORKFLOW_PLAN_LIMITS.planBytes}-byte plan budget.`,
    );
  }
  const mcpSteps = steps.filter((step): step is WorkflowMcpStep => step.type === 'mcp');
  if (mcpSteps.length === 0 && !steps.some((step) => step.type === 'agent')) {
    return fail('A workflow plan needs at least one MCP or agent step.');
  }
  if (!steps.some((step) => step.type === 'stop')) {
    return fail('A workflow plan needs at least one stop step.');
  }

  const nextIds: string[][] = steps.map((step) =>
    step.type === 'mcp' || step.type === 'judge' || step.type === 'agent'
      ? [step.next]
      : step.type === 'condition'
        ? [step.trueNext, step.falseNext]
        : [],
  );

  const modelSteps = steps.filter(
    (step): step is WorkflowJudgeStep | WorkflowAgentStep =>
      step.type === 'judge' || step.type === 'agent',
  );
  if (
    modelSteps.length > 1 &&
    modelSteps.some((step) => step.connectionId !== modelSteps[0]!.connectionId)
  ) {
    return fail('All runtime model steps must use the same model connection.');
  }
  const predecessors = new Map<string, string[]>();
  for (const step of steps) predecessors.set(step.id, []);

  for (const [index, step] of steps.entries()) {
    for (const nextId of nextIds[index]!) {
      const nextIndex = indexById.get(nextId);
      if (nextIndex === undefined) return fail('A workflow step points to a missing step.');
      if (nextIndex <= index) return fail('Workflow steps must move forward only.');
      predecessors.get(nextId)!.push(step.id);
    }
    if (step.type === 'condition') {
      const sourceIndex = indexById.get(step.sourceStepId);
      if (sourceIndex === undefined || sourceIndex >= index) {
        return fail('A condition must reference an earlier step.');
      }
      if (steps[sourceIndex]?.type !== 'judge') {
        return fail('A condition must reference a judgment step.');
      }
    }
    if ((step.type === 'judge' || step.type === 'agent') && step.contextStepId !== null) {
      const contextIndex = indexById.get(step.contextStepId);
      if (
        contextIndex === undefined ||
        contextIndex >= index ||
        steps[contextIndex]?.type !== 'mcp' ||
        (steps[contextIndex] as WorkflowMcpStep).mode !== 'read'
      ) {
        return fail('A model step context must reference an earlier read step.');
      }
    }
  }

  // Every step must be reachable from the start, and every non-start step must
  // have at least one predecessor. This keeps the approved graph exact.
  const reachable = new Set<string>([value.start]);
  for (const step of steps) {
    if (!reachable.has(step.id)) continue;
    for (const nextId of nextIds[indexById.get(step.id)!]!) reachable.add(nextId);
  }
  if (reachable.size !== steps.length) {
    return fail('Every workflow step must be reachable from the start step.');
  }

  // Dominators over the forward-only graph. A data source or condition source
  // must be guaranteed on every path to the step that reads it, not merely
  // earlier in the array.
  const dominators = new Map<string, Set<string>>();
  for (const step of steps) {
    const preds = predecessors.get(step.id) ?? [];
    if (step.id === value.start) {
      dominators.set(step.id, new Set([step.id]));
      continue;
    }
    if (preds.length === 0) return fail('Every workflow step must be reachable from the start.');
    let set = new Set(dominators.get(preds[0]!));
    for (const pred of preds.slice(1)) {
      const other = dominators.get(pred)!;
      set = new Set([...set].filter((id) => other.has(id)));
    }
    set.add(step.id);
    dominators.set(step.id, set);
  }

  function guaranteed(sourceId: string, targetId: string): boolean {
    return sourceId !== targetId && (dominators.get(targetId)?.has(sourceId) ?? false);
  }

  for (const step of steps) {
    if (step.type === 'mcp') {
      for (const binding of step.arguments) {
        if (
          binding.source.kind !== 'judge_reason' &&
          binding.source.kind !== 'result_text' &&
          binding.source.kind !== 'result_field'
        ) {
          continue;
        }
        const sourceIndex = indexById.get(binding.source.stepId);
        if (sourceIndex === undefined || sourceIndex >= indexById.get(step.id)!) {
          return fail('An argument source must reference an earlier step.');
        }
        if (!guaranteed(binding.source.stepId, step.id)) {
          return fail(
            'An argument source must be guaranteed on every path to the step that uses it.',
          );
        }
        if (binding.source.kind === 'judge_reason' && steps[sourceIndex]?.type !== 'judge') {
          return fail('A judgment-reason source must reference a judgment step.');
        }
        if (
          binding.source.kind === 'result_text' &&
          !(
            (steps[sourceIndex]?.type === 'mcp' &&
              (steps[sourceIndex] as WorkflowMcpStep).mode === 'read') ||
            steps[sourceIndex]?.type === 'agent'
          )
        ) {
          return fail('A result-text source must reference an earlier read or agent step.');
        }
        if (binding.source.kind === 'result_field' && steps[sourceIndex]?.type !== 'mcp') {
          return fail('A result-field source must reference an earlier MCP step.');
        }
      }
    }
    if ((step.type === 'judge' || step.type === 'agent') && step.contextStepId !== null) {
      if (!guaranteed(step.contextStepId, step.id)) {
        return fail('A model context must be guaranteed on every path to the step.');
      }
    }
    if (step.type === 'condition' && !guaranteed(step.sourceStepId, step.id)) {
      return fail('A condition source must be guaranteed on every path to the condition.');
    }
  }

  const judgments = steps.filter((step) => step.type === 'judge').length;
  const agents = steps.filter((step) => step.type === 'agent').length;
  const agentWrites = steps
    .filter((step): step is WorkflowAgentStep => step.type === 'agent')
    .reduce((total, step) => total + step.tools.filter((tool) => tool.mode === 'write').length, 0);
  const writes = mcpSteps.filter((step) => step.mode === 'write').length + agentWrites;
  const calls = mcpSteps.length + judgments + agents;
  if (calls > WORKFLOW_PLAN_LIMITS.calls) {
    return fail(
      `This workflow needs ${calls} broker calls; the shared per-run budget is ${WORKFLOW_PLAN_LIMITS.calls}. Split it into smaller workflows.`,
    );
  }
  if (judgments > WORKFLOW_PLAN_LIMITS.judgments) {
    return fail(
      `This workflow has ${judgments} judgments; the shared per-run budget is ${WORKFLOW_PLAN_LIMITS.judgments}.`,
    );
  }
  if (agents > WORKFLOW_PLAN_LIMITS.agents) {
    return fail(
      `This workflow has ${agents} agent steps; the shared per-run budget is ${WORKFLOW_PLAN_LIMITS.agents}.`,
    );
  }
  if (writes > WORKFLOW_PLAN_LIMITS.writes) {
    return fail(
      `This workflow has ${writes} write steps; the shared per-run budget is ${WORKFLOW_PLAN_LIMITS.writes}.`,
    );
  }

  return {
    ok: true,
    value: {
      version: WORKFLOW_PLAN_VERSION,
      start: value.start,
      steps,
    },
  };
}

/**
 * Build the canonical plan for the supported linear family. The builder selects
 * at most one read tool, one judgment instruction, and at most one write tool;
 * this function chooses the fixed step order and stops.
 */
export function buildWorkflowPlan(input: WorkflowPlanBuildInput): WorkflowPlanValidation {
  if (!isRecord(input)) return fail('The workflow input has an unsupported shape.');
  const instruction = readBoundedText(input.instruction, {
    label: 'the judgment instruction',
    max: WORKFLOW_PLAN_LIMITS.instructionChars,
    allowLineBreaks: true,
  });
  if (!instruction.ok) return instruction;
  if (
    typeof input.modelConnectionId !== 'string' ||
    !CONNECTION_ID_PATTERN.test(input.modelConnectionId)
  ) {
    return fail('Choose a valid model connection.');
  }

  function tool(
    value: WorkflowToolBindingInput | null,
    expected: 'read' | 'write',
  ):
    | {
        ok: true;
        value: WorkflowToolBindingInput | null;
      }
    | { ok: false; message: string } {
    if (value === null) return { ok: true, value: null };
    if (!isRecord(value)) return fail('A tool selection has an unsupported shape.');
    if (typeof value.connectionId !== 'string' || !CONNECTION_ID_PATTERN.test(value.connectionId)) {
      return fail('Select a valid connection for each tool step.');
    }
    if (
      typeof value.toolName !== 'string' ||
      value.toolName.length > WORKFLOW_PLAN_LIMITS.toolNameChars ||
      !TOOL_NAME_PATTERN.test(value.toolName)
    ) {
      return fail('Select a valid tool for each tool step.');
    }
    const args = readArgumentBindings(value.arguments);
    if (!args.ok) return args;
    if (expected === 'read') {
      for (const binding of args.value) {
        if (binding.source.kind === 'judge_reason' || binding.source.kind === 'result_text') {
          return fail('A read step can use only input text or literal arguments.');
        }
      }
    }
    return {
      ok: true,
      value: {
        connectionId: value.connectionId,
        toolName: value.toolName,
        arguments: args.value,
      },
    };
  }

  const read = tool(input.read, 'read');
  if (!read.ok) return read;
  const write = tool(input.write, 'write');
  if (!write.ok) return write;
  if (read.value === null && write.value === null) {
    return fail('Select at least one MCP tool step.');
  }

  const readId = 's0';
  const judgeId = 's1';
  const conditionId = 's2';
  const writeId = 's3';
  const doneId = 's4';
  const skipId = 's5';

  const steps: WorkflowStep[] = [];
  if (read.value) {
    steps.push({
      id: readId,
      type: 'mcp',
      connectionId: read.value.connectionId,
      toolName: read.value.toolName,
      mode: 'read',
      arguments: read.value.arguments,
      next: judgeId,
    });
  }
  steps.push({
    id: judgeId,
    type: 'judge',
    connectionId: input.modelConnectionId,
    instruction: instruction.value,
    contextStepId: read.value ? readId : null,
    next: conditionId,
  });
  steps.push({
    id: conditionId,
    type: 'condition',
    sourceStepId: judgeId,
    path: 'decision',
    equals: true,
    trueNext: write.value ? writeId : doneId,
    falseNext: skipId,
  });
  if (write.value) {
    steps.push({
      id: writeId,
      type: 'mcp',
      connectionId: write.value.connectionId,
      toolName: write.value.toolName,
      mode: 'write',
      arguments: write.value.arguments,
      next: doneId,
    });
  }
  steps.push({
    id: doneId,
    type: 'stop',
    outcome: 'completed',
    reason: write.value ? 'Approved write completed.' : 'Judgment approved without a write.',
  });
  steps.push({
    id: skipId,
    type: 'stop',
    outcome: 'skipped',
    reason: 'Model declined or input was empty.',
  });

  return validateWorkflowPlan({
    version: WORKFLOW_PLAN_VERSION,
    start: read.value ? readId : judgeId,
    steps,
  });
}

/** Stable logical tool name the sandbox sees for one MCP step. */
export function workflowPlanToolName(stepId: string): string {
  return `step.${stepId}`;
}

function canonicalSource(source: WorkflowArgumentSource): unknown {
  if (source.kind === 'input') return { kind: 'input' };
  if (source.kind === 'literal') return { kind: 'literal', value: source.value };
  if (source.kind === 'session_frame') {
    return { kind: source.kind, index: source.index, part: source.part };
  }
  if (source.kind === 'result_field') {
    return { kind: source.kind, stepId: source.stepId, field: source.field };
  }
  return { kind: source.kind, stepId: source.stepId };
}

/**
 * Fixed-key projection. Convex may return document object keys in a different
 * order than the validator constructed them, so approvals must never depend on
 * insertion order.
 */
function canonicalStep(step: WorkflowStep): unknown {
  if (step.type === 'mcp') {
    return {
      id: step.id,
      type: step.type,
      connectionId: step.connectionId,
      toolName: step.toolName,
      mode: step.mode,
      arguments: step.arguments.map((binding) => ({
        name: binding.name,
        source: canonicalSource(binding.source),
      })),
      next: step.next,
    };
  }
  if (step.type === 'judge') {
    return {
      id: step.id,
      type: step.type,
      connectionId: step.connectionId,
      instruction: step.instruction,
      contextStepId: step.contextStepId,
      next: step.next,
    };
  }
  if (step.type === 'agent') {
    return {
      id: step.id,
      type: step.type,
      connectionId: step.connectionId,
      instruction: step.instruction,
      contextStepId: step.contextStepId,
      tools: step.tools.map((tool) => ({
        connectionId: tool.connectionId,
        toolName: tool.toolName,
        mode: tool.mode,
      })),
      next: step.next,
    };
  }
  if (step.type === 'condition') {
    return {
      id: step.id,
      type: step.type,
      sourceStepId: step.sourceStepId,
      path: step.path,
      equals: step.equals,
      trueNext: step.trueNext,
      falseNext: step.falseNext,
    };
  }
  return {
    id: step.id,
    type: step.type,
    outcome: step.outcome,
    reason: step.reason,
  };
}

/** Canonical digest basis for plan approvals and grants. */
export function workflowPlanBasis(plan: WorkflowPlan): string {
  return JSON.stringify({
    version: plan.version,
    start: plan.start,
    steps: plan.steps.map(canonicalStep),
  });
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function workflowPlanDigest(plan: WorkflowPlan): Promise<string> {
  return sha256Hex(workflowPlanBasis(plan));
}

export type WorkflowPlanGrantTool = {
  name: string;
  alias: string;
  readOnly: boolean;
};

export type WorkflowPlanGrant = {
  version: number;
  tools: readonly WorkflowPlanGrantTool[];
};

export type WorkflowPlanGrantInput = {
  runId: string;
  permit: string;
  input: string;
  plan: WorkflowPlan;
  grant: WorkflowPlanGrant;
};

const PLAN_GRANT_DOMAIN = 'highlite-workflow-plan-grant-v1\n';

function canonicalTools(tools: readonly WorkflowPlanGrantTool[]): WorkflowPlanGrantTool[] {
  return tools
    .map(({ name, alias, readOnly }) => ({ name, alias, readOnly }))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

export function workflowPlanGrantBasis(input: WorkflowPlanGrantInput): string {
  return JSON.stringify({
    action: { id: WORKFLOW_PLAN_ACTION.id, version: WORKFLOW_PLAN_ACTION.version },
    plan: JSON.parse(workflowPlanBasis(input.plan)) as unknown,
    input: input.input,
    permit: input.permit,
    runId: input.runId,
    grant: {
      version: input.grant.version,
      tools: canonicalTools(input.grant.tools),
    },
  });
}

async function hmacSha256Hex(key: string, value: string): Promise<string> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    material,
    new TextEncoder().encode(`${PLAN_GRANT_DOMAIN}${value}`),
  );
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

function safeEqualHex(expected: string, actual: string): boolean {
  let difference = expected.length ^ actual.length;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ (actual.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export type WorkflowPlanGrantSignature = {
  digest: string;
  signature: string;
};

export async function signWorkflowPlanGrant(
  key: string,
  input: WorkflowPlanGrantInput,
): Promise<WorkflowPlanGrantSignature> {
  const basis = workflowPlanGrantBasis(input);
  const [digest, signature] = await Promise.all([sha256Hex(basis), hmacSha256Hex(key, basis)]);
  return { digest, signature };
}

export async function workflowPlanGrantMatches(
  key: string,
  input: WorkflowPlanGrantInput,
  digest: string,
  signature: string,
): Promise<boolean> {
  const expected = await signWorkflowPlanGrant(key, input);
  return safeEqualHex(expected.digest, digest) && safeEqualHex(expected.signature, signature);
}

function sourceExpression(source: WorkflowArgumentSource): string {
  switch (source.kind) {
    case 'input':
      return `text.slice(0, ${WORKFLOW_PLAN_LIMITS.toolArgumentChars})`;
    case 'literal':
      return JSON.stringify(source.value);
    case 'judge_reason':
      return `String((results[${JSON.stringify(source.stepId)}] || {}).reason || "").slice(0, ${WORKFLOW_PLAN_LIMITS.judgeReasonChars})`;
    case 'result_text':
      return `String((results[${JSON.stringify(source.stepId)}] || {}).text || "").slice(0, ${WORKFLOW_PLAN_LIMITS.toolArgumentChars})`;
    case 'result_field':
      return `resultField(${JSON.stringify(source.stepId)}, ${JSON.stringify(source.field)})`;
    case 'session_frame':
      if (source.part === 'filename') {
        const filename = `frame-${source.index < 10 ? `0${source.index}` : source.index}.png`;
        return JSON.stringify(filename);
      }
      return JSON.stringify(workflowFrameSentinel(source.index, source.part));
  }
}

function argumentsObject(bindings: WorkflowArgumentBinding[]): string {
  if (bindings.length === 0) return '{}';
  return `{ ${bindings
    .map((binding) => `${JSON.stringify(binding.name)}: ${sourceExpression(binding.source)}`)
    .join(', ')} }`;
}

function contextExpression(stepId: string | null): string {
  if (stepId === null) return '""';
  return `String((results[${JSON.stringify(stepId)}] || {}).text || "").slice(0, ${WORKFLOW_PLAN_LIMITS.resultTextChars})`;
}

/**
 * Deterministic compiler for the approved graph. The source is generated here
 * from the validated plan, never accepted from a request or model output. It
 * is one forward-only state machine with no imports, network access, host
 * reference, or credential.
 */
export function compileWorkflowPlanSource(plan: WorkflowPlan): string {
  const skipped = plan.steps.find(
    (step): step is WorkflowStopStep => step.type === 'stop' && step.outcome === 'skipped',
  );
  const lines: string[] = [];
  lines.push(`const text = typeof input.text === "string" ? input.text : "";`);
  lines.push(
    `if (text.trim().length === 0) return { status: "skipped", reason: ${JSON.stringify(skipped?.reason || 'empty')} };`,
  );
  lines.push(`const results = {};`);
  lines.push(
    `function resultField(stepId, field) { const entry = results[stepId]; const raw = entry && typeof entry.text === "string" ? entry.text : ""; try { const parsed = JSON.parse(raw); if (!parsed || typeof parsed !== "object") return ""; const value = parsed[field]; return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : ""; } catch { return ""; } }`,
  );
  lines.push(`let current = ${JSON.stringify(plan.start)};`);
  lines.push(`let visits = 0;`);
  lines.push(`while (visits <= ${plan.steps.length}) {`);
  lines.push(`  visits += 1;`);
  lines.push(`  let handled = false;`);

  plan.steps.forEach((step, index) => {
    lines.push(`  ${index === 0 ? 'if' : 'else if'} (current === ${JSON.stringify(step.id)}) {`);
    if (step.type === 'stop') {
      lines.push(
        `    return { status: ${JSON.stringify(step.outcome)}, reason: ${JSON.stringify(step.reason)}, stepId: ${JSON.stringify(step.id)} };`,
      );
    } else if (step.type === 'mcp') {
      lines.push(`    const args${index} = ${argumentsObject(step.arguments)};`);
      lines.push(
        `    const result${index} = await tools.step[${JSON.stringify(step.id)}](args${index});`,
      );
      lines.push(
        `    results[${JSON.stringify(step.id)}] = { text: typeof result${index}.text === "string" ? result${index}.text.slice(0, ${WORKFLOW_PLAN_LIMITS.resultTextChars}) : "" };`,
      );
      lines.push(`    current = ${JSON.stringify(step.next)};`);
      lines.push(`    handled = true;`);
    } else if (step.type === 'agent') {
      lines.push(
        `    const agent${index} = await tools.agent.run({ step: ${JSON.stringify(step.id)}, text: text.slice(0, ${WORKFLOW_PLAN_LIMITS.inputChars}), context: ${contextExpression(step.contextStepId)} });`,
      );
      lines.push(
        `    results[${JSON.stringify(step.id)}] = { text: String(agent${index}.text || "").slice(0, ${WORKFLOW_PLAN_LIMITS.judgeReasonChars}) };`,
      );
      lines.push(`    current = ${JSON.stringify(step.next)};`);
      lines.push(`    handled = true;`);
    } else if (step.type === 'judge') {
      lines.push(
        `    const raw${index} = await tools.agent.judge({ step: ${JSON.stringify(step.id)}, text: text.slice(0, ${WORKFLOW_PLAN_LIMITS.inputChars}), context: ${contextExpression(step.contextStepId)} });`,
      );
      lines.push(`    let judged${index};`);
      lines.push(
        `    try { judged${index} = JSON.parse(raw${index}.text); } catch { return { status: "failed", reason: "invalid_judgment", stepId: ${JSON.stringify(step.id)} }; }`,
      );
      lines.push(
        `    if (!judged${index} || typeof judged${index}.decision !== "boolean") return { status: "failed", reason: "invalid_judgment", stepId: ${JSON.stringify(step.id)} };`,
      );
      lines.push(
        `    results[${JSON.stringify(step.id)}] = { decision: judged${index}.decision, reason: String(judged${index}.reason || "").slice(0, ${WORKFLOW_PLAN_LIMITS.judgeReasonChars}) };`,
      );
      lines.push(`    current = ${JSON.stringify(step.next)};`);
      lines.push(`    handled = true;`);
    } else {
      lines.push(`    const source${index} = results[${JSON.stringify(step.sourceStepId)}];`);
      lines.push(
        `    if (source${index} && source${index}.decision === ${step.equals ? 'true' : 'false'}) {`,
      );
      lines.push(`      current = ${JSON.stringify(step.trueNext)};`);
      lines.push(`    } else {`);
      lines.push(`      current = ${JSON.stringify(step.falseNext)};`);
      lines.push(`    }`);
      lines.push(`    handled = true;`);
    }
    lines.push(`  }`);
  });

  lines.push(`  if (!handled) return { status: "failed", reason: "unknown_step" };`);
  lines.push(`}`);
  lines.push(`return { status: "failed", reason: "step_limit" };`);
  return lines.join('\n');
}

/** The exact operator-facing chart for the approved plan. */
export type WorkflowPlanFlowStep = {
  id: string;
  type: WorkflowStep['type'];
  title: string;
  detail: string;
};

export function workflowPlanFlow(
  plan: WorkflowPlan,
  connectionLabels: ReadonlyMap<string, string> = new Map(),
): WorkflowPlanFlowStep[] {
  const label = (id: string) => connectionLabels.get(id) ?? id;
  const titles = new Map(
    plan.steps.map((step) => [
      step.id,
      step.type === 'mcp'
        ? `${step.mode === 'read' ? 'Read' : 'Write'} ${step.toolName}`
        : step.type === 'judge'
          ? 'Tool-free model judgment'
          : step.type === 'agent'
            ? 'Bounded agent action'
            : step.type === 'condition'
              ? `Continue if decision is ${step.equals ? 'true' : 'false'}`
              : step.outcome === 'completed'
                ? 'Stop · completed'
                : 'Stop · skipped',
    ]),
  );
  return plan.steps.map((step) => {
    if (step.type === 'mcp') {
      const args =
        step.arguments.length === 0
          ? 'No arguments.'
          : step.arguments
              .map((binding) => `${binding.name} ← ${sourceLabel(binding.source)}`)
              .join(' · ');
      return {
        id: step.id,
        type: step.type,
        title: `${step.mode === 'read' ? 'Read' : 'Write'} ${step.toolName}`,
        detail: `${label(step.connectionId)}. ${args}`,
      };
    }
    if (step.type === 'judge') {
      return {
        id: step.id,
        type: step.type,
        title: 'Tool-free model judgment',
        detail: `${label(step.connectionId)}. ${step.instruction}`,
      };
    }
    if (step.type === 'agent') {
      const tools = step.tools
        .map((tool) => `${tool.mode} ${label(tool.connectionId)} · ${tool.toolName}`)
        .join(', ');
      return {
        id: step.id,
        type: step.type,
        title: 'Bounded agent action',
        detail: `${label(step.connectionId)}. ${step.instruction} Tools: ${tools}.`,
      };
    }
    if (step.type === 'condition') {
      return {
        id: step.id,
        type: step.type,
        title: `Continue if decision is ${step.equals ? 'true' : 'false'}`,
        detail: `True branch → ${titles.get(step.trueNext) ?? step.trueNext}; false branch → ${titles.get(step.falseNext) ?? step.falseNext}.`,
      };
    }
    return {
      id: step.id,
      type: step.type,
      title: step.outcome === 'completed' ? 'Stop · completed' : 'Stop · skipped',
      detail: step.reason || 'Nothing else runs.',
    };
  });
}

function sourceLabel(source: WorkflowArgumentSource): string {
  if (source.kind === 'input') return 'recording text';
  if (source.kind === 'literal') return `literal ${JSON.stringify(source.value)}`;
  if (source.kind === 'judge_reason') return `reason from ${source.stepId}`;
  if (source.kind === 'result_field') return `field ${source.field} from ${source.stepId}`;
  if (source.kind === 'session_frame') {
    return source.part === 'filename'
      ? `frame ${source.index} filename`
      : `frame ${source.index} ${source.part}`;
  }
  return `text from ${source.stepId}`;
}
