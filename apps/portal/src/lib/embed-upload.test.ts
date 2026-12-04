import { describe, expect, it } from 'vitest';
import {
  EMBED_UPLOAD_TOKEN_MAX_LENGTH,
  isValidEmbedUploadToken,
  parseEmbedUploadEndpoint,
  readEmbedUploadConfig,
  readRequiredEmbedUploadConfig,
} from './embed-upload';

const KEY = `pk_${'a'.repeat(24)}`;
const valid = {
  endpoint: 'https://project.convex.site/api/capture-upload',
  token: `s1_${KEY}_${'A'.repeat(43)}`,
};

function scriptWith(attributes: Record<string, string>) {
  return {
    getAttribute: (name: string) => attributes[name.replace(/^data-highlite-/, '')] ?? null,
  };
}

describe('parseEmbedUploadEndpoint', () => {
  it('accepts the exact raw-source route and canonicalizes its port', () => {
    expect(parseEmbedUploadEndpoint('https://project.convex.site/api/capture-upload')).toEqual({
      endpoint: 'https://project.convex.site/api/capture-upload',
    });
    expect(parseEmbedUploadEndpoint('https://project.convex.site:443/api/capture-upload')).toEqual({
      endpoint: 'https://project.convex.site/api/capture-upload',
    });
  });

  it('allows plain HTTP only for exact loopback hosts', () => {
    for (const endpoint of [
      'http://localhost:3211/api/capture-upload',
      'http://127.0.0.1:3211/api/capture-upload',
      'http://127.42.0.9:3211/api/capture-upload',
      'http://[::1]:3211/api/capture-upload',
    ]) {
      expect(parseEmbedUploadEndpoint(endpoint)?.endpoint).toBe(endpoint);
    }
    expect(parseEmbedUploadEndpoint('http://project.convex.site/api/capture-upload')).toBeNull();
    expect(parseEmbedUploadEndpoint('http://192.168.1.10:3211/api/capture-upload')).toBeNull();
  });

  it('rejects every other path, trailing slash, credentials, query, fragment, and whitespace', () => {
    for (const endpoint of [
      'https://project.convex.site/api/capture-upload/',
      'https://project.convex.site/api/capture-upload/extra',
      'https://project.convex.site/api/other',
      'https://project.convex.site/',
      'https://user:secret@project.convex.site/api/capture-upload',
      'https://project.convex.site/api/capture-upload?token=secret',
      'https://project.convex.site/api/capture-upload#read',
      'project.convex.site/api/capture-upload',
      '/api/capture-upload',
      ' https://project.convex.site/api/capture-upload',
      'https://project.convex.site/api/capture-upload ',
      `https://project.convex.site/${'a'.repeat(2_048)}`,
    ]) {
      expect(parseEmbedUploadEndpoint(endpoint)).toBeNull();
    }
  });
});

describe('isValidEmbedUploadToken', () => {
  it('accepts only the canonical site-scoped capability', () => {
    expect(isValidEmbedUploadToken(valid.token)).toBe(true);
    expect(isValidEmbedUploadToken(`s1_${`pk_${'b'.repeat(24)}`}_${'B'.repeat(43)}`)).toBe(true);
  });

  it('rejects old global tokens, placeholders, short, padded, and oversized values', () => {
    for (const token of [
      '',
      'A'.repeat(31),
      'A'.repeat(32),
      'REPLACE_WITH_YOUR_INGEST_TOKEN',
      `${valid.token}=`,
      `${valid.token}+`,
      `${valid.token}/`,
      ` ${valid.token}`,
      `${valid.token} `,
      `s1_${KEY}_${'A'.repeat(42)}`,
      `s1_${KEY}_${'A'.repeat(44)}`,
      `s1_pk_short_${'A'.repeat(43)}`,
      'A'.repeat(EMBED_UPLOAD_TOKEN_MAX_LENGTH + 1),
      'é'.repeat(32),
    ]) {
      expect(isValidEmbedUploadToken(token)).toBe(false);
    }
  });
});

describe('readRequiredEmbedUploadConfig', () => {
  it('requires both upload attributes and never accepts a relay as an alternative', () => {
    expect(readRequiredEmbedUploadConfig({})).toEqual({ status: 'missing' });
    expect(
      readRequiredEmbedUploadConfig(
        scriptWith({ 'upload-endpoint': valid.endpoint, 'upload-token': valid.token }),
      ),
    ).toEqual({ status: 'configured', upload: valid });
    expect(
      readRequiredEmbedUploadConfig(
        scriptWith({ key: KEY, 'upload-endpoint': valid.endpoint, 'upload-token': valid.token }),
      ),
    ).toEqual({ status: 'configured', upload: valid });

    expect(
      readRequiredEmbedUploadConfig(
        scriptWith({
          'relay-endpoint': 'https://relay.example.com/v2/sessions',
          'relay-token': 'ingest-secret',
        }),
      ),
    ).toEqual({ status: 'relay-configured' });
    expect(readRequiredEmbedUploadConfig(scriptWith({ 'relay-endpoint': '' }))).toEqual({
      status: 'relay-configured',
    });
    expect(readRequiredEmbedUploadConfig({ dataset: { highliteRelayToken: '' } })).toEqual({
      status: 'relay-configured',
    });
    expect(
      readRequiredEmbedUploadConfig(
        scriptWith({
          'upload-endpoint': valid.endpoint,
          'upload-token': valid.token,
          'relay-endpoint': 'https://relay.example.com/v2/sessions',
          'relay-token': 'ingest-secret',
        }),
      ),
    ).toEqual({ status: 'relay-configured' });
  });

  it('rejects partial or malformed pairs without echoing values', () => {
    const cases: Array<Record<string, string>> = [
      { 'upload-endpoint': valid.endpoint },
      { 'upload-token': valid.token },
      { 'upload-endpoint': '', 'upload-token': valid.token },
      { 'upload-endpoint': valid.endpoint, 'upload-token': '' },
      { 'upload-endpoint': 'https://project.convex.site/api/other', 'upload-token': valid.token },
      { 'upload-endpoint': valid.endpoint, 'upload-token': 'too-short' },
      { 'upload-endpoint': valid.endpoint, 'upload-token': `${valid.token}=` },
    ];

    for (const attributes of cases) {
      const result = readRequiredEmbedUploadConfig(scriptWith(attributes));
      expect(result).toEqual({ status: 'invalid' });
      expect(JSON.stringify(result)).not.toContain(valid.endpoint);
      expect(JSON.stringify(result)).not.toContain(valid.token);
    }
  });

  it('rejects a valid-format capability minted for a different public key', () => {
    const foreignToken = `s1_${`pk_${'b'.repeat(24)}`}_${'B'.repeat(43)}`;

    expect(isValidEmbedUploadToken(foreignToken)).toBe(true);
    expect(
      readRequiredEmbedUploadConfig(
        scriptWith({
          key: KEY,
          'upload-endpoint': valid.endpoint,
          'upload-token': foreignToken,
        }),
      ),
    ).toEqual({ status: 'invalid' });
  });

  it('reads an unconfigured script without treating it as invalid', () => {
    expect(readEmbedUploadConfig({})).toEqual({ status: 'unconfigured' });
    expect(
      readEmbedUploadConfig(
        scriptWith({ 'upload-endpoint': valid.endpoint, 'upload-token': valid.token }),
      ),
    ).toEqual({ status: 'configured', upload: valid });
  });
});
