/**
 * Validation for reviewed CodeMode action runs.
 *
 * `POST /actions/run` accepts only an approved action id/version and a
 * read-only, digest-bound tool grant. It never accepts runner source, a model
 * selection, a provider credential, or a write-capable tool.
 *
 * The source code for an action lives in `codemode-actions.ts`; it is resolved
 * on the host from the id/version pair. The sandbox receives only that source,
 * bounded input data, and logical tool metadata.
 */

import { reviewedIssueArgs } from '../../convex/lib/reviewedActionPlan';
import { approvedAction } from './codemode-actions';
import {
  PERMIT_PATTERN,
  RUN_ID_PATTERN,
  hasUnsupportedControlCharacters,
  isPlainRecord,
} from './protocol';
import type {
  CodeModeGrant,
  CodeModeReadRunInput,
  CodeModeRunInput,
  CodeModeSandboxOutcome,
  CodeModeToolGrant,
  CodeModeWriteRunInput,
} from './types';

export const CODEMODE_RUN_PATH = '/actions/run';

/** Single owner of the action runner's bounds. */
export const CODEMODE_LIMITS = {
  runBodyBytes: 65_536,
  inputBytes: 12_000,
  inputKeys: 32,
  inputDepth: 6,
  inputStringChars: 8_000,
  grantTools: 8,
  toolNameChars: 64,
  toolDescriptionChars: 500,
  toolSchemaChars: 8_192,
  grantVersion: 1_000_000,
  actionVersion: 1_000,
  toolCalls: 10,
  timeoutMs: 20_000,
  runTimeoutMs: 45_000,
  cpuMs: 3_000,
  subRequests: 24,
  maxOutputBytes: 8_192,
} as const;

const ACTION_ID_PATTERN = /^[a-z][a-z0-9-]{1,48}$/;
const TOOL_NAME_PATTERN = /^[a-z][A-Za-z0-9]{0,31}(?:\.[a-z][A-Za-z0-9]{0,31}){1,2}$/;
const TOOL_ALIAS_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isBoundedInputValue(value: unknown, depth: number): boolean {
  if (depth > CODEMODE_LIMITS.inputDepth) return false;
  if (value === null) return true;
  const kind = typeof value;
  if (typeof value === 'string') return value.length <= CODEMODE_LIMITS.inputStringChars;
  if (kind === 'number') return Number.isFinite(value);
  if (kind === 'boolean') return true;
  if (kind !== 'object') return false;
  if (Array.isArray(value)) {
    if (value.length > CODEMODE_LIMITS.inputKeys) return false;
    return value.every((entry) => isBoundedInputValue(entry, depth + 1));
  }
  if (!isPlainRecord(value)) return false;
  const record = value;
  const keys = Object.keys(record);
  if (keys.length > CODEMODE_LIMITS.inputKeys) return false;
  for (const key of keys) {
    if (key.length === 0 || key.length > 64 || RESERVED_KEYS.has(key)) return false;
    if (!isBoundedInputValue(record[key], depth + 1)) return false;
  }
  return true;
}

function parseInput(value: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(value) || !isBoundedInputValue(value, 0)) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return null;
  }
  if (new TextEncoder().encode(serialized).byteLength > CODEMODE_LIMITS.inputBytes) return null;
  return value;
}

/** Shared bounded-input check for an action selection or a direct action run. */
export function parseActionInput(value: unknown): Record<string, unknown> | null {
  return parseInput(value);
}

function parseTool(value: unknown): CodeModeToolGrant | null {
  if (!isPlainRecord(value)) return null;
  const { name, alias, description, inputSchema, readOnly } = value;
  if (typeof name !== 'string' || name.length > CODEMODE_LIMITS.toolNameChars) return null;
  if (!TOOL_NAME_PATTERN.test(name)) return null;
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

function parseGrant(value: unknown, mode: 'read' | 'write'): CodeModeGrant | null {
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
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > CODEMODE_LIMITS.grantTools) {
    return null;
  }

  const parsed: CodeModeToolGrant[] = [];
  const names = new Set<string>();
  const aliases = new Set<string>();
  for (const raw of tools) {
    const tool = parseTool(raw);
    if (!tool || names.has(tool.name) || aliases.has(tool.alias)) return null;
    if (mode === 'read' ? tool.readOnly !== true : tool.readOnly !== false) return null;
    names.add(tool.name);
    aliases.add(tool.alias);
    parsed.push(tool);
  }
  return { version, digest, signature, tools: parsed };
}

/**
 * Parse the exact `/actions/run` body. Unknown top-level keys are ignored, as
 * on `/run`; action source, model settings, and unreviewed writes are
 * impossible to express.
 *
 * Read actions keep the original object `input` and read-only grant. The one
 * reviewed write action uses a top-level `destination` plus string `input`
 * (recording text) and a single `readOnly: false` tool grant.
 */
export function parseCodeModeRunInput(value: unknown): CodeModeRunInput | null {
  if (!isPlainRecord(value)) return null;
  const { runId, permit, actionId, actionVersion, input, destination, grant } = value;

  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) return null;
  if (typeof permit !== 'string' || !PERMIT_PATTERN.test(permit)) return null;
  if (typeof actionId !== 'string' || !ACTION_ID_PATTERN.test(actionId)) return null;
  if (
    typeof actionVersion !== 'number' ||
    !Number.isInteger(actionVersion) ||
    actionVersion < 1 ||
    actionVersion > CODEMODE_LIMITS.actionVersion
  ) {
    return null;
  }

  const action = approvedAction(actionId, actionVersion);
  if (!action) return null;

  const parsedGrant = parseGrant(grant, action.mode);
  if (!parsedGrant) return null;

  if (action.mode === 'write') {
    if (typeof destination !== 'string' || typeof input !== 'string') return null;
    if (input.length > CODEMODE_LIMITS.inputStringChars) return null;
    // The host derives title/body from these fields; a blank result is not a
    // valid issue and is rejected before a sandbox is loaded.
    if (reviewedIssueArgs(destination, input) === null) return null;

    const writeTools = action.writeTools ?? [];
    if (action.maxWrites !== 1) return null;
    if (parsedGrant.tools.length !== 1) return null;
    if (!writeTools.includes(parsedGrant.tools[0]!.name)) return null;

    const writeInput: CodeModeWriteRunInput = {
      mode: 'write',
      runId,
      permit,
      actionId,
      actionVersion,
      destination,
      input,
      grant: parsedGrant,
      maxToolCalls: Math.min(CODEMODE_LIMITS.toolCalls, action.maxToolCalls, 1),
    };
    return writeInput;
  }

  const parsedInput = parseInput(input);
  if (!parsedInput) return null;

  // Every granted tool must be one the reviewed read action may use. Read-only
  // is already required by `parseGrant`; this also rejects extra authority.
  if (parsedGrant.tools.some((tool) => !action.readOnlyTools.includes(tool.name))) return null;

  const readInput: CodeModeReadRunInput = {
    mode: 'read',
    runId,
    permit,
    actionId,
    actionVersion,
    input: parsedInput,
    grant: parsedGrant,
    maxToolCalls: Math.min(CODEMODE_LIMITS.toolCalls, action.maxToolCalls),
  };
  return readInput;
}

type GrantAuthority = {
  version: number;
  tools: ReadonlyArray<{ name: string; alias: string }>;
};

/**
 * Canonical grant basis for the digest. Only authority-bearing fields are
 * included: the grant version and each logical name/alias pair, sorted by
 * logical name. Descriptions and schemas are presentation metadata and may be
 * re-ordered by an MCP server without changing what the script may call.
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
 * The Convex action holder computes this; the executor verifies it before
 * loading a sandbox. It is an authentication tag, not a substitute for the
 * Convex broker's own live grant and read-only checks.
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

/** Accept only the sandbox's small, closed outcome shape. */
export function parseCodeModeOutcome(value: unknown): CodeModeSandboxOutcome | null {
  if (!isPlainRecord(value)) return null;
  const { ok, kind, uncertain, toolCalls } = value;
  if (
    typeof toolCalls !== 'number' ||
    !Number.isInteger(toolCalls) ||
    toolCalls < 0 ||
    toolCalls > CODEMODE_LIMITS.toolCalls
  ) {
    return null;
  }
  if (ok === true) return { ok: true, toolCalls };
  if (ok !== false) return null;
  if (kind !== 'script' && kind !== 'tool' && kind !== 'limit' && kind !== 'host') return null;
  if (typeof uncertain !== 'boolean') return null;
  return { ok: false, kind, uncertain, toolCalls };
}
