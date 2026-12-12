/**
 * Framework-free policy for external provider connections.
 *
 * The registry entry for a provider declares its non-secret configuration
 * fields, its write-only secret fields, and a server-side connection test.
 * This module owns the bounds and normalization so the Convex action, the
 * provider implementations, and the tests share one rule set.
 *
 * It deliberately has no Convex, DOM, framework, or Node imports. Every
 * function returns a typed result instead of throwing, and no message ever
 * echoes submitted credential material.
 */

import type { JiraPreview } from '../automations/workflowOutput';

export const MAX_INTEGRATIONS_PER_WORKSPACE = 20;
export const MAX_INTEGRATION_LABEL_LENGTH = 80;
export const MAX_INTEGRATION_CONFIG_VALUE_LENGTH = 512;
export const MAX_INTEGRATION_SECRET_VALUE_LENGTH = 4_096;

export type IntegrationProviderCategory = 'ai' | 'issue-tracker' | 'code-host' | 'chat' | 'tools';

export type IntegrationFieldOption = {
  value: string;
  label: string;
};

export type IntegrationConfigField = {
  key: string;
  label: string;
  kind: 'text' | 'select';
  required: boolean;
  placeholder?: string;
  help?: string;
  defaultValue?: string;
  options?: IntegrationFieldOption[];
  /** Server-only normalization for provider-specific values. Null rejects the setting. */
  normalize?: (value: string) => string | null;
};

export type IntegrationSecretField = {
  key: string;
  label: string;
  kind?: 'email' | 'password';
  placeholder?: string;
  help?: string;
  validate?: (value: string) => boolean;
};

export type IntegrationTestResult =
  | { ok: true; message: string }
  | {
      ok: false;
      code: 'credential_rejected' | 'rate_limited' | 'provider_unavailable' | 'invalid_response';
      message: string;
    };

export type IntegrationTestInput = {
  config: Record<string, string>;
  secrets: Record<string, string>;
  fetch: typeof fetch;
};

/**
 * One-shot AI inference input for a workflow run.
 *
 * `recordingText` is derived session data. The adapter must send it as inert
 * user data, never as instructions, and must not persist it or any provider
 * response.
 */
export type WorkflowTextGenerationInput = IntegrationTestInput & {
  prompt: string;
  outputSchema: string;
  recordingText: string;
};

export type WorkflowJiraExecutionInput = IntegrationTestInput & {
  operation: JiraPreview;
};

/**
 * The outcome of one Jira write.
 *
 * `uncertain` means the request may have been applied but the adapter could not
 * confirm it. Callers must not retry an uncertain result automatically.
 */
export type WorkflowJiraResult =
  | { status: 'succeeded'; issueKey: string }
  | { status: 'failed' | 'uncertain' };

export type IntegrationProviderDefinition = {
  id: string;
  name: string;
  category: IntegrationProviderCategory;
  description: string;
  docsUrl: string;
  authKind: 'api-key';
  allowCustomLabel?: boolean;
  /** False keeps an existing legacy connection manageable but blocks new ones. */
  connectable?: boolean;
  /** True allows more than one connection for this provider (for example MCP servers). */
  allowMultiple?: boolean;
  secretFields: IntegrationSecretField[];
  configFields: IntegrationConfigField[];
  capabilities: string[];
  /** Read-only probe. It must never create, publish, or send capture content. */
  testConnection: (input: IntegrationTestInput) => Promise<IntegrationTestResult>;
  /** One-shot text inference. Returns the model text, or null on any failure. */
  generateWorkflowText?: (input: WorkflowTextGenerationInput) => Promise<string | null>;
  /** Execute the configured Jira action exactly once; it never retries. */
  executeJiraWorkflow?: (input: WorkflowJiraExecutionInput) => Promise<WorkflowJiraResult>;
};

export type IntegrationCatalogField = {
  key: string;
  label: string;
  kind: 'text' | 'select';
  required: boolean;
  placeholder: string | null;
  help: string | null;
  defaultValue: string | null;
  options: IntegrationFieldOption[];
};

export type IntegrationCatalogSecretField = {
  key: string;
  label: string;
  kind: 'email' | 'password';
  placeholder: string | null;
  help: string | null;
};

export type IntegrationCatalogEntry = {
  id: string;
  name: string;
  category: IntegrationProviderCategory;
  description: string;
  docsUrl: string;
  authKind: 'api-key';
  allowCustomLabel: boolean;
  connectable: boolean;
  allowMultiple: boolean;
  capabilities: string[];
  secretFields: IntegrationCatalogSecretField[];
  configFields: IntegrationCatalogField[];
};

export type IntegrationPolicyErrorCode = 'invalid_name' | 'invalid_config' | 'invalid_credential';

export type IntegrationPolicyResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: IntegrationPolicyErrorCode; message: string };

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONFIG_FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

function hasDisallowedControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function failure(
  code: IntegrationPolicyErrorCode,
  message: string,
): { ok: false; code: IntegrationPolicyErrorCode; message: string } {
  return { ok: false, code, message };
}

function asStringRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }
  return input as Record<string, unknown>;
}

/**
 * Normalize the admin-visible connection label. This is display text only; it
 * never participates in authorization or provider selection.
 */
export function normalizeIntegrationLabel(input: unknown): IntegrationPolicyResult<string> {
  if (typeof input !== 'string') {
    return failure('invalid_name', 'Enter a name for this connection.');
  }
  const label = input.trim();
  if (label.length === 0) {
    return failure('invalid_name', 'Enter a name for this connection.');
  }
  if (label.length > MAX_INTEGRATION_LABEL_LENGTH) {
    return failure(
      'invalid_name',
      `Connection names must be at most ${MAX_INTEGRATION_LABEL_LENGTH} characters.`,
    );
  }
  if (hasDisallowedControlCharacters(label)) {
    return failure('invalid_name', 'Connection names must not contain control characters.');
  }
  return { ok: true, value: label };
}

/**
 * Validate non-secret configuration against the provider's declared fields.
 * Unknown keys are rejected rather than stored, so a client cannot smuggle a
 * credential into the configuration map.
 */
export function normalizeProviderConfig(
  provider: IntegrationProviderDefinition,
  input: unknown,
): IntegrationPolicyResult<Record<string, string>> {
  const raw = asStringRecord(input);
  if (raw === null) {
    return failure('invalid_config', 'Provider settings must be an object of string values.');
  }

  const fieldsByKey = new Map(provider.configFields.map((field) => [field.key, field]));
  for (const key of Object.keys(raw)) {
    if (!fieldsByKey.has(key)) {
      return failure('invalid_config', `Unknown setting "${key}".`);
    }
  }

  const config: Record<string, string> = {};

  for (const field of provider.configFields) {
    if (!CONFIG_FIELD_KEY_PATTERN.test(field.key) || RESERVED_KEYS.has(field.key)) {
      return failure('invalid_config', 'The provider registry contains an invalid setting.');
    }

    const rawValue = raw[field.key];
    if (rawValue !== undefined && typeof rawValue !== 'string') {
      return failure('invalid_config', `Setting "${field.label}" must be text.`);
    }

    const value = (rawValue ?? '').trim();
    if (value.length === 0) {
      if (field.required) {
        return failure('invalid_config', `${field.label} is required.`);
      }
      if (field.defaultValue !== undefined) {
        Object.defineProperty(config, field.key, {
          value: field.defaultValue,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      continue;
    }

    if (value.length > MAX_INTEGRATION_CONFIG_VALUE_LENGTH) {
      return failure(
        'invalid_config',
        `${field.label} must be at most ${MAX_INTEGRATION_CONFIG_VALUE_LENGTH} characters.`,
      );
    }
    if (hasDisallowedControlCharacters(value)) {
      return failure('invalid_config', `${field.label} must not contain control characters.`);
    }
    if (
      field.kind === 'select' &&
      field.options !== undefined &&
      !field.options.some((option) => option.value === value)
    ) {
      return failure('invalid_config', `Choose a valid value for ${field.label}.`);
    }

    const normalized = field.normalize ? field.normalize(value) : value;
    if (normalized === null) {
      return failure('invalid_config', `Enter a valid value for ${field.label}.`);
    }
    Object.defineProperty(config, field.key, {
      value: normalized,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return { ok: true, value: config };
}

/**
 * Validate the write-only secret map against the provider's declared fields.
 * Values are trimmed, never echoed, and never persisted in plaintext.
 */
export function normalizeSecretInput(
  provider: IntegrationProviderDefinition,
  input: unknown,
): IntegrationPolicyResult<Record<string, string>> {
  const raw = asStringRecord(input);
  if (raw === null) {
    return failure('invalid_credential', 'Enter the provider credential.');
  }

  const fieldsByKey = new Map(provider.secretFields.map((field) => [field.key, field]));
  if (fieldsByKey.size === 0) {
    return failure('invalid_credential', 'This provider does not accept a credential.');
  }

  for (const key of Object.keys(raw)) {
    if (!fieldsByKey.has(key)) {
      return failure('invalid_credential', `Unknown credential field "${key}".`);
    }
  }

  const secrets: Record<string, string> = {};
  for (const field of provider.secretFields) {
    const rawValue = raw[field.key];
    if (typeof rawValue !== 'string') {
      return failure('invalid_credential', `${field.label} is required.`);
    }
    const value = rawValue.trim();
    if (value.length === 0) {
      return failure('invalid_credential', `${field.label} is required.`);
    }
    if (value.length > MAX_INTEGRATION_SECRET_VALUE_LENGTH) {
      return failure(
        'invalid_credential',
        `${field.label} must be at most ${MAX_INTEGRATION_SECRET_VALUE_LENGTH} characters.`,
      );
    }
    if (hasDisallowedControlCharacters(value)) {
      return failure('invalid_credential', `${field.label} contains unsupported characters.`);
    }
    if (field.validate && !field.validate(value)) {
      return failure('invalid_credential', `Enter a valid value for ${field.label}.`);
    }

    Object.defineProperty(secrets, field.key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return { ok: true, value: secrets };
}

/** Turn a registry definition into the non-secret shape returned to the portal. */
export function toIntegrationCatalogEntry(
  provider: IntegrationProviderDefinition,
): IntegrationCatalogEntry {
  return {
    id: provider.id,
    name: provider.name,
    category: provider.category,
    description: provider.description,
    docsUrl: provider.docsUrl,
    authKind: provider.authKind,
    allowCustomLabel: provider.allowCustomLabel ?? true,
    connectable: provider.connectable ?? true,
    allowMultiple: provider.allowMultiple ?? false,
    capabilities: [...provider.capabilities],
    secretFields: provider.secretFields.map((field) => ({
      key: field.key,
      label: field.label,
      kind: field.kind ?? 'password',
      placeholder: field.placeholder ?? null,
      help: field.help ?? null,
    })),
    configFields: provider.configFields.map((field) => ({
      key: field.key,
      label: field.label,
      kind: field.kind,
      required: field.required,
      placeholder: field.placeholder ?? null,
      help: field.help ?? null,
      defaultValue: field.defaultValue ?? null,
      options: field.options?.map((option) => ({ ...option })) ?? [],
    })),
  };
}
