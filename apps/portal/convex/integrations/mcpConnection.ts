/**
 * One owner for the automation MCP connection lifecycle.
 *
 * Every discovery or broker call follows the same rules: resolve the live
 * target, decrypt the workspace credential, obtain a bearer/OAuth token,
 * negotiate and list tools, hand the bounded session to the caller, and always
 * close it. Callers never do their own mint, reuse, refresh, cleanup, or
 * credential-echo checks.
 *
 * OAuth credentials have exactly two scopes:
 * - Authoring discovery is ephemeral. It mints a token, uses it for one
 *   `tools/list`, and never stores it.
 * - Runtime discovery and broker calls are run-scoped. The token is encrypted
 *   with the integration key and stored on the run, reused until it is close
 *   to expiry, and minted again only after expiry or a failed decrypt. Only the
 *   ciphertext is stored; a tool result that echoes any credential is rejected
 *   before it can leave this module.
 *
 * Tool modes stay pinned by `mcp.ts`; this module never widens them.
 */

import type { Infer } from 'convex/values';

import { automationSecrets } from '../automations/automationSecrets';
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
} from './integrationSecrets';
import { MCP_OAUTH_PROVIDER_ID, mcpTargetFor, openMcpForAutomation } from './mcp';
import type { McpAutomationSession, McpAutomationTool, McpConnectionTarget } from './mcp';
import { mintMcpOAuthToken } from './mcpOAuth';
import type { McpOAuthFailureCode } from './mcpOAuth';
import type {
  automationConnection,
  automationOAuthToken,
} from '../automations/sessionAutomationValidators';

type AutomationConnection = Infer<typeof automationConnection>;

/** The encrypted OAuth token stored on a run. */
export type StoredMcpOAuthToken = Infer<typeof automationOAuthToken>;

/**
 * Authoring gets an ephemeral token; runtime discovery and broker calls reuse
 * and refresh the run-scoped encrypted token through `store`.
 */
export type McpCredentialPolicy =
  | { kind: 'ephemeral' }
  | {
      kind: 'run';
      stored?: StoredMcpOAuthToken | null;
      store: (token: StoredMcpOAuthToken) => Promise<void>;
    };

export type McpConnectionInput = {
  connection: AutomationConnection;
  orgId: string;
  fetch: typeof fetch;
  credentials: McpCredentialPolicy;
};

export type OpenedMcpConnection = {
  target: McpConnectionTarget;
  tools: readonly McpAutomationTool[];
  call: McpAutomationSession['call'];
  /** Terminate the session; idempotent and never retried. */
  close: () => Promise<void>;
  /** True when `text` echoes a workspace secret or the live OAuth token. */
  leaksText: (text: string) => boolean;
  /** True when the serialized value echoes a credential (fail closed). */
  leaksValue: (value: unknown) => boolean;
};

export type McpConnectionOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: McpOAuthFailureCode };

type ResolvedCredential =
  | { ok: true; secrets: Record<string, string>; accessToken?: string }
  | { ok: false; code: McpOAuthFailureCode };

const REFRESH_MARGIN_MS = 5_000;

function failure(code: McpOAuthFailureCode): { ok: false; code: McpOAuthFailureCode } {
  return { ok: false, code };
}

function credentialEcho(
  text: string,
  secrets: Record<string, string>,
  accessToken: string | undefined,
): boolean {
  for (const secret of Object.values(secrets)) {
    if (secret.length > 0 && text.includes(secret)) return true;
  }
  return accessToken !== undefined && accessToken.length > 0 && text.includes(accessToken);
}

/** Resolve a bearer token, or the run-scoped OAuth token, without leaking it. */
async function resolveCredential(input: McpConnectionInput): Promise<ResolvedCredential> {
  const secrets = await automationSecrets(input.connection, input.orgId);
  if (!secrets) return failure('credential_rejected');
  if (input.connection.providerId !== MCP_OAUTH_PROVIDER_ID) {
    return { ok: true, secrets };
  }

  if (input.credentials.kind === 'ephemeral') {
    const minted = await mintMcpOAuthToken({
      config: input.connection.config,
      secrets,
      fetch: input.fetch,
    });
    return minted.ok ? { ok: true, secrets, accessToken: minted.token } : failure(minted.code);
  }

  const key = await loadIntegrationSecretKey();
  if (!key) return failure('provider_unavailable');
  const stored = input.credentials.stored;
  if (
    stored &&
    stored.connectionId === input.connection.id &&
    stored.expiresAt > Date.now() + REFRESH_MARGIN_MS
  ) {
    try {
      const accessToken = await decryptIntegrationSecret(
        key,
        stored,
        integrationSecretAad(input.connection.providerId, input.orgId),
      );
      return { ok: true, secrets, accessToken };
    } catch {
      // A stale or replayed ciphertext is replaced, never retried as-is.
    }
  }

  const minted = await mintMcpOAuthToken({
    config: input.connection.config,
    secrets,
    fetch: input.fetch,
  });
  if (!minted.ok) return failure(minted.code);
  try {
    const encrypted = await encryptIntegrationSecret(
      key,
      minted.token,
      integrationSecretAad(input.connection.providerId, input.orgId),
    );
    await input.credentials.store({
      connectionId: input.connection.id,
      keyVersion: encrypted.keyVersion,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
      expiresAt: minted.expiresAt,
    });
  } catch {
    return failure('provider_unavailable');
  }
  return { ok: true, secrets, accessToken: minted.token };
}

async function openMcpConnection(
  input: McpConnectionInput,
): Promise<McpConnectionOutcome<OpenedMcpConnection>> {
  const target = mcpTargetFor(input.connection.providerId, input.connection.config);
  if (!target) return failure('provider_unavailable');
  const credential = await resolveCredential(input);
  if (!credential.ok) return credential;
  const session = await openMcpForAutomation({
    providerId: input.connection.providerId,
    config: input.connection.config,
    secrets: credential.secrets,
    fetch: input.fetch,
    ...(credential.accessToken !== undefined ? { accessToken: credential.accessToken } : {}),
  });
  if (!session) return failure('provider_unavailable');

  const leaksText = (text: string) =>
    credentialEcho(text, credential.secrets, credential.accessToken);
  return {
    ok: true,
    value: {
      target,
      tools: session.tools,
      call: session.call,
      // Cleanup is best-effort and never turns a completed call into a failure.
      close: async () => {
        try {
          await session.close?.();
        } catch {
          // Closing a session is never retried.
        }
      },
      leaksText,
      leaksValue: (value) => {
        try {
          const serialized = JSON.stringify(value);
          return serialized === undefined ? true : leaksText(serialized);
        } catch {
          // An unserializable value cannot be proven safe.
          return true;
        }
      },
    },
  };
}

/**
 * Open exactly one connection, run the caller's work, and close it. On an
 * open/credential failure the caller gets a stable code and no session; a
 * thrown callback still closes the transport before propagating.
 */
export async function withMcpConnection<T>(
  input: McpConnectionInput,
  use: (connection: OpenedMcpConnection) => Promise<T>,
): Promise<McpConnectionOutcome<T>> {
  const opened = await openMcpConnection(input);
  if (!opened.ok) return opened;
  try {
    return { ok: true, value: await use(opened.value) };
  } finally {
    await opened.value.close();
  }
}
