/**
 * Server-side provider registry for the portal integration framework.
 *
 * Adding a provider is intentionally one entry: metadata for the admin catalog,
 * the declared non-secret config and write-only secret fields, and a read-only
 * connection test. Credentials arrive here only after decryption in a server
 * action; they are never logged, returned, or persisted by this module.
 *
 * Keep provider endpoints fixed in code. A user-supplied base URL would turn
 * this read-only probe into an SSRF primitive, so custom endpoints are a
 * deliberate future provider rather than an admin setting.
 */

import type { IntegrationProviderDefinition, IntegrationTestResult } from './integrationPolicy';

const TEST_TIMEOUT_MS = 10_000;
const MAX_TEST_BODY_BYTES = 65_536;

function unavailable(message: string): IntegrationTestResult {
  return { ok: false, code: 'provider_unavailable', message };
}

async function readBoundedBody(response: Response): Promise<string | null> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_TEST_BODY_BYTES) {
    return null;
  }

  if (response.body === null) {
    return '';
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > MAX_TEST_BODY_BYTES) {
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

function modelCount(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const data = (payload as { data?: unknown }).data;
  return Array.isArray(data) ? data.length : null;
}

/**
 * Shared read-only probe for providers with a `GET /models` endpoint.
 *
 * Only the HTTP status and a model count are used. Upstream bodies are never
 * stored, returned, or included in an error message.
 */
async function probeModels(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<IntegrationTestResult> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers: { accept: 'application/json', ...headers },
      redirect: 'error',
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
  } catch {
    return unavailable('Could not reach the provider. Check your network and try again.');
  }

  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      code: 'credential_rejected',
      message: 'The provider rejected this credential.',
    };
  }
  if (response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      code: 'rate_limited',
      message: 'The provider is rate limiting connection tests. Try again shortly.',
    };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return unavailable(`The provider returned HTTP ${response.status}.`);
  }

  const text = await readBoundedBody(response);
  if (text === null) {
    return {
      ok: false,
      code: 'invalid_response',
      message: 'The provider returned an unexpected response.',
    };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return {
      ok: false,
      code: 'invalid_response',
      message: 'The provider returned an unexpected response.',
    };
  }

  const count = modelCount(payload);
  return {
    ok: true,
    message:
      count === null
        ? 'Credential accepted.'
        : `Credential accepted. ${count} model${count === 1 ? '' : 's'} available.`,
  };
}

const openai: IntegrationProviderDefinition = {
  id: 'openai',
  name: 'OpenAI',
  category: 'ai',
  description: 'Connect an OpenAI API key for model-backed analysis and drafting.',
  docsUrl: 'https://platform.openai.com/api-keys',
  authKind: 'api-key',
  secretFields: [
    {
      key: 'apiKey',
      label: 'API key',
      placeholder: 'sk-…',
      help: 'Stored encrypted. It is never shown again after you save it.',
    },
  ],
  configFields: [
    {
      key: 'defaultModel',
      label: 'Default model',
      kind: 'text',
      required: false,
      placeholder: 'gpt-4.1-mini',
      help: 'Optional. Used when an integration needs a model and no explicit one is chosen.',
    },
    {
      key: 'organization',
      label: 'Organization ID',
      kind: 'text',
      required: false,
      placeholder: 'org_…',
      help: 'Optional. Sent with OpenAI requests when set.',
    },
  ],
  capabilities: ['text.generate'],
  testConnection: async ({ config, secrets, fetch: fetchFn }) => {
    const apiKey = secrets.apiKey;
    if (!apiKey) {
      return {
        ok: false,
        code: 'credential_rejected',
        message: 'No API key was provided.',
      };
    }
    const headers: Record<string, string> = { authorization: `Bearer ${apiKey}` };
    if (config.organization) {
      headers['openai-organization'] = config.organization;
    }
    return await probeModels(fetchFn, 'https://api.openai.com/v1/models', headers);
  },
};

const anthropic: IntegrationProviderDefinition = {
  id: 'anthropic',
  name: 'Anthropic',
  category: 'ai',
  description: 'Connect an Anthropic API key for Claude-backed analysis and drafting.',
  docsUrl: 'https://console.anthropic.com/settings/keys',
  authKind: 'api-key',
  secretFields: [
    {
      key: 'apiKey',
      label: 'API key',
      placeholder: 'sk-ant-…',
      help: 'Stored encrypted. It is never shown again after you save it.',
    },
  ],
  configFields: [
    {
      key: 'defaultModel',
      label: 'Default model',
      kind: 'text',
      required: false,
      placeholder: 'claude-sonnet-4-5',
      help: 'Optional. Used when an integration needs a model and no explicit one is chosen.',
    },
  ],
  capabilities: ['text.generate'],
  testConnection: async ({ secrets, fetch: fetchFn }) => {
    const apiKey = secrets.apiKey;
    if (!apiKey) {
      return {
        ok: false,
        code: 'credential_rejected',
        message: 'No API key was provided.',
      };
    }
    return await probeModels(fetchFn, 'https://api.anthropic.com/v1/models', {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    });
  },
};

const PROVIDERS: readonly IntegrationProviderDefinition[] = [openai, anthropic];

export function listIntegrationProviders(): readonly IntegrationProviderDefinition[] {
  return PROVIDERS;
}

export function getIntegrationProvider(id: string): IntegrationProviderDefinition | null {
  return PROVIDERS.find((provider) => provider.id === id) ?? null;
}
