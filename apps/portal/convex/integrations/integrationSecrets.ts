/**
 * Encryption for stored third-party credentials.
 *
 * Credentials are encrypted with AES-256-GCM in a server action before they
 * reach the database. The key comes from the Convex deployment environment and
 * never leaves the server. Ciphertext is bound to the provider and the Better
 * Auth organization with additional authenticated data, so a copied row cannot
 * be replayed for another tenant or provider.
 *
 * This module never logs or returns plaintext on failure. Missing or malformed
 * deployment configuration fails closed.
 */

export const INTEGRATION_SECRET_KEY_ENV = 'HIGHLITE_INTEGRATION_SECRET_KEY';
export const INTEGRATION_SECRET_KEY_VERSION = 'v1';
export const INTEGRATION_SECRET_KEY_BYTES = 32;

const IV_BYTES = 12;
const GCM_TAG_BITS = 128;
const AAD_DOMAIN = 'highlite.integration-credential.v1';

export type EncryptedIntegrationSecret = {
  keyVersion: string;
  iv: string;
  ciphertext: string;
};

export class IntegrationSecretError extends Error {
  constructor() {
    super('The stored integration credential could not be read.');
    this.name = 'IntegrationSecretError';
  }
}

function bytesToBase64(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function normalizeBase64(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const remainder = normalized.length % 4;
  return remainder === 0 ? normalized : normalized + '='.repeat(4 - remainder);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(normalizeBase64(value));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Read and decode the deployment key. Returns `null` when it is absent or not
 * exactly 32 bytes; callers surface a configuration error, not a credential
 * error, and never include the environment value.
 */
export function readIntegrationSecretKeyBytes(): Uint8Array<ArrayBuffer> | null {
  const raw = process.env[INTEGRATION_SECRET_KEY_ENV];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const bytes = base64ToBytes(raw.trim());
  if (bytes === null || bytes.length !== INTEGRATION_SECRET_KEY_BYTES) {
    return null;
  }
  return bytes;
}

export function isIntegrationSecretStorageConfigured(): boolean {
  return readIntegrationSecretKeyBytes() !== null;
}

/** Import the deployment key for AES-GCM use. Returns `null` when unconfigured. */
export async function loadIntegrationSecretKey(): Promise<CryptoKey | null> {
  const bytes = readIntegrationSecretKeyBytes();
  if (bytes === null) {
    return null;
  }
  try {
    return await crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ]);
  } catch {
    return null;
  }
}

/** AAD binds ciphertext to one provider inside one Better Auth organization. */
export function integrationSecretAad(providerId: string, orgId: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode([AAD_DOMAIN, providerId, orgId].join('\n'));
}

export async function encryptIntegrationSecret(
  key: CryptoKey,
  plaintext: string,
  aad: Uint8Array<ArrayBuffer>,
): Promise<EncryptedIntegrationSecret> {
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: GCM_TAG_BITS },
    key,
    encoded,
  );

  return {
    keyVersion: INTEGRATION_SECRET_KEY_VERSION,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptIntegrationSecret(
  key: CryptoKey,
  encrypted: EncryptedIntegrationSecret,
  aad: Uint8Array<ArrayBuffer>,
): Promise<string> {
  if (encrypted.keyVersion !== INTEGRATION_SECRET_KEY_VERSION) {
    throw new IntegrationSecretError();
  }

  const iv = base64ToBytes(encrypted.iv);
  const ciphertext = base64ToBytes(encrypted.ciphertext);
  if (iv === null || ciphertext === null || iv.length !== IV_BYTES || ciphertext.length === 0) {
    throw new IntegrationSecretError();
  }

  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: GCM_TAG_BITS },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new IntegrationSecretError();
  }
}

/** Parse and validate the decrypted JSON secret map. */
export function parseStoredSecret(plaintext: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new IntegrationSecretError();
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new IntegrationSecretError();
  }

  const secret: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string' || key.length === 0) {
      throw new IntegrationSecretError();
    }
    Object.defineProperty(secret, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return secret;
}
