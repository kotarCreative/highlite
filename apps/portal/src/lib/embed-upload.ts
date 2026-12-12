import {
  isCaptureCapabilityToken,
  parseCaptureCapability,
} from '../../convex/captures/capturePolicy';
import { normalizeEmbedOrigin } from '../../convex/captures/embedPolicy';

export const EMBED_UPLOAD_ENDPOINT_ATTRIBUTE = 'data-highlite-upload-endpoint';
export const EMBED_UPLOAD_TOKEN_ATTRIBUTE = 'data-highlite-upload-token';
/** The first-pilot raw-source route on the Convex site origin. */
export const EMBED_UPLOAD_PATH = '/api/capture-upload';
export const EMBED_UPLOAD_ENDPOINT_MAX_LENGTH = 2_048;
export const EMBED_UPLOAD_TOKEN_MIN_LENGTH = 32;
export const EMBED_UPLOAD_TOKEN_MAX_LENGTH = 4_096;

export interface EmbedUploadOptions {
  /** Exact raw-source upload URL without credentials, query, fragment, or trailing slash. */
  endpoint: string;
  /** Site-scoped upload capability copied verbatim from the install snippet. */
  token: string;
}

export interface EmbedUploadEndpoint {
  endpoint: string;
}

export type EmbedUploadConfigResult =
  | { status: 'unconfigured' }
  | { status: 'invalid' }
  | { status: 'configured'; upload: Readonly<EmbedUploadOptions> };

export type EmbedRequiredUploadResult =
  | { status: 'missing' }
  | { status: 'invalid' }
  | { status: 'relay-configured' }
  | { status: 'configured'; upload: Readonly<EmbedUploadOptions> };

interface EmbedScriptLike {
  dataset?: Record<string, string | undefined>;
  getAttribute?: (name: string) => string | null;
}

function readAttribute(
  script: EmbedScriptLike,
  attribute: string,
  datasetKey: string,
): string | null {
  const value = script.getAttribute?.(attribute);
  if (value !== null && value !== undefined) return value;
  return script.dataset?.[datasetKey] ?? null;
}

/**
 * Canonicalize the raw-source upload URL. HTTPS is required except for the same
 * exact loopback hosts the embed-origin policy already allows, and only the
 * fixed `/api/capture-upload` path is accepted.
 */
export function parseEmbedUploadEndpoint(input: string): EmbedUploadEndpoint | null {
  if (input.length === 0 || input.length > EMBED_UPLOAD_ENDPOINT_MAX_LENGTH) return null;
  if (input !== input.trim()) return null;

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  if (url.pathname !== EMBED_UPLOAD_PATH) return null;

  const origin = normalizeEmbedOrigin(url.origin);
  if (!origin.ok) return null;

  return { endpoint: `${origin.value}${EMBED_UPLOAD_PATH}` };
}

/**
 * The configured token is a site-scoped upload capability minted by the portal
 * for one public key and exact origin. Only the canonical `s1_` format is
 * accepted, so an old deployment-wide ingest token, a processor token, or a
 * placeholder fails at startup instead of producing a request the server must
 * reject.
 */
export function isValidEmbedUploadToken(input: string): boolean {
  if (input.length < EMBED_UPLOAD_TOKEN_MIN_LENGTH) return false;
  if (input.length > EMBED_UPLOAD_TOKEN_MAX_LENGTH) return false;
  return isCaptureCapabilityToken(input);
}

/**
 * Read the upload pair. No attributes means the caller can report that the
 * required raw-source upload is missing; a partial or malformed pair is invalid
 * so startup stops before fetching config, capturing, or sending anything
 * elsewhere.
 */
export function readEmbedUploadConfig(script: EmbedScriptLike): EmbedUploadConfigResult {
  const endpointValue = readAttribute(
    script,
    EMBED_UPLOAD_ENDPOINT_ATTRIBUTE,
    'highliteUploadEndpoint',
  );
  const tokenValue = readAttribute(script, EMBED_UPLOAD_TOKEN_ATTRIBUTE, 'highliteUploadToken');

  if (endpointValue === null && tokenValue === null) return { status: 'unconfigured' };
  if (endpointValue === null || tokenValue === null) return { status: 'invalid' };

  const endpoint = parseEmbedUploadEndpoint(endpointValue);
  if (!endpoint || !isValidEmbedUploadToken(tokenValue)) return { status: 'invalid' };

  return {
    status: 'configured',
    upload: { endpoint: endpoint.endpoint, token: tokenValue },
  };
}

/**
 * The portal-served v2 embed requires the upload pair. Relay attributes are not
 * an alternative: any relay configuration, and every partial upload pair, is
 * rejected before the runtime fetches config or offers a capture.
 *
 * When the script also carries `data-highlite-key`, the capability must belong
 * to that key. A valid-format token copied from a different site is a
 * configuration error, not something to discover after a user records; the
 * server would still reject it, but the runtime fails early and visibly.
 */
export function readRequiredEmbedUploadConfig(script: EmbedScriptLike): EmbedRequiredUploadResult {
  if (
    readAttribute(script, 'data-highlite-relay-endpoint', 'highliteRelayEndpoint') !== null ||
    readAttribute(script, 'data-highlite-relay-token', 'highliteRelayToken') !== null
  ) {
    return { status: 'relay-configured' };
  }

  const upload = readEmbedUploadConfig(script);
  if (upload.status === 'invalid') return { status: 'invalid' };
  if (upload.status === 'unconfigured') return { status: 'missing' };

  const publicKey = readAttribute(script, 'data-highlite-key', 'highliteKey');
  if (publicKey !== null) {
    const capability = parseCaptureCapability(upload.upload.token);
    if (capability === null || capability.publicKey !== publicKey.trim()) {
      return { status: 'invalid' };
    }
  }

  return { status: 'configured', upload: upload.upload };
}
