/**
 * Bounded, safe result metadata for one automation run.
 *
 * This never contains tool arguments/results, judge text, or raw provider
 * bodies. `reason` is only the authored plan stop reason, and `stepId` names a
 * plan step. The executor and Convex action both normalize through this module.
 */

export const AUTOMATION_RUN_OUTCOME_CODES = [
  'stop',
  'empty_input',
  'invalid_judgment',
  'unknown_step',
  'step_limit',
  'tool_failed',
  'tool_uncertain',
  'judge_failed',
  'agent_failed',
  'limit_exceeded',
  'script_error',
  'host_error',
  'executor_timeout',
  'executor_unavailable',
  'compile_failed',
  'recording_unavailable',
  'connection_unavailable',
  'plan_unavailable',
  'inactive',
  'interrupted',
  'invalid_outcome',
  'execution_failed',
] as const;

export type AutomationRunOutcomeCode = (typeof AUTOMATION_RUN_OUTCOME_CODES)[number];

export type AutomationRunOutcome = {
  code: AutomationRunOutcomeCode;
  reason?: string;
  stepId?: string;
};

export const AUTOMATION_RUN_REASON_MAX = 300;
const STEP_ID_PATTERN = /^[a-z][a-z0-9]{0,31}$/;
const OUTCOME_CODES = new Set<string>(AUTOMATION_RUN_OUTCOME_CODES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnsupportedControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isAutomationRunOutcomeCode(value: unknown): value is AutomationRunOutcomeCode {
  return typeof value === 'string' && OUTCOME_CODES.has(value);
}

export function isAutomationStepId(value: unknown): value is string {
  return typeof value === 'string' && STEP_ID_PATTERN.test(value);
}

export function normalizeAutomationRunOutcome(value: unknown): AutomationRunOutcome | null {
  if (!isRecord(value) || !isAutomationRunOutcomeCode(value.code)) return null;
  let reason: string | undefined;
  if (value.reason !== undefined) {
    if (typeof value.reason !== 'string') return null;
    const trimmed = value.reason.trim();
    if (trimmed.length > AUTOMATION_RUN_REASON_MAX || hasUnsupportedControlCharacters(trimmed)) {
      return null;
    }
    if (trimmed.length > 0) reason = trimmed;
  }
  let stepId: string | undefined;
  if (value.stepId !== undefined) {
    if (!isAutomationStepId(value.stepId)) return null;
    stepId = value.stepId;
  }
  return {
    code: value.code,
    ...(reason === undefined ? {} : { reason }),
    ...(stepId === undefined ? {} : { stepId }),
  };
}
