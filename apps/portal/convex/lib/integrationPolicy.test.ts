import { describe, expect, test } from 'vitest';

import {
  MAX_INTEGRATION_LABEL_LENGTH,
  MAX_INTEGRATION_SECRET_VALUE_LENGTH,
  normalizeIntegrationLabel,
  normalizeProviderConfig,
  normalizeSecretInput,
  toIntegrationCatalogEntry,
} from './integrationPolicy';
import type { IntegrationProviderDefinition } from './integrationPolicy';

function fakeProvider(
  overrides: Partial<IntegrationProviderDefinition> = {},
): IntegrationProviderDefinition {
  return {
    id: 'fake',
    name: 'Fake',
    category: 'ai',
    description: 'A fake provider.',
    docsUrl: 'https://example.com/docs',
    authKind: 'api-key',
    secretFields: [{ key: 'apiKey', label: 'API key' }],
    configFields: [
      { key: 'model', label: 'Model', kind: 'text', required: false, defaultValue: 'default' },
      {
        key: 'region',
        label: 'Region',
        kind: 'select',
        required: false,
        options: [
          { value: 'us', label: 'US' },
          { value: 'eu', label: 'EU' },
        ],
      },
    ],
    capabilities: ['text.generate'],
    testConnection: async () => ({ ok: true, message: 'ok' }),
    ...overrides,
  };
}

describe('integration label policy', () => {
  test('trims and bounds the label', () => {
    expect(normalizeIntegrationLabel('  OpenAI  ')).toEqual({ ok: true, value: 'OpenAI' });
    expect(normalizeIntegrationLabel('')).toMatchObject({ ok: false, code: 'invalid_name' });
    expect(normalizeIntegrationLabel(' '.repeat(3))).toMatchObject({
      ok: false,
      code: 'invalid_name',
    });
    expect(normalizeIntegrationLabel('x'.repeat(MAX_INTEGRATION_LABEL_LENGTH + 1))).toMatchObject({
      ok: false,
      code: 'invalid_name',
    });
    expect(normalizeIntegrationLabel('bad\u0000name')).toMatchObject({
      ok: false,
      code: 'invalid_name',
    });
  });
});

describe('provider config policy', () => {
  const provider = fakeProvider();

  test('applies defaults and trims known values only', () => {
    expect(normalizeProviderConfig(provider, {})).toEqual({
      ok: true,
      value: { model: 'default' },
    });
    expect(normalizeProviderConfig(provider, { model: ' gpt ', region: 'eu' })).toEqual({
      ok: true,
      value: { model: 'gpt', region: 'eu' },
    });
  });

  test('rejects unknown, invalid-select, oversized, and control-character values', () => {
    expect(normalizeProviderConfig(provider, { apiKey: 'not-allowed' })).toMatchObject({
      ok: false,
      code: 'invalid_config',
    });
    expect(normalizeProviderConfig(provider, { region: 'mars' })).toMatchObject({
      ok: false,
      code: 'invalid_config',
    });
    expect(normalizeProviderConfig(provider, { model: 'x'.repeat(513) })).toMatchObject({
      ok: false,
      code: 'invalid_config',
    });
    expect(normalizeProviderConfig(provider, { model: 'bad\u0007value' })).toMatchObject({
      ok: false,
      code: 'invalid_config',
    });
    expect(normalizeProviderConfig(provider, null)).toMatchObject({
      ok: false,
      code: 'invalid_config',
    });
  });

  test('rejects a required field that is missing', () => {
    const required = fakeProvider({
      configFields: [{ key: 'project', label: 'Project', kind: 'text', required: true }],
    });
    expect(normalizeProviderConfig(required, {})).toMatchObject({
      ok: false,
      code: 'invalid_config',
    });
    expect(normalizeProviderConfig(required, { project: 'team' })).toEqual({
      ok: true,
      value: { project: 'team' },
    });
  });
});

describe('secret policy', () => {
  const provider = fakeProvider();

  test('trims, requires, and never echoes the credential', () => {
    expect(normalizeSecretInput(provider, { apiKey: '  sk-test  ' })).toEqual({
      ok: true,
      value: { apiKey: 'sk-test' },
    });
    expect(normalizeSecretInput(provider, {})).toEqual({
      ok: false,
      code: 'invalid_credential',
      message: 'API key is required.',
    });
    expect(normalizeSecretInput(provider, { apiKey: '' })).toMatchObject({
      ok: false,
      code: 'invalid_credential',
    });
    expect(normalizeSecretInput(provider, { other: 'value' })).toMatchObject({
      ok: false,
      code: 'invalid_credential',
    });
    expect(normalizeSecretInput(provider, { apiKey: 'bad\u0000value' })).toMatchObject({
      ok: false,
      code: 'invalid_credential',
    });
    expect(
      normalizeSecretInput(provider, {
        apiKey: 'x'.repeat(MAX_INTEGRATION_SECRET_VALUE_LENGTH + 1),
      }),
    ).toMatchObject({ ok: false, code: 'invalid_credential' });
  });
});

describe('catalog projection', () => {
  test('returns only non-secret metadata with stable nulls', () => {
    const entry = toIntegrationCatalogEntry(fakeProvider());
    expect(entry).toMatchObject({
      id: 'fake',
      name: 'Fake',
      category: 'ai',
      authKind: 'api-key',
      allowCustomLabel: true,
      connectable: true,
      allowMultiple: false,
      capabilities: ['text.generate'],
    });
    expect(entry.secretFields).toEqual([
      { key: 'apiKey', label: 'API key', kind: 'password', placeholder: null, help: null },
    ]);
    expect(entry.configFields[0]).toMatchObject({
      key: 'model',
      defaultValue: 'default',
      placeholder: null,
      help: null,
      options: [],
    });
    expect(JSON.stringify(entry)).not.toContain('secretValue');
  });
});
