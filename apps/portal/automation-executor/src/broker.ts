/**
 * Credential-free broker bridge.
 *
 * The sandbox can only reach the three capability methods below. Each one
 * posts the fixed broker envelope to the operator's exact Convex broker URL
 * with the executor key taken from the host environment. The child never sees
 * the key, the URL, the run id, or the permit.
 *
 * Failures are converted conservatively:
 * - a model request that cannot be completed yields no provider response, so
 *   the model session stops safely;
 * - a tool request that cannot be completed is `uncertain`, because the tool
 *   may already have run before the failure;
 * - a liveness check that cannot be answered is `false`, so the session stops.
 */

import {
  LIMITS,
  isPlainRecord,
  isConfiguredExecutorKey,
  normalizeBrokerUrl,
  readBoundedText,
} from './protocol';
import type {
  AgentResult,
  BrokerProps,
  ExecutorEnv,
  JudgeResult,
  LiveResult,
  ModelBindingResult,
  ToolResult,
} from './types';

type BrokerEnvelope =
  | { op: 'model'; input: Record<string, unknown> }
  | { op: 'judge'; input: Record<string, unknown> }
  | { op: 'agent'; input: Record<string, unknown> }
  | { op: 'tool'; name: string; args: Record<string, unknown> }
  | { op: 'live' };

type BrokerResponse = { ok: true; text: string } | { ok: false };

/** Logical plan tool names (`step.s0`) as well as legacy MCP aliases. */
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Send one bounded request to the fixed broker. Redirects are rejected, the
 * body and response are capped, and any transport or status failure returns a
 * generic failure with no upstream details.
 */
export async function brokerPost(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: BrokerProps,
  envelope: BrokerEnvelope,
  maxResponseBytes: number,
): Promise<BrokerResponse> {
  const key = env.HIGHLITE_AUTOMATION_EXECUTOR_KEY;
  const url = normalizeBrokerUrl(env.HIGHLITE_AUTOMATION_BROKER_URL);
  if (!isConfiguredExecutorKey(key) || url === null) return { ok: false };

  let payload: string;
  try {
    payload = JSON.stringify({ runId: props.runId, permit: props.permit, ...envelope });
  } catch {
    return { ok: false };
  }
  if (new TextEncoder().encode(payload).byteLength > LIMITS.brokerRequestBytes)
    return { ok: false };

  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
      },
      body: payload,
      signal: AbortSignal.timeout(LIMITS.brokerTimeoutMs),
    });

    // Workers rejects `redirect: 'error'`; `manual` plus an explicit 3xx check
    // keeps the no-redirect contract in both the local runtime and the edge.
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false };
    }

    const text = await readBoundedText(response, maxResponseBytes);
    return text === null ? { ok: false } : { ok: true, text };
  } catch {
    return { ok: false };
  }
}

function parseProviderResponse(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return isPlainRecord(parsed) ? text : null;
  } catch {
    return null;
  }
}

export async function modelFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: BrokerProps,
  input: Record<string, unknown>,
): Promise<ModelBindingResult> {
  const response = await brokerPost(
    env,
    props,
    { op: 'model', input },
    LIMITS.brokerModelResponseBytes,
  );
  if (!response.ok) return { ok: false };
  const body = parseProviderResponse(response.text);
  return body === null ? { ok: false } : { ok: true, status: 200, body };
}

export async function judgeFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: BrokerProps,
  input: { stepId?: string; instruction: string; text: string; context: string },
): Promise<JudgeResult> {
  const response = await brokerPost(
    env,
    props,
    { op: 'judge', input },
    LIMITS.brokerModelResponseBytes,
  );
  if (!response.ok) return { ok: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text) as unknown;
  } catch {
    return { ok: false };
  }
  if (!isPlainRecord(parsed) || parsed.ok !== true) return { ok: false };
  const decision = isPlainRecord(parsed.decision) ? parsed.decision : null;
  if (
    !decision ||
    typeof decision.decision !== 'boolean' ||
    typeof decision.reason !== 'string' ||
    decision.reason.length > 8_000
  )
    return { ok: false };
  return { ok: true, decision: { decision: decision.decision, reason: decision.reason } };
}

export async function agentFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: BrokerProps,
  input: { stepId?: string; text: string; context: string },
): Promise<AgentResult> {
  const response = await brokerPost(
    env,
    props,
    { op: 'agent', input },
    LIMITS.brokerModelResponseBytes,
  );
  if (!response.ok) return { ok: false, uncertain: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text) as unknown;
  } catch {
    return { ok: false, uncertain: false };
  }
  if (!isPlainRecord(parsed)) return { ok: false, uncertain: false };
  if (parsed.ok === true) {
    if (typeof parsed.text !== 'string' || parsed.text.length > 8_000) {
      return { ok: false, uncertain: false };
    }
    return { ok: true, text: parsed.text };
  }
  if (parsed.ok === false) return { ok: false, uncertain: parsed.uncertain !== false };
  return { ok: false, uncertain: false };
}

function parseToolResult(value: unknown): ToolResult | null {
  if (!isPlainRecord(value)) return null;
  if (value.ok === true) {
    if (typeof value.text !== 'string' || value.text.length > LIMITS.toolOutputChars) return null;
    return { ok: true, text: value.text };
  }
  if (value.ok === false) {
    // Only an explicit `uncertain: false` reports a clean, side-effect-free
    // failure. Anything else stays conservative.
    return { ok: false, uncertain: value.uncertain !== false };
  }
  return null;
}

export async function toolFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: BrokerProps,
  name: unknown,
  args: unknown,
): Promise<ToolResult> {
  if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name) || !isPlainRecord(args)) {
    return { ok: false, uncertain: false };
  }

  const response = await brokerPost(
    env,
    props,
    { op: 'tool', name, args },
    LIMITS.brokerToolResponseBytes,
  );
  if (!response.ok) return { ok: false, uncertain: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text) as unknown;
  } catch {
    return { ok: false, uncertain: true };
  }

  return parseToolResult(parsed) ?? { ok: false, uncertain: true };
}

export async function liveFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: BrokerProps,
): Promise<LiveResult> {
  const response = await brokerPost(env, props, { op: 'live' }, LIMITS.brokerLiveResponseBytes);
  if (!response.ok) return { ok: false };

  try {
    const parsed = JSON.parse(response.text) as unknown;
    return isPlainRecord(parsed) && typeof parsed.ok === 'boolean'
      ? { ok: parsed.ok }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}
