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
 * Transport: the official `@modelcontextprotocol/client` package (the split,
 * stable MCP TypeScript client; `Client` + `StreamableHTTPClientTransport`)
 * owns JSON-RPC framing, session negotiation, protocol-version agreement, and
 * SSE parsing. This module keeps the broker's invariants in small adapters
 * around it:
 * - the exact configured endpoint is the only destination;
 * - redirects are never followed (`redirect: 'error'`, and any 3xx response is
 *   rejected) and the optional server-initiated GET stream is not opened;
 * - every request body is bounded before send, and every response body is
 *   bounded while it streams, including error and SSE bodies;
 * - the bearer token, or a caller-minted OAuth client-credentials token, is the
 *   only credential sent;
 * - the MCP session id stays stable for the life of the session;
 * - a failed tool call is reported once and never retried, with the same
 *   definite/uncertain classification as before.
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

import {
  Client,
  InsufficientScopeError,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { z } from 'zod/v4';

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

/**
 * Operator-pinned reviewed issue-create binding for one catalog server.
 *
 * `destination` is the exact tracker destination the reviewed action may use,
 * and `tool` must be one of this server's `automatic` tools. The operator is
 * responsible for ensuring that tool honors the reviewed argument contract
 * (`{ destination, title, body }` only) and creates a new non-offensive ticket.
 */
export type McpIssueAction = {
  destination: string;
  tool: string;
};

export type McpServer = {
  id: string;
  label: string;
  url: string;
  tools: readonly McpServerTool[];
  issueAction?: McpIssueAction;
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
  /** Operator-pinned reviewed issue-create binding; catalog servers only. */
  issueAction?: McpIssueAction;
};

export type McpPermission = 'read' | 'write' | 'admin';
export type McpToolAccess = 'read' | 'write' | 'destructive';

export type McpAutomationTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  mode: McpToolAccess;
};

export type McpCallResult =
  | { ok: true; text: string }
  | { ok: false; uncertain: boolean; error?: string };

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
  /** Maximum aggregate tools discovered across every `tools/list` page. */
  listedTools: 200,
  /** Maximum `tools/list` pages followed for one discovery (matches the SDK default). */
  listedToolPages: 64,
  /** Maximum opaque `nextCursor` length accepted between pages. */
  listedToolCursorLength: 2_048,
  /** Bounded MCP request size; selected screenshot attachments use base64 PNG bytes. */
  requestBytes: 6 * 1024 * 1024,
  responseBytes: 524_288,
  callTextBytes: 65_536,
  requestTimeoutMs: 10_000,
  sessionTimeoutMs: 30_000,
  /**
   * Retained in the exported limits for compatibility. The official SDK parser
   * consumes SSE incrementally and the response-byte cap bounds the stream, so
   * a separate event-count cap is no longer enforced here.
   */
  sseEvents: 64,
} as const;

const SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_VALUE_PATTERN = /^[\x21-\x7E]+$/;
const SESSION_ID_MAX_LENGTH = 256;

type RpcFailureCode =
  | 'credential_rejected'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'invalid_response';

type OpenResult = { ok: true; session: McpAutomationSession } | { ok: false; code: RpcFailureCode };

/**
 * Envelope schemas kept deliberately permissive.
 *
 * Tool discovery and results are sanitized entry by entry below, so one
 * malformed tool or content block cannot fail the whole list. The official
 * client still owns JSON-RPC framing, transport, and session handling.
 */
const listToolsResultSchema = z.object({
  tools: z.array(z.unknown()),
  // Validated below so a malformed cursor maps to `invalid_response` rather
  // than a schema failure or an unbounded follow-up request.
  nextCursor: z.unknown().optional(),
});

const callToolResultSchema = z.object({
  content: z.array(z.unknown()),
  isError: z.boolean().optional(),
});

/** Local marker for a bounded/redirected/failed transport invariant. */
class McpTransportLimitError extends Error {}
class McpRedirectError extends Error {}
class McpSessionChangeError extends Error {}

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

/**
 * Parse an optional reviewed issue-create binding. It is deliberately strict:
 * the destination is a bounded printable label, and the tool must already be a
 * pinned `automatic` tool on the same server. A malformed binding fails the
 * whole operator catalog closed, like every other malformed entry.
 */
function parseIssueAction(input: unknown, tools: readonly McpServerTool[]): McpIssueAction | null {
  const action = record(input);
  if (action === null || Object.keys(action).sort().join(',') !== 'destination,tool') return null;
  const { destination, tool } = action;
  if (typeof destination !== 'string') return null;
  const trimmed = destination.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 200 ||
    hasControlCharacters(trimmed) ||
    trimmed !== destination
  ) {
    return null;
  }
  if (typeof tool !== 'string' || !TOOL_NAME_PATTERN.test(tool)) return null;
  if (!tools.some((entry) => entry.name === tool && entry.mode === 'automatic')) return null;
  return { destination: trimmed, tool };
}

function parseServer(input: unknown): McpServer | null {
  const server = record(input);
  if (server === null) return null;
  const keys = Object.keys(server).sort().join(',');
  if (keys !== 'id,label,tools,url' && keys !== 'id,issueAction,label,tools,url') return null;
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

  const issueAction =
    server.issueAction === undefined
      ? undefined
      : parseIssueAction(server.issueAction, parsedTools);
  if (server.issueAction !== undefined && issueAction === null) return null;

  return {
    id,
    label: label.trim(),
    url: endpoint,
    tools: parsedTools,
    ...(issueAction ? { issueAction } : {}),
  };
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
 * endpoint rules, with its own URL and permission preset. Every
 * other id is an operator-reviewed catalog entry with pinned tool modes.
 */
export function mcpTargetFor(
  providerId: string,
  config: Record<string, string>,
): McpConnectionTarget | null {
  const server = getMcpServer(providerId);
  if (server !== null)
    return {
      url: server.url,
      tools: server.tools,
      permission: 'admin',
      ...(server.issueAction ? { issueAction: server.issueAction } : {}),
    };
  if (providerId !== MCP_CUSTOM_PROVIDER_ID && providerId !== MCP_OAUTH_PROVIDER_ID) return null;
  const url = normalizeMcpEndpoint(config.url ?? '');
  if (url === null) return null;
  const permission = normalizeMcpPermission(config.permission, config.allowWrites);
  return {
    url,
    tools: null,
    permission,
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

/** Whether one discovered tool access level is permitted by the preset. */
export function mcpPermissionAllows(permission: McpPermission, access: McpToolAccess): boolean {
  if (permission === 'read') return access === 'read';
  if (permission === 'write') return access !== 'destructive';
  return true;
}

/** A plan treats every non-read operation as a write for approval and budgets. */
export function mcpPlanMode(access: McpToolAccess): 'read' | 'write' {
  return access === 'read' ? 'read' : 'write';
}

/** Whether one live connection target still permits a granted tool access. */
export function mcpTargetAllows(target: McpConnectionTarget, access: McpToolAccess): boolean {
  if (target.tools === null) return mcpPermissionAllows(target.permission, access);
  return target.tools.some((tool) => (tool.mode === 'automatic' ? 'write' : 'read') === access);
}

function failureCodeForStatus(status: number | undefined): RpcFailureCode {
  if (status === 401 || status === 403) return 'credential_rejected';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 404 || status === 405 || status === 406)
    return 'invalid_response';
  return 'provider_unavailable';
}

/**
 * Map an official-client failure to the broker's stable failure vocabulary.
 *
 * Only HTTP status and JSON-RPC error codes are inspected; upstream text is
 * never surfaced. Timeouts and transport loss are `provider_unavailable`
 * (potentially uncertain for a write), while malformed or rejected payloads
 * stay `invalid_response`.
 */
function failureCodeFor(error: unknown): RpcFailureCode {
  if (error instanceof McpTransportLimitError) return 'invalid_response';
  if (error instanceof McpRedirectError) return 'provider_unavailable';
  if (error instanceof McpSessionChangeError) return 'invalid_response';
  if (error instanceof SdkHttpError) return failureCodeForStatus(error.status);
  if (error instanceof UnauthorizedError || error instanceof InsufficientScopeError) {
    return 'credential_rejected';
  }
  if (error instanceof ProtocolError) return 'invalid_response';
  if (error instanceof SdkError) {
    if (
      error.code === SdkErrorCode.RequestTimeout ||
      error.code === SdkErrorCode.ConnectionClosed ||
      error.code === SdkErrorCode.SendFailed ||
      error.code === SdkErrorCode.NotConnected
    ) {
      return 'provider_unavailable';
    }
    return 'invalid_response';
  }
  return 'provider_unavailable';
}

function requestWindow(deadline: number): number {
  return Math.max(1, Math.min(MCP_LIMITS.requestTimeoutMs, deadline - Date.now()));
}

/**
 * Enforce a streamed response cap without buffering it.
 *
 * The official client reads JSON and SSE bodies through `Response.body`; this
 * wrapper keeps the bytes bounded for successful, error, and streamed responses
 * alike, and releases the request timeout when the body settles.
 */
function boundedResponse(response: Response, release: () => void): Response {
  if (response.body === null) {
    release();
    return response;
  }
  const reader = response.body.getReader();
  let total = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          release();
          controller.close();
          return;
        }
        total += value.byteLength;
        if (total > MCP_LIMITS.responseBytes) {
          release();
          await reader.cancel().catch(() => undefined);
          controller.error(new McpTransportLimitError());
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        release();
        controller.error(error);
      }
    },
    cancel(reason) {
      release();
      return reader.cancel(reason).catch(() => undefined);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Wrap the injected fetch for the official transport.
 *
 * - POST/DELETE keep `redirect: 'error'`; any residual 3xx is rejected.
 * - The optional server-initiated GET stream is answered locally as 405 so an
 *   automation run stays request/response and opens no long-lived connection.
 * - Request bodies and streamed response bodies are bounded.
 * - The MCP session id must stay stable, matching the previous transport.
 */
function createBoundedFetch(fetchImpl: typeof fetch, deadline: number): typeof fetch {
  let sessionId: string | null = null;
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') return new Response(null, { status: 405 });

    const requestBody = init?.body;
    if (
      typeof requestBody === 'string' &&
      new TextEncoder().encode(requestBody).byteLength > MCP_LIMITS.requestBytes
    ) {
      throw new McpTransportLimitError();
    }

    if (deadline - Date.now() <= 0) throw new McpTransportLimitError();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestWindow(deadline));
    const upstreamSignal = init?.signal ?? null;
    const onAbort = () => controller.abort();
    upstreamSignal?.addEventListener('abort', onAbort, { once: true });
    const release = () => {
      clearTimeout(timer);
      upstreamSignal?.removeEventListener('abort', onAbort);
    };

    let handled = false;
    try {
      const response = await fetchImpl(input, { ...init, signal: controller.signal });
      if (response.status >= 300 && response.status < 400) {
        release();
        await response.body?.cancel().catch(() => undefined);
        throw new McpRedirectError();
      }

      const header = response.headers.get('mcp-session-id');
      if (response.ok && header !== null) {
        if (
          header.length === 0 ||
          header.length > SESSION_ID_MAX_LENGTH ||
          !SECRET_VALUE_PATTERN.test(header)
        ) {
          release();
          await response.body?.cancel().catch(() => undefined);
          throw new McpSessionChangeError();
        }
        if (sessionId !== null && header !== sessionId) {
          release();
          await response.body?.cancel().catch(() => undefined);
          throw new McpSessionChangeError();
        }
        sessionId = header;
      }

      const declaredLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > MCP_LIMITS.responseBytes) {
        release();
        await response.body?.cancel().catch(() => undefined);
        throw new McpTransportLimitError();
      }

      const bounded = boundedResponse(response, release);
      handled = true;
      return bounded;
    } finally {
      if (!handled) release();
    }
  };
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

  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    // The official static-bearer path. Without `onUnauthorized`, a 401 throws
    // `UnauthorizedError` instead of retrying, and step-up authorization is
    // disabled for a client-credentials/bearer broker.
    authProvider: { token: async () => token },
    fetch: createBoundedFetch(input.fetch, deadline),
    requestInit: { redirect: 'error' },
    onInsufficientScope: 'throw',
    // The transport only retries its optional SSE stream; keep that off, and no
    // request, notification, or tool call is ever retried here.
    reconnectionOptions: {
      initialReconnectionDelay: 1_000,
      maxReconnectionDelay: 1_000,
      reconnectionDelayGrowFactor: 1,
      maxRetries: 0,
    },
  });
  const client = new Client(
    { name: 'highlite-portal', version: '1.0.0' },
    {
      capabilities: {},
      // 'legacy' is the 2025 initialize handshake the broker has always used:
      // no discovery probe and no 2026-era headers.
      versionNegotiation: { mode: 'legacy' },
    },
  );

  const fail = async (error: unknown): Promise<OpenResult> => {
    await client.close().catch(() => undefined);
    return { ok: false, code: failureCodeFor(error) };
  };

  try {
    await client.connect(transport, { timeout: requestWindow(deadline) });
  } catch (error) {
    return await fail(error);
  }

  const listedTools: unknown[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  while (true) {
    if (pages >= MCP_LIMITS.listedToolPages) {
      return await fail(new McpTransportLimitError());
    }
    pages += 1;
    let listed: { tools: unknown[]; nextCursor?: unknown };
    try {
      listed = await client.request(
        { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
        listToolsResultSchema,
        { timeout: requestWindow(deadline) },
      );
    } catch (error) {
      return await fail(error);
    }

    if (listed.tools.length > MCP_LIMITS.listedTools - listedTools.length) {
      return await fail(new McpTransportLimitError());
    }
    listedTools.push(...listed.tools);

    if (listed.nextCursor === undefined) break;
    if (
      typeof listed.nextCursor !== 'string' ||
      listed.nextCursor.length === 0 ||
      listed.nextCursor.length > MCP_LIMITS.listedToolCursorLength ||
      hasControlCharacters(listed.nextCursor) ||
      seenCursors.has(listed.nextCursor)
    ) {
      return await fail(new McpTransportLimitError());
    }
    seenCursors.add(listed.nextCursor);
    cursor = listed.nextCursor;
  }

  const allowed =
    server.tools === null ? null : new Map(server.tools.map((tool) => [tool.name, tool.mode]));
  const tools: McpAutomationTool[] = [];
  const exposed = new Set<string>();
  for (const rawTool of listedTools) {
    const entry = record(rawTool);
    if (entry === null || typeof entry.name !== 'string') continue;
    if (allowed === null) {
      // Workspace-supplied endpoint: classify each listed tool from its MCP
      // annotations, then apply the connection's permission preset. Every
      // permitted tool is exposed up to the aggregate `listedTools` bound.
      const access = customToolAccess(entry, server.permission);
      if (access === null) continue;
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
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await transport.terminateSession();
    } catch {
      // Closing a session is best-effort and never retried.
    }
    await client.close().catch(() => undefined);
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

    let response: { content: unknown[]; isError?: boolean };
    try {
      response = await client.request(
        { method: 'tools/call', params: { name, arguments: args } },
        callToolResultSchema,
        { timeout: requestWindow(deadline) },
      );
    } catch (error) {
      // A rejected request is definite; a lost, timed-out, oversized, or
      // server-failed response may still have executed the tool. Never retry.
      const code = failureCodeFor(error);
      return {
        ok: false,
        uncertain: code === 'provider_unavailable' || code === 'invalid_response',
      };
    }

    if (response.isError === true) {
      const error = toolText(response as unknown as Record<string, unknown>);
      return {
        ok: false,
        uncertain: false,
        ...(error && error.length > 0 ? { error } : {}),
      };
    }
    const text = toolText(response as unknown as Record<string, unknown>);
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
