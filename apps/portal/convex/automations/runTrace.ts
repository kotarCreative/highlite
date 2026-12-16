/**
 * Bounded, per-run execution trace metadata for the authenticated run detail
 * view. Entries expire with the run/capture and are never logged or copied to
 * another store.
 *
 * Only normalized MCP result text and judge decision/reason are stored. Tool
 * arguments, judge prompts/context, raw provider bodies, and credentials are
 * excluded.
 */

export const AUTOMATION_RUN_TRACE_MAX = 24;
export const AUTOMATION_RUN_TRACE_TEXT_MAX = 4_000;
export const AUTOMATION_RUN_TRACE_REASON_MAX = 8_000;
const STEP_ID_PATTERN = /^[a-z][a-z0-9]{0,31}$/;

export type AutomationRunTraceStatus = 'ok' | 'failed' | 'uncertain';

export type AutomationRunTraceEntry =
  | {
      kind: 'tool';
      stepId: string;
      status: AutomationRunTraceStatus;
      text?: string;
      truncated?: boolean;
    }
  | {
      kind: 'agent';
      stepId: string;
      status: AutomationRunTraceStatus;
      text?: string;
      truncated?: boolean;
    }
  | {
      kind: 'judge';
      stepId: string;
      status: AutomationRunTraceStatus;
      decision?: boolean;
      reason?: string;
      truncated?: boolean;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTraceStatus(value: unknown): value is AutomationRunTraceStatus {
  return value === 'ok' || value === 'failed' || value === 'uncertain';
}

function isStepId(value: unknown): value is string {
  return typeof value === 'string' && STEP_ID_PATTERN.test(value);
}

function cleanText(value: unknown, max: number): { text: string; truncated: boolean } | null {
  if (typeof value !== 'string') return null;
  let cleaned = '';
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (
      character === '\n' ||
      character === '\r' ||
      character === '\t' ||
      (code >= 0x20 && code !== 0x7f)
    ) {
      cleaned += character;
    }
  }
  cleaned = cleaned.trim();
  if (cleaned.length === 0) return { text: '', truncated: false };
  return {
    text: cleaned.slice(0, max),
    truncated: cleaned.length > max,
  };
}

export function normalizeAutomationRunTraceEntry(value: unknown): AutomationRunTraceEntry | null {
  if (!isRecord(value) || !isStepId(value.stepId) || !isTraceStatus(value.status)) return null;
  if (value.kind === 'tool' || value.kind === 'agent') {
    let text: string | undefined;
    let truncated = false;
    if (value.text !== undefined) {
      const cleaned = cleanText(value.text, AUTOMATION_RUN_TRACE_TEXT_MAX);
      if (cleaned === null) return null;
      if (cleaned.text.length > 0) {
        text = cleaned.text;
        truncated = cleaned.truncated;
      }
    }
    return {
      kind: value.kind,
      stepId: value.stepId,
      status: value.status,
      ...(text === undefined ? {} : { text }),
      ...(truncated ? { truncated: true } : {}),
    };
  }
  if (value.kind === 'judge') {
    if (value.status === 'ok') {
      if (typeof value.decision !== 'boolean') return null;
      if (typeof value.reason !== 'string') return null;
      const cleaned = cleanText(value.reason, AUTOMATION_RUN_TRACE_REASON_MAX);
      if (cleaned === null) return null;
      return {
        kind: 'judge',
        stepId: value.stepId,
        status: 'ok',
        decision: value.decision,
        ...(cleaned.text.length > 0 ? { reason: cleaned.text } : {}),
        ...(cleaned.truncated ? { truncated: true } : {}),
      };
    }
    return { kind: 'judge', stepId: value.stepId, status: value.status };
  }
  return null;
}

export function normalizeAutomationRunTrace(value: unknown): AutomationRunTraceEntry[] | null {
  if (!Array.isArray(value) || value.length > AUTOMATION_RUN_TRACE_MAX) return null;
  const trace: AutomationRunTraceEntry[] = [];
  for (const raw of value) {
    const normalized = normalizeAutomationRunTraceEntry(raw);
    if (!normalized) return null;
    trace.push(normalized);
  }
  return trace;
}
