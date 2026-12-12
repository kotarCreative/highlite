/**
 * Framing and validation for the isolated automation executor.
 *
 * Everything crossing `POST /run` is validated here before the loader is
 * touched. The child receives only the model selection, prompt, bounded
 * recording text, and reviewed tool descriptions. It never receives the
 * executor key, the broker URL, a run permit, or provider credentials.
 */

import type { AutomationTool, ProviderId, RunInput, RunStatus } from './types';

/** Fixed broker path shared with `convex/automations/automationExecutor.ts`. */
export const AUTOMATION_BROKER_PATH = '/api/session-automation/broker';

const EXECUTOR_KEY_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const PERMIT_PATTERN = /^[\x21-\x7E]{16,256}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const PROVIDERS = new Set<ProviderId>(['openai', 'anthropic']);
const RUN_STATUSES = new Set<RunStatus>(['done', 'failed', 'uncertain', 'stopped']);
const FORBIDDEN_CONFIG_KEY =
  /^(?:api[-_]?key|secret|token|password|authorization|ciphertext|iv|key ?version)$/i;
const STRIPPED_MODEL_KEYS = new Set([
  'runid',
  'permit',
  'authorization',
  'headers',
  'cookie',
  'x-api-key',
  'api-key',
  'anthropic-version',
  'openai-organization',
]);

/**
 * Single owner of the executor's bounds. The model module enforces its own
 * copy of the prompt/tool rules; these are the transport ceilings that stop a
 * malformed or oversized request before it can create an isolate.
 */
export const LIMITS = {
  runBodyBytes: 524_288,
  brokerRequestBytes: 1_048_576,
  brokerModelResponseBytes: 196_608,
  brokerToolResponseBytes: 65_536,
  brokerLiveResponseBytes: 4_096,
  promptChars: 8_000,
  recordingChars: 12_000,
  tools: 20,
  toolNameChars: 64,
  toolDescriptionChars: 2_000,
  toolSchemaChars: 16_384,
  toolOutputChars: 8_000,
  configKeys: 16,
  configKeyChars: 64,
  configValueChars: 2_048,
  modelBodyBytes: 524_288,
  brokerTimeoutMs: 35_000,
  runTimeoutMs: 150_000,
  sandboxCpuMs: 2_000,
  sandboxSubRequests: 24,
} as const;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isPlainRecord(value) && Object.values(value).every((entry) => typeof entry === 'string');
}

export function hasUnsupportedControlCharacters(value: string, allowLineBreaks: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (allowLineBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseModel(value: unknown): RunInput['model'] | null {
  if (!isPlainRecord(value)) return null;
  const providerId = value.providerId;
  const config = value.config;
  if (typeof providerId !== 'string' || !PROVIDERS.has(providerId as ProviderId)) return null;
  if (!isStringRecord(config)) return null;

  const entries = Object.entries(config);
  if (entries.length > LIMITS.configKeys) return null;
  for (const [key, entry] of entries) {
    if (
      key.length === 0 ||
      key.length > LIMITS.configKeyChars ||
      FORBIDDEN_CONFIG_KEY.test(key) ||
      entry.length > LIMITS.configValueChars ||
      hasUnsupportedControlCharacters(entry, false)
    ) {
      return null;
    }
  }

  return { providerId: providerId as ProviderId, config: { ...config } };
}

function parseTools(value: unknown): AutomationTool[] | null {
  if (!Array.isArray(value) || value.length > LIMITS.tools) return null;

  const tools: AutomationTool[] = [];
  const names = new Set<string>();

  for (const raw of value) {
    if (!isPlainRecord(raw)) return null;
    const { name, description, inputSchema } = raw;
    if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name) || names.has(name)) return null;
    if (typeof description !== 'string') return null;

    const trimmedDescription = description.trim();
    if (
      trimmedDescription.length === 0 ||
      trimmedDescription.length > LIMITS.toolDescriptionChars ||
      hasUnsupportedControlCharacters(trimmedDescription, true)
    ) {
      return null;
    }
    if (!isPlainRecord(inputSchema)) return null;

    let serialized: string;
    try {
      serialized = JSON.stringify(inputSchema);
    } catch {
      return null;
    }
    if (serialized.length === 0 || serialized.length > LIMITS.toolSchemaChars) return null;

    names.add(name);
    tools.push({ name, description: trimmedDescription, inputSchema });
  }

  return tools;
}

/** Accept exactly the documented `POST /run` body; ignore unknown top-level keys. */
export function parseRunInput(value: unknown): RunInput | null {
  if (!isPlainRecord(value)) return null;

  const { runId, permit, model, prompt, recordingText, tools } = value;

  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) return null;
  if (typeof permit !== 'string' || !PERMIT_PATTERN.test(permit)) return null;

  const parsedModel = parseModel(model);
  if (!parsedModel) return null;

  if (typeof prompt !== 'string') return null;
  const trimmedPrompt = prompt.trim();
  if (
    trimmedPrompt.length === 0 ||
    trimmedPrompt.length > LIMITS.promptChars ||
    hasUnsupportedControlCharacters(trimmedPrompt, true)
  ) {
    return null;
  }

  if (typeof recordingText !== 'string' || recordingText.length > LIMITS.recordingChars) {
    return null;
  }

  const parsedTools = parseTools(tools);
  if (!parsedTools) return null;

  return {
    runId,
    permit,
    model: parsedModel,
    prompt: trimmedPrompt,
    recordingText,
    tools: parsedTools,
  };
}

/**
 * Accept only the exact operator Convex broker endpoint: HTTPS (or loopback
 * HTTP for local tests), no credentials, query, fragment, trailing slash, or
 * alternate path.
 */
export function normalizeBrokerUrl(raw: string | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2_048) return null;
  try {
    const url = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      url.pathname !== AUTOMATION_BROKER_PATH
    ) {
      return null;
    }
    return `${url.origin}${AUTOMATION_BROKER_PATH}`;
  } catch {
    return null;
  }
}

export function isConfiguredExecutorKey(key: string | undefined): key is string {
  return typeof key === 'string' && EXECUTOR_KEY_PATTERN.test(key);
}

async function digest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Compare the bearer header without leaking length or prefix timing. */
export async function authorized(authorization: string | null, key: string): Promise<boolean> {
  if (
    typeof authorization !== 'string' ||
    authorization.length === 0 ||
    authorization.length > 140
  ) {
    return false;
  }
  const [actual, expected] = await Promise.all([digest(authorization), digest(`Bearer ${key}`)]);
  let difference = actual.length ^ expected.length;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return difference === 0;
}

async function readBounded(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string | null> {
  if (stream === null) return '';
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return null;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The reader is already closed or cancelled.
    }
  }
}

export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  const text = await readBounded(request.body, maxBytes);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function readBoundedText(message: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(message.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await message.body?.cancel().catch(() => undefined);
    return null;
  }
  return readBounded(message.body, maxBytes);
}

/**
 * Remove capability and provider-SDK header material the child must never
 * contribute. The broker adds its own credentials; the child only supplies a
 * provider request body.
 */
export function sanitizeModelBody(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value)) return null;

  const body: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (STRIPPED_MODEL_KEYS.has(key.toLowerCase())) continue;
    body[key] = entry;
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(body);
  } catch {
    return null;
  }
  if (
    serialized.length === 0 ||
    new TextEncoder().encode(serialized).byteLength > LIMITS.modelBodyBytes
  ) {
    return null;
  }
  return body;
}

export function toRunStatus(value: unknown): RunStatus {
  return typeof value === 'string' && RUN_STATUSES.has(value as RunStatus)
    ? (value as RunStatus)
    : 'uncertain';
}
