/**
 * Validation for generic workflow-plan action runs.
 *
 * `POST /actions/run` accepts only the canonical `workflow-plan` action, a
 * validated versioned plan, and a digest-bound tool grant. It never accepts
 * runner source, a model selection, a provider credential, or arbitrary tool
 * authority. The source is compiled on the host from the validated plan.
 */

import {
  WORKFLOW_PLAN_ACTION,
  validateWorkflowPlan,
  workflowPlanToolName,
} from '../../convex/automations/workflowPlan';
import type { WorkflowPlan } from '../../convex/automations/workflowPlan';
import {
  PERMIT_PATTERN,
  RUN_ID_PATTERN,
  hasUnsupportedControlCharacters,
  isPlainRecord,
} from './protocol';
import type {
  CodeModeGrant,
  CodeModeSandboxOutcome,
  CodeModeToolGrant,
  WorkflowPlanRunInput,
  WorkflowPlanStatus,
} from './types';

export const CODEMODE_RUN_PATH = '/actions/run';

/** Single owner of the action runner's bounds. */
export const CODEMODE_LIMITS = {
  runBodyBytes: 524_288,
  inputBytes: 12_000,
  inputStringChars: 12_000,
  grantTools: 32,
  toolNameChars: 64,
  toolDescriptionChars: 500,
  toolSchemaChars: 8_192,
  grantVersion: 1_000_000,
  actionVersion: 1_000,
  toolCalls: 24,
  timeoutMs: 45_000,
  runTimeoutMs: 60_000,
  cpuMs: 5_000,
  subRequests: 24,
  maxOutputBytes: 8_192,
} as const;

const TOOL_ALIAS_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const LOGICAL_TOOL_PATTERN = /^step\.[a-z][a-z0-9]{0,31}$/;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isBoundedInputValue(value: unknown, depth: number): boolean {
  if (depth > 6) return false;
  if (value === null) return true;
  const kind = typeof value;
  if (kind === 'string') return (value as string).length <= CODEMODE_LIMITS.inputStringChars;
  if (kind === 'number') return Number.isFinite(value);
  if (kind === 'boolean') return true;
  if (kind !== 'object') return false;
  if (Array.isArray(value)) {
    if (value.length > 32) return false;
    return value.every((entry) => isBoundedInputValue(entry, depth + 1));
  }
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length > 32) return false;
  for (const key of keys) {
    if (key.length === 0 || key.length > 64 || RESERVED_KEYS.has(key)) return false;
    if (!isBoundedInputValue(value[key], depth + 1)) return false;
  }
  return true;
}

function parseTool(value: unknown): CodeModeToolGrant | null {
  if (!isPlainRecord(value)) return null;
  const { name, alias, description, inputSchema, readOnly } = value;
  if (typeof name !== 'string' || !LOGICAL_TOOL_PATTERN.test(name)) return null;
  if (typeof alias !== 'string' || !TOOL_ALIAS_PATTERN.test(alias)) return null;
  if (typeof readOnly !== 'boolean') return null;
  if (typeof description !== 'string') return null;

  const trimmedDescription = description.trim();
  if (
    trimmedDescription.length === 0 ||
    trimmedDescription.length > CODEMODE_LIMITS.toolDescriptionChars ||
    hasUnsupportedControlCharacters(trimmedDescription, true)
  ) {
    return null;
  }
  if (!isPlainRecord(inputSchema)) return null;

  let serializedSchema: string;
  try {
    serializedSchema = JSON.stringify(inputSchema);
  } catch {
    return null;
  }
  if (
    serializedSchema.length === 0 ||
    new TextEncoder().encode(serializedSchema).byteLength > CODEMODE_LIMITS.toolSchemaChars
  ) {
    return null;
  }

  return {
    name,
    alias,
    description: trimmedDescription,
    inputSchema,
    readOnly,
  };
}

function parseGrant(value: unknown): CodeModeGrant | null {
  if (!isPlainRecord(value)) return null;
  const { version, digest, signature, tools } = value;
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > CODEMODE_LIMITS.grantVersion
  ) {
    return null;
  }
  if (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) return null;
  if (typeof signature !== 'string' || !DIGEST_PATTERN.test(signature)) return null;
  // An agent-only or judge-only plan has no MCP steps, so its signed grant
  // legitimately carries zero tool entries.
  if (!Array.isArray(tools) || tools.length > CODEMODE_LIMITS.grantTools) {
    return null;
  }

  const parsed: CodeModeToolGrant[] = [];
  const names = new Set<string>();
  for (const raw of tools) {
    const tool = parseTool(raw);
    if (!tool || names.has(tool.name)) return null;
    names.add(tool.name);
    parsed.push(tool);
  }
  return { version, digest, signature, tools: parsed };
}

/**
 * Parse the exact `/actions/run` body. Tool authority must match the plan's MCP
 * steps one-for-one: read steps get read-only grants, write steps get write
 * grants, and no extra or missing tool is accepted.
 */
export function parseCodeModeRunInput(value: unknown): WorkflowPlanRunInput | null {
  if (!isPlainRecord(value)) return null;
  const { runId, permit, mode, actionId, actionVersion, input, plan, grant } = value;

  if (mode !== 'plan') return null;
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) return null;
  if (typeof permit !== 'string' || !PERMIT_PATTERN.test(permit)) return null;
  if (actionId !== WORKFLOW_PLAN_ACTION.id || actionVersion !== WORKFLOW_PLAN_ACTION.version) {
    return null;
  }
  if (typeof input !== 'string' || input.length > CODEMODE_LIMITS.inputStringChars) return null;
  if (!isBoundedInputValue(plan, 0)) return null;
  const validated = validateWorkflowPlan(plan);
  if (!validated.ok) return null;
  const parsedPlan: WorkflowPlan = validated.value;
  const parsedGrant = parseGrant(grant);
  if (!parsedGrant) return null;

  const mcpSteps = parsedPlan.steps.filter((step) => step.type === 'mcp');
  if (parsedGrant.tools.length !== mcpSteps.length) return null;
  for (const step of mcpSteps) {
    const logical = workflowPlanToolName(step.id);
    const tool = parsedGrant.tools.find((entry) => entry.name === logical);
    if (!tool) return null;
    if (step.mode === 'read' ? tool.readOnly !== true : tool.readOnly !== false) return null;
  }

  const modelStepCount = parsedPlan.steps.filter(
    (step) => step.type === 'judge' || step.type === 'agent',
  ).length;
  return {
    mode: 'plan',
    runId,
    permit,
    actionId,
    actionVersion,
    input,
    plan: parsedPlan,
    grant: parsedGrant,
    maxToolCalls: Math.min(CODEMODE_LIMITS.toolCalls, mcpSteps.length + modelStepCount),
  };
}

type GrantAuthority = {
  version: number;
  tools: ReadonlyArray<{ name: string; alias: string }>;
};

/**
 * Canonical grant basis for the digest. Only authority-bearing fields are
 * included: the grant version and each logical name/alias pair, sorted by
 * logical name.
 */
export function codemodeGrantBasis(grant: GrantAuthority): string {
  const tools = grant.tools
    .map(({ name, alias }) => ({ name, alias }))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return JSON.stringify({ version: grant.version, tools });
}

async function digest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function codemodeGrantDigest(grant: GrantAuthority): Promise<string> {
  return digest(codemodeGrantBasis(grant));
}

export async function codemodeGrantDigestMatches(grant: CodeModeGrant): Promise<boolean> {
  return (await codemodeGrantDigest(grant)) === grant.digest;
}

const GRANT_SIGNATURE_DOMAIN = 'highlite-codemode-grant-v1\n';

/**
 * HMAC-SHA256 over the canonical grant authority with the shared executor key.
 * The plan's own grant signature is verified separately by
 * `workflowPlanGrantMatches`; this helper remains for the authority digest.
 */
export async function codemodeGrantSignature(grant: GrantAuthority, key: string): Promise<string> {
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
    new TextEncoder().encode(`${GRANT_SIGNATURE_DOMAIN}${codemodeGrantBasis(grant)}`),
  );
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

export async function codemodeGrantSignatureMatches(
  grant: CodeModeGrant,
  key: string,
): Promise<boolean> {
  const expected = await codemodeGrantSignature(grant, key);
  let difference = expected.length ^ grant.signature.length;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ grant.signature.charCodeAt(index);
  }
  return difference === 0;
}

const PLAN_STATUSES = new Set<WorkflowPlanStatus>([
  'completed',
  'skipped',
  'failed',
  'uncertain',
  'stopped',
]);
const STEP_ID_PATTERN = /^[a-z][a-z0-9]{0,31}$/;
const OUTCOME_REASON_MAX = 300;

/** Accept only the sandbox's small, closed outcome shape. */
export function parseCodeModeOutcome(value: unknown): CodeModeSandboxOutcome | null {
  if (!isPlainRecord(value)) return null;
  const { ok, kind, uncertain, toolCalls, status, reason, stepId, operation } = value;
  if (
    typeof toolCalls !== 'number' ||
    !Number.isInteger(toolCalls) ||
    toolCalls < 0 ||
    toolCalls > CODEMODE_LIMITS.toolCalls
  ) {
    return null;
  }
  if (
    reason !== undefined &&
    (typeof reason !== 'string' ||
      reason.length === 0 ||
      reason.length > OUTCOME_REASON_MAX ||
      hasUnsupportedControlCharacters(reason, false))
  ) {
    return null;
  }
  if (stepId !== undefined && (typeof stepId !== 'string' || !STEP_ID_PATTERN.test(stepId))) {
    return null;
  }
  if (
    operation !== undefined &&
    operation !== 'tool' &&
    operation !== 'judge' &&
    operation !== 'agent'
  )
    return null;
  if (ok === true) {
    if (
      status !== undefined &&
      (typeof status !== 'string' || !PLAN_STATUSES.has(status as WorkflowPlanStatus))
    )
      return null;
    return {
      ok: true,
      toolCalls,
      ...(status === undefined ? {} : { status: status as WorkflowPlanStatus }),
      ...(reason === undefined ? {} : { reason }),
      ...(stepId === undefined ? {} : { stepId }),
    };
  }
  if (ok !== false) return null;
  if (kind !== 'script' && kind !== 'tool' && kind !== 'limit' && kind !== 'host') return null;
  if (typeof uncertain !== 'boolean') return null;
  return {
    ok: false,
    kind,
    uncertain,
    toolCalls,
    ...(operation === undefined ? {} : { operation }),
    ...(stepId === undefined ? {} : { stepId }),
  };
}
