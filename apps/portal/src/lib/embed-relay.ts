import type { HighliteController, RelayOptions } from '@highlite/sdk';
import { normalizeEmbedOrigin } from '../../convex/lib/embedPolicy';

export const EMBED_RELAY_ENDPOINT_ATTRIBUTE = 'data-highlite-relay-endpoint';
export const EMBED_RELAY_TOKEN_ATTRIBUTE = 'data-highlite-relay-token';
/** The compiled-evidence route: the relay stores the approved bundle as sent. */
export const EMBED_RELAY_V2_PATH = '/v2/sessions';
/** Opaque ingest token; long enough for generated secrets, still bounded. */
export const EMBED_RELAY_TOKEN_MAX_LENGTH = 4_096;
export const EMBED_RELAY_ENDPOINT_MAX_LENGTH = 2_048;

/**
 * The v2 runtime opts into direct relay delivery by exposing both attributes on
 * its script tag. The token is browser-visible by design: it is an ingest-only
 * capability for the configured relay, never a relay read token.
 */
export interface EmbedRelayScriptLike {
  dataset?: Record<string, string | undefined>;
  getAttribute?: (name: string) => string | null;
}

export interface EmbedRelayEndpoint {
  /** Canonical ingest URL without credentials, query, or fragment. */
  endpoint: string;
}

export type EmbedRelayConfigResult =
  | { status: 'unconfigured' }
  | { status: 'invalid' }
  | {
      status: 'configured';
      relay: Readonly<RelayOptions>;
    };

export type EmbedRelaySendCapture = (
  extraFiles: Readonly<Record<string, Blob>> | undefined,
  signal: AbortSignal,
) => Promise<void>;

/**
 * Explicit delivery for the reviewed compiled bundle. The review only sees the
 * send action; the endpoint, token, and transport stay behind `send`.
 */
export interface EmbedRelayDelivery {
  send: EmbedRelaySendCapture;
}

function readAttribute(
  script: EmbedRelayScriptLike,
  attribute: string,
  datasetKey: string,
): string | null {
  const value = script.getAttribute?.(attribute);
  if (value !== null && value !== undefined) return value;
  return script.dataset?.[datasetKey] ?? null;
}

/**
 * Canonicalize a relay ingest URL. Direct delivery is HTTPS anywhere, or plain
 * HTTP only for the same exact loopback hosts the embed-origin policy accepts.
 * Only the exact `/v2/sessions` compiled route is supported, with no
 * credentials, query, or fragment.
 */
export function parseEmbedRelayEndpoint(input: string): EmbedRelayEndpoint | null {
  if (input.length === 0 || input.length > EMBED_RELAY_ENDPOINT_MAX_LENGTH) return null;
  if (input !== input.trim()) return null;

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  if (url.pathname !== EMBED_RELAY_V2_PATH) return null;

  // Reuse the exact origin policy instead of restating the loopback host rules.
  const origin = normalizeEmbedOrigin(url.origin);
  if (!origin.ok) return null;

  return { endpoint: `${origin.value}${EMBED_RELAY_V2_PATH}` };
}

/**
 * A Bearer credential must stay a single visible, non-space token. Reject
 * anything a browser would refuse to put in an Authorization header, including
 * CR/LF injection attempts and non-ASCII lookalikes.
 */
export function isValidEmbedRelayToken(input: string): boolean {
  if (input.length === 0 || input.length > EMBED_RELAY_TOKEN_MAX_LENGTH) return false;
  return /^[\x21-\x7e]+$/.test(input);
}

/**
 * Read the opt-in relay pair from the v2 script tag. No attributes means the
 * default local-download behavior. A half-configured or malformed pair is
 * invalid so the caller can stop before fetching config or starting a capture;
 * the failure result deliberately carries no attribute values to echo or log.
 */
export function readEmbedRelayConfig(script: EmbedRelayScriptLike): EmbedRelayConfigResult {
  const endpointValue = readAttribute(
    script,
    EMBED_RELAY_ENDPOINT_ATTRIBUTE,
    'highliteRelayEndpoint',
  );
  const tokenValue = readAttribute(script, EMBED_RELAY_TOKEN_ATTRIBUTE, 'highliteRelayToken');

  if (endpointValue === null && tokenValue === null) return { status: 'unconfigured' };
  if (endpointValue === null || tokenValue === null) return { status: 'invalid' };

  const endpoint = parseEmbedRelayEndpoint(endpointValue);
  if (!endpoint || !isValidEmbedRelayToken(tokenValue)) return { status: 'invalid' };

  return {
    status: 'configured',
    relay: { endpoint: endpoint.endpoint, token: tokenValue, autoUpload: false },
  };
}

/**
 * Manual relay delivery for the reviewed compiled bundle. The SDK creates the
 * archive from its default processed bundle, including the optional
 * `comments.txt`, and this adapter only resolves once the relay reports the
 * capture as ready. Read links, status URLs, and credentials never leave this
 * function.
 */
export function createRelayDelivery(
  controller: Pick<HighliteController, 'upload'>,
): EmbedRelayDelivery {
  return {
    async send(extraFiles, signal) {
      const result = await controller.upload({ extraFiles, signal });
      if (result.status !== 'ready') {
        throw new Error('The relay did not accept the capture.');
      }
    },
  };
}
