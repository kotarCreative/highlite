import { afterEach, describe, expect, test } from 'vitest';

import {
  INTEGRATION_SECRET_KEY_ENV,
  IntegrationSecretError,
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  integrationSecretAad,
  isIntegrationSecretStorageConfigured,
  loadIntegrationSecretKey,
  parseStoredSecret,
  readIntegrationSecretKeyBytes,
} from './integrationSecrets';

function keyBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(32);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (index * 11 + 5) % 256;
  }
  return bytes;
}

function toBase64(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function toBase64Url(bytes: Uint8Array<ArrayBuffer>): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function testKey(): Promise<CryptoKey> {
  process.env[INTEGRATION_SECRET_KEY_ENV] = toBase64(keyBytes());
  const key = await loadIntegrationSecretKey();
  if (key === null) {
    throw new Error('Expected a valid test key');
  }
  return key;
}

afterEach(() => {
  delete process.env[INTEGRATION_SECRET_KEY_ENV];
});

describe('integration credential encryption', () => {
  test('fails closed without a configured 32-byte key', async () => {
    expect(readIntegrationSecretKeyBytes()).toBeNull();
    expect(isIntegrationSecretStorageConfigured()).toBe(false);
    expect(await loadIntegrationSecretKey()).toBeNull();

    process.env[INTEGRATION_SECRET_KEY_ENV] = toBase64(new Uint8Array(16));
    expect(readIntegrationSecretKeyBytes()).toBeNull();
    expect(isIntegrationSecretStorageConfigured()).toBe(false);

    process.env[INTEGRATION_SECRET_KEY_ENV] = 'not base64 at all !';
    expect(readIntegrationSecretKeyBytes()).toBeNull();

    delete process.env[INTEGRATION_SECRET_KEY_ENV];
  });

  test('accepts standard base64 and base64url keys', async () => {
    for (const encoded of [toBase64(keyBytes()), toBase64Url(keyBytes())]) {
      process.env[INTEGRATION_SECRET_KEY_ENV] = encoded;
      expect(readIntegrationSecretKeyBytes()).not.toBeNull();
      expect(isIntegrationSecretStorageConfigured()).toBe(true);
    }
    delete process.env[INTEGRATION_SECRET_KEY_ENV];
  });

  test('round-trips a secret bound to its provider and organization', async () => {
    const key = await testKey();
    const aad = integrationSecretAad('openai', 'org_alpha');
    const encrypted = await encryptIntegrationSecret(
      key,
      JSON.stringify({ apiKey: 'sk-test-value' }),
      aad,
    );
    expect(encrypted.keyVersion).toBe('v1');
    expect(encrypted.ciphertext).not.toContain('sk-test-value');

    const plaintext = await decryptIntegrationSecret(key, encrypted, aad);
    expect(parseStoredSecret(plaintext)).toEqual({ apiKey: 'sk-test-value' });
  });

  test('uses a random IV for each encryption', async () => {
    const key = await testKey();
    const aad = integrationSecretAad('openai', 'org_alpha');
    const first = await encryptIntegrationSecret(key, 'one', aad);
    const second = await encryptIntegrationSecret(key, 'one', aad);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  test('rejects tampering, a different provider, a different organization, and a different key', async () => {
    const key = await testKey();
    const encrypted = await encryptIntegrationSecret(
      key,
      JSON.stringify({ apiKey: 'sk-test-value' }),
      integrationSecretAad('openai', 'org_alpha'),
    );

    await expect(
      decryptIntegrationSecret(key, encrypted, integrationSecretAad('anthropic', 'org_alpha')),
    ).rejects.toBeInstanceOf(IntegrationSecretError);
    await expect(
      decryptIntegrationSecret(key, encrypted, integrationSecretAad('openai', 'org_beta')),
    ).rejects.toBeInstanceOf(IntegrationSecretError);

    const tampered = {
      ...encrypted,
      ciphertext: `${encrypted.ciphertext.slice(0, -4)}AAAA`,
    };
    await expect(
      decryptIntegrationSecret(key, tampered, integrationSecretAad('openai', 'org_alpha')),
    ).rejects.toBeInstanceOf(IntegrationSecretError);

    process.env[INTEGRATION_SECRET_KEY_ENV] = toBase64(new Uint8Array(32).fill(9));
    const otherKey = await loadIntegrationSecretKey();
    expect(otherKey).not.toBeNull();
    await expect(
      decryptIntegrationSecret(otherKey!, encrypted, integrationSecretAad('openai', 'org_alpha')),
    ).rejects.toBeInstanceOf(IntegrationSecretError);
  });

  test('rejects malformed stored values and JSON', async () => {
    const key = await testKey();
    const aad = integrationSecretAad('openai', 'org_alpha');

    await expect(
      decryptIntegrationSecret(key, { keyVersion: 'v1', iv: '', ciphertext: '' }, aad),
    ).rejects.toBeInstanceOf(IntegrationSecretError);
    await expect(
      decryptIntegrationSecret(key, { keyVersion: 'v2', iv: 'AAAA', ciphertext: 'AAAA' }, aad),
    ).rejects.toBeInstanceOf(IntegrationSecretError);

    expect(() => parseStoredSecret('not json')).toThrow(IntegrationSecretError);
    expect(() => parseStoredSecret('{"apiKey":42}')).toThrow(IntegrationSecretError);
    expect(() => parseStoredSecret('[]')).toThrow(IntegrationSecretError);
  });
});
