/**
 * Remote MCP servers and their Streamable HTTP transport.
 *
 * The deployment operator owns `HIGHLITE_MCP_SERVERS`: a JSON array of
 * `{ id, label, url, tools: [{ name, mode }] }` entries. Only those exact
 * HTTPS origin+path endpoints are ever contacted. A client cannot supply a
 * server URL, and this module does not discover servers, poll, retry, or follow
 * redirects. The operator is responsible for reviewing each server, its
 * endpoint (including where its hostname resolves), and every tool/mode pair
 * before adding it; the allowlist is not a security boundary against a
 * compromised operator-configured server.
 *
 * POC relaxation: a workspace admin may also save one or more `mcp_custom`
 * connections whose URL and write preference live in the integration config.
 * Each URL is validated by the same endpoint rules on save and revalidated on
 * every open and call. Convex remains the only egress point; there is still no
 * discovery, polling, retry, or redirect following.
 *
 * Tool modes are pinned here, never accepted from a caller:
 * - `read` tools must not modify anything.
 * - `automatic` tools may create new resources only. They must never update or
 *   otherwise change an existing Jira issue; the reviewed allowlist is the
 *   enforcement point, and automation must not route Jira updates through MCP.
 *   A custom connection defaults to `read`, and `automatic` is opt-in per tool.
 *
 * `HIGHLITE_MCP_SERVERS` is server-only Convex deployment configuration. It is
 * never a `VITE_` value, Worker variable, browser input, DTO field, or log.
 */

export const MCP_SERVERS_ENV = 'HIGHLITE_MCP_SERVERS';

/** Stable provider id for a workspace-supplied MCP endpoint (POC relaxation). */
export const MCP_CUSTOM_PROVIDER_ID = 'mcp_custom';

/** Stable provider id for a workspace-supplied MCP server using OAuth client credentials. */
export const MCP_OAUTH_PROVIDER_ID = 'mcp_oauth';

export type McpToolMode = 'read' | 'automatic';

export type McpServerTool = {
  name: string;
  mode: McpToolMode;
};

export type McpServer = {
  id: string;
  label: string;
  url: string;
  tools: readonly McpServerTool[];
};

/**
 * The resolved connection target for one provider id.
 *
 * `tools === null` marks a workspace-supplied endpoint whose listed tools are
 * filtered by the connection's permission preset. A non-null list is the
 * operator allowlist with pinned per-tool modes.
 */
export type McpConnectionTarget = {
  url: string;
  tools: readonly McpServerTool[] | null;
  permission: McpPermission;
  maxWrites: number;
};

export type McpPermission = 'read' | 'write' | 'admin';
export type McpToolAccess = 'read' | 'write' | 'destructive';

export type McpAutomationTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mode: McpToolAccess;
};

export type McpCallResult = { ok: true; text: string } | { ok: false; uncertain: boolean };

export type McpAutomationSession = {
  tools: readonly McpAutomationTool[];
  call: (name: string, args: Record<string, unknown>) => Promise<McpCallResult>;
  close?: () => Promise<void>;
};

export type McpProbeResult =
  | { ok: true; toolCount: number }
  | {
      ok: false;
      code: 'credential_rejected' | 'rate_limited' | 'provider_unavailable' | 'invalid_response';
    };

export const MCP_LIMITS = {
  envBytes: 32_768,
  servers: 20,
  idLength: 64,
  labelLength: 80,
  urlLength: 2_048,
  toolsPerServer: 50,
  toolNameLength: 128,
  toolDescriptionLength: 2_000,
  toolSchemaBytes: 32_768,
  listedTools: 200,
  requestBytes: 65_536,
  responseBytes: 524_288,
  callTextBytes: 65_536,
  requestTimeoutMs: 10_000,
  sessionTimeoutMs: 30_000,
  sseEvents: 64,
} as const;

/** Workspace-supplied MCP permission presets. */
export const MCP_PERMISSIONS: readonly McpPermission[] = ['read', 'write', 'admin'];

/** Allowed per-run change limits for Write and Admin connections. */
export const MCP_WRITE_LIMITS: readonly number[] = [1, 3, 5, 10];

export const MCP_DEFAULT_WRITE_LIMIT = 1;

const MCP_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_VALUE_PATTERN = /^[\x21-\x7E]+$/;
/** A workspace-supplied endpoint may expose at most this many tools per run. */
const MAX_CUSTOM_TOOLS = 20;

type RpcFailureCode =
  | 'credential_rejected'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'invalid_response';

type RpcResponse =
  | { ok: true; result: unknown; sessionId: string | null }
  | { ok: false; code: RpcFailureCode };

type OpenResult = { ok: true; session: McpAutomationSession } | { ok: false; code: RpcFailureCode };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isPrivateIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((octet) => octet > 255)) return true;
  const [first, second] = octets as [number, number, number, number];
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

function isPrivateIpv6(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === '::' || host === '::1' || host.startsWith('::ffff:')) return true;
  const first = Number.parseInt(host.split(':')[0] || '0', 16);
  if (!Number.isFinite(first)) return true;
  // fc00::/7, fe80::/10, and ff00::/8.
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

/**
 * Reject loopback, link-local, private, multicast, and single-label targets.
 * This is defense in depth; the operator still owns endpoint review.
 */
function isAllowedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.length === 0) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (host === 'metadata.google.internal') return false;
  if (isPrivateIpv4(host)) return false;
  if (host.includes(':') && isPrivateIpv6(host)) return false;
  if (!host.includes('.') && !host.includes(':')) return false;
  return true;
}

/** Validate and canonicalize a Streamable HTTP endpoint. */
export function normalizeMcpEndpoint(value: string): string | null {
  if (value.length === 0 || value.length > MCP_LIMITS.urlLength) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '')
    return null;
  if (url.port !== '' && url.port !== '443') return null;
  if (!isAllowedHostname(url.hostname)) return null;
  return url.toString();
}

function parseTool(input: unknown): McpServerTool | null {
  const tool = record(input);
  if (tool === null || Object.keys(tool).length !== 2) return null;
  const { name, mode } = tool;
  if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name)) return null;
  if (mode !== 'read' && mode !== 'automatic') return null;
  return { name, mode };
}

function parseServer(input: unknown): McpServer | null {
  const server = record(input);
  if (server === null || Object.keys(server).sort().join(',') !== 'id,label,tools,url') return null;
  const { id, label, url, tools } = server;
  if (typeof id !== 'string' || !SERVER_ID_PATTERN.test(id)) return null;
  if (
    typeof label !== 'string' ||
    label.trim().length === 0 ||
    label.length > MCP_LIMITS.labelLength ||
    hasControlCharacters(label)
  ) {
    return null;
  }
  if (typeof url !== 'string') return null;
  const endpoint = normalizeMcpEndpoint(url);
  if (endpoint === null) return null;
  if (!Array.isArray(tools) || tools.length > MCP_LIMITS.toolsPerServer) return null;

  const parsedTools: McpServerTool[] = [];
  const seen = new Set<string>();
  for (const entry of tools) {
    const tool = parseTool(entry);
    if (tool === null || seen.has(tool.name)) return null;
    seen.add(tool.name);
    parsedTools.push(tool);
  }

  return { id, label: label.trim(), url: endpoint, tools: parsedTools };
}

function parseServers(input: unknown): McpServer[] {
  if (!Array.isArray(input) || input.length > MCP_LIMITS.servers) return [];
  const servers: McpServer[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    const server = parseServer(entry);
    // Any malformed entry fails the whole allowlist closed.
    if (server === null || seen.has(server.id)) return [];
    seen.add(server.id);
    servers.push(server);
  }
  return servers;
}

/** The operator allowlist, parsed fresh so a deployment change applies immediately. */
export function listMcpServers(): readonly McpServer[] {
  if (typeof process === 'undefined') return [];
  const raw = process.env[MCP_SERVERS_ENV];
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MCP_LIMITS.envBytes) return [];
  try {
    return parseServers(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function mcpProviderId(serverId: string): string {
  return `mcp_${serverId}`;
}

/** Resolve one reviewed server from its stable provider id (`mcp_<id>`). */
export function getMcpServer(providerId: string): McpServer | null {
  if (!providerId.startsWith('mcp_')) return null;
  const serverId = providerId.slice('mcp_'.length);
  if (!SERVER_ID_PATTERN.test(serverId)) return null;
  return listMcpServers().find((server) => server.id === serverId) ?? null;
}

/**
 * Resolve a provider id to its live connection target.
 *
 * The workspace-supplied `mcp_custom` provider reuses the exact operator
 * endpoint rules, with its own URL, permission preset, and change limit. Every
 * other id is an operator-reviewed catalog entry with pinned tool modes.
 */
export function mcpTargetFor(
  providerId: string,
  config: Record<string, string>,
): McpConnectionTarget | null {
  const server = getMcpServer(providerId);
  if (server !== null)
    return { url: server.url, tools: server.tools, permission: 'admin', maxWrites: 1 };
  if (providerId !== MCP_CUSTOM_PROVIDER_ID && providerId !== MCP_OAUTH_PROVIDER_ID) return null;
  const url = normalizeMcpEndpoint(config.url ?? '');
  if (url === null) return null;
  const permission = normalizeMcpPermission(config.permission, config.allowWrites);
  return {
    url,
    tools: null,
    permission,
    maxWrites: normalizeMcpWriteLimit(config.maxWrites),
  };
}

/** A removed or changed preset must also be reflected in old connection rows. */
export function normalizeMcpPermission(
  value: string | undefined,
  legacyAllowWrites?: string,
): McpPermission {
  if (value === 'read' || value === 'write' || value === 'admin') return value;
  return legacyAllowWrites === 'true' ? 'write' : 'read';
}

export function normalizeMcpWriteLimit(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return MCP_WRITE_LIMITS.includes(parsed) ? parsed : MCP_DEFAULT_WRITE_LIMIT;
}

/** Whether one discovered tool access level is permitted by the preset. */
export function mcpPermissionAllows(permission: McpPermission, access: McpToolAccess): boolean {
  if (permission === 'read') return access === 'read';
  if (permission === 'write') return access !== 'destructive';
  return true;
}

/** Whether one live connection target still permits a granted tool access. */
export function mcpTargetAllows(target: McpConnectionTarget, access: McpToolAccess): boolean {
  if (target.tools === null) return mcpPermissionAllows(target.permission, access);
  return target.tools.some((tool) => (tool.mode === 'automatic' ? 'write' : 'read') === access);
}

function readSessionHeader(
  response: Response,
  expected: string | null,
): { ok: true; value: string | null } | { ok: false } {
  const value = response.headers.get('mcp-session-id');
  if (value === null) return { ok: true, value: expected };
  if (value.length === 0 || value.length > 256 || !SECRET_VALUE_PATTERN.test(value)) {
    return { ok: false };
  }
  if (expected !== null && value !== expected) return { ok: false };
  return { ok: true, value };
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string | null> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.body === null) return '';

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch {
    return null;
  }
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function parseSsePayloads(text: string): unknown[] {
  const events = text.split(/\r?\n\r?\n/);
  if (events.length > MCP_LIMITS.sseEvents) return [];
  const payloads: unknown[] = [];
  for (const event of events) {
    const dataLines: string[] = [];
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
    if (dataLines.length === 0) continue;
    try {
      payloads.push(JSON.parse(dataLines.join('\n')));
    } catch {
      // Ignore a malformed event; a response with no matching valid event fails.
    }
  }
  return payloads;
}

function extractResponsePayload(
  text: string,
  contentType: string,
  id: number,
): Record<string, unknown> | null {
  const candidates: unknown[] = [];
  if (contentType.includes('text/event-stream')) {
    candidates.push(...parseSsePayloads(text));
  } else {
    try {
      const parsed: unknown = JSON.parse(text);
      candidates.push(...(Array.isArray(parsed) ? parsed : [parsed]));
    } catch {
      candidates.push(...parseSsePayloads(text));
    }
  }

  let match: Record<string, unknown> | null = null;
  for (const candidate of candidates) {
    const entry = record(candidate);
    if (entry === null || entry.jsonrpc !== '2.0' || entry.id !== id) continue;
    if (match !== null) return null;
    match = entry;
  }
  return match;
}

function failureCodeForStatus(status: number): RpcFailureCode {
  if (status === 401 || status === 403) return 'credential_rejected';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 404 || status === 405 || status === 406)
    return 'invalid_response';
  return 'provider_unavailable';
}

type RpcRequestInput = {
  url: string;
  token: string;
  sessionId: string | null;
  protocolVersion: string | null;
  id: number | null;
  method: string;
  params?: Record<string, unknown>;
  expectResponse: boolean;
  deadline: number;
  fetch: typeof fetch;
};

async function rpcRequest(input: RpcRequestInput): Promise<RpcResponse> {
  const remaining = input.deadline - Date.now();
  if (remaining <= 0) return { ok: false, code: 'provider_unavailable' };

  const body: Record<string, unknown> = { jsonrpc: '2.0', method: input.method };
  if (input.id !== null) body.id = input.id;
  if (input.params !== undefined) body.params = input.params;

  let encoded: string;
  try {
    encoded = JSON.stringify(body);
  } catch {
    return { ok: false, code: 'invalid_response' };
  }
  if (new TextEncoder().encode(encoded).byteLength > MCP_LIMITS.requestBytes) {
    return { ok: false, code: 'invalid_response' };
  }

  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    authorization: `Bearer ${input.token}`,
  };
  if (input.sessionId !== null) headers['mcp-session-id'] = input.sessionId;
  if (input.protocolVersion !== null) headers['mcp-protocol-version'] = input.protocolVersion;

  let response: Response;
  try {
    response = await input.fetch(input.url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: encoded,
      signal: AbortSignal.timeout(Math.max(1, Math.min(MCP_LIMITS.requestTimeoutMs, remaining))),
    });
  } catch {
    return { ok: false, code: 'provider_unavailable' };
  }

  if (!response.ok) {
    await cancelBody(response);
    return { ok: false, code: failureCodeForStatus(response.status) };
  }

  const session = readSessionHeader(response, input.sessionId);
  if (!session.ok) {
    await cancelBody(response);
    return { ok: false, code: 'invalid_response' };
  }

  if (!input.expectResponse) {
    await cancelBody(response);
    return { ok: true, result: null, sessionId: session.value };
  }

  const text = await readBoundedBody(response, MCP_LIMITS.responseBytes);
  if (text === null) return { ok: false, code: 'invalid_response' };

  const payload = extractResponsePayload(
    text,
    response.headers.get('content-type')?.toLowerCase() ?? '',
    input.id as number,
  );
  if (payload === null) return { ok: false, code: 'invalid_response' };
  if ('error' in payload) return { ok: false, code: 'invalid_response' };
  if (!('result' in payload)) return { ok: false, code: 'invalid_response' };

  return { ok: true, result: payload.result, sessionId: session.value };
}

function normalizeToken(secrets: Record<string, string>): string | null {
  const token = secrets.token;
  if (typeof token !== 'string') return null;
  const value = token.trim();
  if (value.length === 0 || value.length > 4_096 || !SECRET_VALUE_PATTERN.test(value)) return null;
  return value;
}

function boundedToolDescription(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MCP_LIMITS.toolDescriptionLength) : '';
}

/**
 * Classify a workspace-supplied tool from its MCP annotations.
 *
 * Read-only requires an explicit `readOnlyHint`. Write allows non-destructive
 * tools; Admin also allows `destructiveHint`. Unannotated tools are treated as
 * writes so Read-only never silently exposes them.
 */
export function customToolAccess(
  entry: Record<string, unknown>,
  permission: McpPermission,
): McpToolAccess | null {
  const annotations = record(entry.annotations);
  const access: McpToolAccess =
    annotations?.readOnlyHint === true
      ? 'read'
      : annotations?.destructiveHint === true
        ? 'destructive'
        : 'write';
  return mcpPermissionAllows(permission, access) ? access : null;
}

function boundedInputSchema(value: unknown): Record<string, unknown> | null {
  if (value === undefined) return { type: 'object' };
  const schema = record(value);
  if (schema === null) return null;
  try {
    if (new TextEncoder().encode(JSON.stringify(schema)).byteLength > MCP_LIMITS.toolSchemaBytes) {
      return null;
    }
  } catch {
    return null;
  }
  return schema;
}

function toolText(result: Record<string, unknown>): string | null {
  const content = result.content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  let total = 0;
  for (const block of content) {
    const entry = record(block);
    if (entry === null || entry.type !== 'text' || typeof entry.text !== 'string') continue;
    total += new TextEncoder().encode(entry.text).byteLength;
    if (total > MCP_LIMITS.callTextBytes) return null;
    parts.push(entry.text);
  }
  return parts.join('\n');
}

async function openSession(input: {
  providerId: string;
  config: Record<string, string>;
  target: McpConnectionTarget;
  token: string;
  fetch: typeof fetch;
}): Promise<OpenResult> {
  const server = input.target;
  const token = input.token;

  const deadline = Date.now() + MCP_LIMITS.sessionTimeoutMs;
  const initialize = await rpcRequest({
    url: server.url,
    token,
    sessionId: null,
    protocolVersion: null,
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'highlite-portal', version: '1.0.0' },
    },
    expectResponse: true,
    deadline,
    fetch: input.fetch,
  });
  if (!initialize.ok) return initialize;

  const initializeResult = record(initialize.result);
  const protocolVersion = initializeResult?.protocolVersion;
  if (typeof protocolVersion !== 'string' || !SUPPORTED_PROTOCOL_VERSIONS.has(protocolVersion)) {
    return { ok: false, code: 'invalid_response' };
  }

  const initialized = await rpcRequest({
    url: server.url,
    token,
    sessionId: initialize.sessionId,
    protocolVersion,
    id: null,
    method: 'notifications/initialized',
    expectResponse: false,
    deadline,
    fetch: input.fetch,
  });
  if (!initialized.ok) return initialized;

  const listed = await rpcRequest({
    url: server.url,
    token,
    sessionId: initialize.sessionId,
    protocolVersion,
    id: 2,
    method: 'tools/list',
    params: {},
    expectResponse: true,
    deadline,
    fetch: input.fetch,
  });
  if (!listed.ok) return listed;

  const listedResult = record(listed.result);
  if (listedResult === null || !Array.isArray(listedResult.tools)) {
    return { ok: false, code: 'invalid_response' };
  }
  if (listedResult.tools.length > MCP_LIMITS.listedTools) {
    return { ok: false, code: 'invalid_response' };
  }

  const allowed =
    server.tools === null ? null : new Map(server.tools.map((tool) => [tool.name, tool.mode]));
  const tools: McpAutomationTool[] = [];
  const exposed = new Set<string>();
  for (const rawTool of listedResult.tools) {
    const entry = record(rawTool);
    if (entry === null || typeof entry.name !== 'string') continue;
    if (allowed === null) {
      // Workspace-supplied endpoint: classify each listed tool from its MCP
      // annotations, then apply the connection's permission preset.
      const access = customToolAccess(entry, server.permission);
      if (access === null) continue;
      if (tools.length >= MAX_CUSTOM_TOOLS) break;
      if (!TOOL_NAME_PATTERN.test(entry.name) || exposed.has(entry.name)) continue;
      const inputSchema = boundedInputSchema(entry.inputSchema);
      if (inputSchema === null) continue;
      exposed.add(entry.name);
      tools.push({
        name: entry.name,
        description: boundedToolDescription(entry.description),
        inputSchema,
        mode: access,
      });
      continue;
    }
    const mode = allowed.get(entry.name);
    if (mode === undefined || exposed.has(entry.name)) continue;
    const inputSchema = boundedInputSchema(entry.inputSchema);
    if (inputSchema === null) continue;
    exposed.add(entry.name);
    tools.push({
      name: entry.name,
      description: boundedToolDescription(entry.description),
      inputSchema,
      mode: mode === 'automatic' ? 'write' : 'read',
    });
  }

  let closed = false;
  let nextRequestId = 3;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (initialize.sessionId === null) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    try {
      const response = await input.fetch(server.url, {
        method: 'DELETE',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${token}`,
          'mcp-session-id': initialize.sessionId,
          'mcp-protocol-version': protocolVersion,
        },
        signal: AbortSignal.timeout(Math.max(1, Math.min(MCP_LIMITS.requestTimeoutMs, remaining))),
      });
      await cancelBody(response);
    } catch {
      // Closing a session is best-effort and never retried.
    }
  };

  const call = async (name: string, args: Record<string, unknown>): Promise<McpCallResult> => {
    if (closed || !exposed.has(name) || record(args) === null) {
      return { ok: false, uncertain: false };
    }
    // Revalidate the live target so a removed server or changed endpoint/mode
    // cannot be used by an already-open session.
    const liveTarget = mcpTargetFor(input.providerId, input.config);
    const openedTool = tools.find((tool) => tool.name === name);
    if (liveTarget === null || liveTarget.url !== server.url || openedTool === undefined) {
      return { ok: false, uncertain: false };
    }
    if (liveTarget.tools === null) {
      if (
        liveTarget.permission !== server.permission ||
        liveTarget.maxWrites !== server.maxWrites ||
        !mcpPermissionAllows(liveTarget.permission, openedTool.mode)
      ) {
        return { ok: false, uncertain: false };
      }
    } else {
      const liveTool = liveTarget.tools.find((tool) => tool.name === name);
      const liveMode = liveTool?.mode === 'automatic' ? 'write' : liveTool?.mode;
      if (liveMode !== openedTool.mode) {
        return { ok: false, uncertain: false };
      }
    }
    let argsBytes: number;
    try {
      argsBytes = new TextEncoder().encode(JSON.stringify(args)).byteLength;
    } catch {
      return { ok: false, uncertain: false };
    }
    if (argsBytes > MCP_LIMITS.requestBytes) return { ok: false, uncertain: false };

    const id = nextRequestId;
    nextRequestId += 1;
    const response = await rpcRequest({
      url: server.url,
      token,
      sessionId: initialize.sessionId,
      protocolVersion,
      id,
      method: 'tools/call',
      params: { name, arguments: args },
      expectResponse: true,
      deadline,
      fetch: input.fetch,
    });
    if (!response.ok) {
      // A rejected request is definite; a lost, timed-out, oversized, or
      // server-failed response may still have executed the tool.
      return {
        ok: false,
        uncertain: response.code === 'provider_unavailable' || response.code === 'invalid_response',
      };
    }

    const result = record(response.result);
    if (result === null) return { ok: false, uncertain: true };
    if (result.isError === true) return { ok: false, uncertain: false };
    const text = toolText(result);
    if (text === null) return { ok: false, uncertain: true };
    return { ok: true, text };
  };

  return { ok: true, session: { tools, call, close } };
}

/**
 * Open one reviewed MCP server for a workflow automation call. Returns null if
 * the live allowlist, credential, protocol negotiation, or discovery fails.
 */
export async function openMcpForAutomation(input: {
  providerId: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
  fetch: typeof fetch;
  /** A token minted by the caller, such as an OAuth client-credentials token. */
  accessToken?: string;
}): Promise<McpAutomationSession | null> {
  const target = mcpTargetFor(input.providerId, input.config);
  if (target === null) return null;
  const token = input.accessToken ?? normalizeToken(input.secrets);
  if (token === null) return null;
  const opened = await openSession({
    providerId: input.providerId,
    config: input.config,
    target,
    token,
    fetch: input.fetch,
  });
  return opened.ok ? opened.session : null;
}

/**
 * Read-only discovery for the public connection test: initialize and list tools,
 * then close. It never invokes a tool and returns only a count.
 */
export async function testMcpServer(input: {
  providerId: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
  fetch: typeof fetch;
  /** A token minted by the caller, such as an OAuth client-credentials token. */
  accessToken?: string;
}): Promise<McpProbeResult> {
  const target = mcpTargetFor(input.providerId, input.config);
  if (target === null) return { ok: false, code: 'provider_unavailable' };
  const token = input.accessToken ?? normalizeToken(input.secrets);
  if (token === null) return { ok: false, code: 'credential_rejected' };
  const opened = await openSession({
    providerId: input.providerId,
    config: input.config,
    target,
    token,
    fetch: input.fetch,
  });
  if (!opened.ok) return opened;
  const toolCount = opened.session.tools.length;
  await opened.session.close?.();
  return { ok: true, toolCount };
}
