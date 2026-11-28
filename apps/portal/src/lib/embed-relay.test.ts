import { describe, expect, it, vi } from 'vitest';
import {
  createRelayDelivery,
  EMBED_RELAY_TOKEN_MAX_LENGTH,
  isValidEmbedRelayToken,
  parseEmbedRelayEndpoint,
  readEmbedRelayConfig,
} from './embed-relay';

describe('parseEmbedRelayEndpoint', () => {
  it('accepts the compiled v2 route', () => {
    expect(parseEmbedRelayEndpoint('https://relay.example.com/v2/sessions')).toEqual({
      endpoint: 'https://relay.example.com/v2/sessions',
    });
  });

  it('canonicalizes the default and explicit ports', () => {
    expect(parseEmbedRelayEndpoint('https://relay.example.com:443/v2/sessions')).toEqual({
      endpoint: 'https://relay.example.com/v2/sessions',
    });
    expect(parseEmbedRelayEndpoint('https://relay.example.com:8443/v2/sessions')).toEqual({
      endpoint: 'https://relay.example.com:8443/v2/sessions',
    });
  });

  it('rejects the legacy v1 raw route and every other path', () => {
    for (const endpoint of [
      'https://relay.example.com/v1/sessions',
      'http://localhost:8787/v1/sessions',
      'https://relay.example.com/v1/sessions/extra',
      'https://relay.example.com/v3/sessions',
      'https://relay.example.com/',
      'https://relay.example.com/v2/sessions/',
      'https://relay.example.com/v2/sessions/session-1',
    ]) {
      expect(parseEmbedRelayEndpoint(endpoint)).toBeNull();
    }
  });

  it('allows plain HTTP only for the exact loopback hosts', () => {
    for (const endpoint of [
      'http://localhost:8787/v2/sessions',
      'http://127.0.0.1:8787/v2/sessions',
      'http://127.42.0.9:8787/v2/sessions',
      'http://[::1]:8787/v2/sessions',
    ]) {
      expect(parseEmbedRelayEndpoint(endpoint)?.endpoint).toBe(endpoint);
    }

    expect(parseEmbedRelayEndpoint('http://relay.example.com/v2/sessions')).toBeNull();
    expect(parseEmbedRelayEndpoint('http://192.168.1.10:8787/v2/sessions')).toBeNull();
    expect(parseEmbedRelayEndpoint('http://localhost.evil.example/v2/sessions')).toBeNull();
  });

  it('rejects non-absolute, credentialed, queried, fragmented, and off-path URLs', () => {
    for (const endpoint of [
      'relay.example.com/v2/sessions',
      '/v2/sessions',
      'https://user:secret@relay.example.com/v2/sessions',
      'https://user@relay.example.com/v2/sessions',
      'https://relay.example.com/v2/sessions?token=read',
      'https://relay.example.com/v2/sessions#read',
      'https://*.example.com/v2/sessions',
      'ftp://relay.example.com/v2/sessions',
      ' https://relay.example.com/v2/sessions',
      'https://relay.example.com/v2/sessions ',
      `https://relay.example.com/${'a'.repeat(2_048)}`,
    ]) {
      expect(parseEmbedRelayEndpoint(endpoint)).toBeNull();
    }
  });
});

describe('isValidEmbedRelayToken', () => {
  it('accepts a nonempty single visible header token', () => {
    expect(isValidEmbedRelayToken('ingest_0123456789')).toBe(true);
    expect(isValidEmbedRelayToken('a-b_c.d~e+/f=')).toBe(true);
  });

  it('rejects empty, whitespace, control, non-ASCII, and oversized tokens', () => {
    for (const token of [
      '',
      ' leading',
      'trailing ',
      'two words',
      'line\nbreak',
      'carriage\rreturn',
      'tab\tseparated',
      'nul\u0000byte',
      'caf\u00e9',
      'a'.repeat(EMBED_RELAY_TOKEN_MAX_LENGTH + 1),
    ]) {
      expect(isValidEmbedRelayToken(token)).toBe(false);
    }
  });
});

describe('readEmbedRelayConfig', () => {
  const valid = {
    endpoint: 'https://relay.example.com/v2/sessions',
    token: 'ingest-secret',
  };

  it('treats a script with no relay attributes as the default local download', () => {
    expect(readEmbedRelayConfig({})).toEqual({ status: 'unconfigured' });
    expect(readEmbedRelayConfig({ dataset: { highliteKey: `pk_${'c'.repeat(24)}` } })).toEqual({
      status: 'unconfigured',
    });
  });

  it('reads the v2 pair from attributes', () => {
    expect(
      readEmbedRelayConfig({
        getAttribute: (name) =>
          name === 'data-highlite-relay-endpoint'
            ? valid.endpoint
            : name === 'data-highlite-relay-token'
              ? valid.token
              : null,
      }),
    ).toEqual({
      status: 'configured',
      relay: { endpoint: valid.endpoint, token: valid.token, autoUpload: false },
    });
  });

  it('reads the v2 pair from dataset', () => {
    expect(
      readEmbedRelayConfig({
        dataset: {
          highliteRelayEndpoint: valid.endpoint,
          highliteRelayToken: valid.token,
        },
      }),
    ).toEqual({
      status: 'configured',
      relay: { endpoint: valid.endpoint, token: valid.token, autoUpload: false },
    });
  });

  it('rejects a half-configured, malformed, or legacy v1 pair without echoing values', () => {
    const cases: Array<Record<string, string>> = [
      { endpoint: valid.endpoint },
      { token: valid.token },
      { endpoint: '', token: valid.token },
      { endpoint: valid.endpoint, token: '' },
      { endpoint: 'http://relay.example.com/v2/sessions', token: valid.token },
      { endpoint: 'https://relay.example.com/v2/sessions?read=1', token: valid.token },
      { endpoint: 'https://relay.example.com/v3/sessions', token: valid.token },
      { endpoint: 'https://relay.example.com/v1/sessions', token: valid.token },
      { endpoint: 'http://localhost:8787/v1/sessions', token: valid.token },
      { endpoint: 'https://relay.example.com/', token: valid.token },
      { endpoint: valid.endpoint, token: 'two words' },
      { endpoint: valid.endpoint, token: 'secret\nsecond-header' },
    ];

    for (const attributes of cases) {
      const result = readEmbedRelayConfig({
        getAttribute: (name) => {
          if (name === 'data-highlite-relay-endpoint') return attributes.endpoint ?? null;
          if (name === 'data-highlite-relay-token') return attributes.token ?? null;
          return null;
        },
      });
      expect(result).toEqual({ status: 'invalid' });
      expect(JSON.stringify(result)).not.toContain(valid.endpoint);
      expect(JSON.stringify(result)).not.toContain('secret');
    }
  });
});

describe('createRelayDelivery', () => {
  it('uploads the processed compiled bundle with comments and a signal', async () => {
    const upload = vi.fn(async () => ({
      sessionId: 'session-1',
      status: 'ready',
      // Read links are deliberately ignored and never returned by the adapter.
      statusUrl: '/v2/sessions/session-1',
      bundleUrl: '/v2/sessions/session-1/bundle.zip',
    }));
    const signal = new AbortController().signal;
    const extraFiles = { 'comments.txt': new Blob(['context']) };

    const delivery = createRelayDelivery({ upload });

    await expect(delivery.send(extraFiles, signal)).resolves.toBeUndefined();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith({ extraFiles, signal });
  });

  it('passes an undefined extra-files value through unchanged', async () => {
    const upload = vi.fn(async () => ({ sessionId: 'session-1', status: 'ready' }));
    const signal = new AbortController().signal;

    await createRelayDelivery({ upload }).send(undefined, signal);

    expect(upload).toHaveBeenCalledWith({ extraFiles: undefined, signal });
  });

  it('fails unless the relay reports the capture as ready', async () => {
    const signal = new AbortController().signal;

    for (const status of ['processing', 'queued', 'accepted', 'failed', 'READY', '']) {
      const upload = vi.fn(async () => ({ sessionId: 'session-1', status }));
      await expect(createRelayDelivery({ upload }).send(undefined, signal)).rejects.toThrow(
        'The relay did not accept the capture.',
      );
    }
  });

  it('propagates an upload failure without transforming it', async () => {
    const signal = new AbortController().signal;
    const upload = vi.fn(async () => {
      throw new Error('network unavailable');
    });

    await expect(createRelayDelivery({ upload }).send(undefined, signal)).rejects.toThrow(
      'network unavailable',
    );
  });
});
