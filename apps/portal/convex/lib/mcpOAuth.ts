/**
 * OAuth 2.0 client-credentials token acquisition for workspace MCP servers.
 *
 * The client secret never leaves the server. Callers mint a short-lived access
 * token immediately before discovery or a tool call and store only the token
 * for the lifetime of the automation run.
 *
 * This exchange stays deliberately separate from the official MCP client
 * transport: it posts to the workspace's exact configured token endpoint (with
 * no OAuth discovery, redirect following, or retry), then the transport sends
 * the minted token as a plain bearer credential. The SDK's discovery-based
 * `ClientCredentialsProvider` is not used because it would contact whatever
 * authorization server the MCP endpoint advertises instead of the pinned
 * endpoint, which this deployment does not allow.
 */

import { MCP_OAUTH_PROVIDER_ID, normalizeMcpEndpoint } from './mcp';

const MAX_TOKEN_RESPONSE_BYTES = 65_536;
const MAX_CLIENT_ID_LENGTH = 512;
const MAX_CLIENT_SECRET_LENGTH = 4_096;
const MAX_SCOPE_LENGTH = 1_024;
const MAX_RESOURCE_LENGTH = 2_048;
const DEFAULT_TOKEN_LIFETIME_SECONDS = 300;
const MIN_TOKEN_LIFETIME_SECONDS = 60;
const MAX_TOKEN_LIFETIME_SECONDS = 3_600;
const TIMEOUT_MS = 10_000;
const VISIBLE_ASCII = /^[\x21-\x7E]+$/;
const VISIBLE_ASCII_WITH_SPACES = /^[\x20-\x7E]+$/;

export type McpOAuthFailureCode =
  | 'credential_rejected'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'invalid_response';

export type McpOAuthResult =
  | { ok: true; token: string; expiresAt: number }
  | { ok: false; code: McpOAuthFailureCode };

/** Provider ids that use server-side OAuth token acquisition. */
export function isMcpOAuthProvider(providerId: string): boolean {
  return providerId === MCP_OAUTH_PROVIDER_ID;
}

export function normalizeOAuthClientId(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_CLIENT_ID_LENGTH && VISIBLE_ASCII.test(trimmed)
    ? trimmed
    : null;
}

export function normalizeOAuthScope(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 &&
    trimmed.length <= MAX_SCOPE_LENGTH &&
    VISIBLE_ASCII_WITH_SPACES.test(trimmed)
    ? trimmed
    : null;
}

export function normalizeOAuthResource(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 &&
    trimmed.length <= MAX_RESOURCE_LENGTH &&
    VISIBLE_ASCII_WITH_SPACES.test(trimmed)
    ? trimmed
    : null;
}

function failure(code: McpOAuthFailureCode): McpOAuthResult {
  return { ok: false, code };
}

function statusFailure(status: number): McpOAuthFailureCode {
  if (status === 401 || status === 403) return 'credential_rejected';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 404 || status === 405 || status === 406)
    return 'invalid_response';
  return 'provider_unavailable';
}

function basicCredential(clientId: string, clientSecret: string): string {
  const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
  return `Basic ${btoa(`${encode(clientId)}:${encode(clientSecret)}`)}`;
}

function boundedLifetime(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TOKEN_LIFETIME_SECONDS;
  return Math.min(
    MAX_TOKEN_LIFETIME_SECONDS,
    Math.max(MIN_TOKEN_LIFETIME_SECONDS, Math.floor(parsed)),
  );
}

async function readBoundedBody(response: Response): Promise<string | null> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_TOKEN_RESPONSE_BYTES) {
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
      if (total > MAX_TOKEN_RESPONSE_BYTES) {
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

/**
 * Exchange a client id and secret for an access token at the configured token
 * endpoint. Redirects are rejected, responses are bounded, and errors never
 * include the upstream body or a credential.
 */
export async function mintMcpOAuthToken(input: {
  config: Record<string, string>;
  secrets: Record<string, string>;
  fetch: typeof fetch;
}): Promise<McpOAuthResult> {
  const tokenUrl = normalizeMcpEndpoint(input.config.tokenUrl ?? '');
  const clientId = normalizeOAuthClientId(input.config.clientId ?? '');
  const clientSecret = (input.secrets.clientSecret ?? '').trim();
  if (
    tokenUrl === null ||
    clientId === null ||
    clientSecret.length === 0 ||
    clientSecret.length > MAX_CLIENT_SECRET_LENGTH ||
    !VISIBLE_ASCII.test(clientSecret)
  ) {
    return failure('credential_rejected');
  }

  const scope = input.config.scope?.trim() ?? '';
  if (
    scope.length > MAX_SCOPE_LENGTH ||
    (scope.length > 0 && !VISIBLE_ASCII_WITH_SPACES.test(scope))
  ) {
    return failure('invalid_response');
  }
  const resource = input.config.resource?.trim() ?? '';
  if (
    resource.length > MAX_RESOURCE_LENGTH ||
    (resource.length > 0 && !VISIBLE_ASCII_WITH_SPACES.test(resource))
  ) {
    return failure('invalid_response');
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'client_credentials');
  if (scope.length > 0) form.set('scope', scope);
  if (resource.length > 0) form.set('resource', resource);

  const headers: Record<string, string> = {
    accept: 'application/json',
    'content-type': 'application/x-www-form-urlencoded',
  };
  if (input.config.clientAuthMethod === 'post') {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  } else {
    headers.authorization = basicCredential(clientId, clientSecret);
  }

  let response: Response;
  try {
    response = await input.fetch(tokenUrl, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: form.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return failure('provider_unavailable');
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return failure(statusFailure(response.status));
  }

  const text = await readBoundedBody(response);
  if (text === null) return failure('invalid_response');

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return failure('invalid_response');
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return failure('invalid_response');
  }

  const token = (payload as Record<string, unknown>).access_token;
  const tokenType = (payload as Record<string, unknown>).token_type;
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > 4_096 ||
    !VISIBLE_ASCII.test(token) ||
    typeof tokenType !== 'string' ||
    tokenType.toLowerCase() !== 'bearer'
  ) {
    return failure('invalid_response');
  }

  const lifetime = boundedLifetime((payload as Record<string, unknown>).expires_in);
  return { ok: true, token, expiresAt: Date.now() + lifetime * 1_000 };
}
