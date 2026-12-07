/**
 * Strict, local-only action selection.
 *
 * The automatic path asks a model to choose an automation prompt. This
 * prototype instead allows one model call to choose a **reviewed** action by
 * id and version, plus bounded input data. The output is untrusted JSON: the
 * parser rejects unknown keys, unknown actions, wrong versions, invented tools,
 * source/code, grant material, or unbounded input. It cannot create a tool or a
 * runner; it can only select an action already in `codemode-actions.ts`.
 *
 * This module is used by the local synthetic demo and tests. It is not a
 * production model call, an API route, or an action-generation surface.
 */

import { approvedAction } from './codemode-actions';
import { parseActionInput } from './codemode-protocol';
import { isPlainRecord } from './protocol';

export type ActionSelection = {
  actionId: string;
  actionVersion: number;
  input: Record<string, unknown>;
};

export const ACTION_SELECTION_LIMITS = {
  bytes: 2_048,
  keys: 3,
} as const;

const SELECTION_KEYS = new Set(['actionId', 'actionVersion', 'input']);
const ACTION_ID_PATTERN = /^[a-z][a-z0-9-]{1,48}$/;
const ACTION_VERSION_MAX = 1_000;

function parseObject(value: unknown): ActionSelection | null {
  if (!isPlainRecord(value)) return null;

  const keys = Object.keys(value);
  if (keys.length !== ACTION_SELECTION_LIMITS.keys) return null;
  if (keys.some((key) => !SELECTION_KEYS.has(key))) return null;

  const { actionId, actionVersion, input } = value;
  if (typeof actionId !== 'string' || !ACTION_ID_PATTERN.test(actionId)) return null;
  if (
    typeof actionVersion !== 'number' ||
    !Number.isInteger(actionVersion) ||
    actionVersion < 1 ||
    actionVersion > ACTION_VERSION_MAX
  ) {
    return null;
  }
  const action = approvedAction(actionId, actionVersion);
  if (!action || action.mode !== 'read') return null;

  const parsedInput = parseActionInput(input);
  if (!parsedInput) return null;

  return { actionId, actionVersion, input: parsedInput };
}

/**
 * Parse a single model-style selection. Accepts the raw JSON text (the usual
 * case) or an already-parsed value, and returns only the three approved fields.
 * Any `tools`, `source`, `code`, `grant`, `model`, or other extra field makes
 * the whole selection invalid.
 */
export function parseActionSelection(value: unknown): ActionSelection | null {
  if (typeof value === 'string') {
    if (new TextEncoder().encode(value).byteLength > ACTION_SELECTION_LIMITS.bytes) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
    return parseObject(parsed);
  }
  return parseObject(value);
}
