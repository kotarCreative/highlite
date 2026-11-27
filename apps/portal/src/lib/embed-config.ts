import {
  isValidEmbedPublicKey,
  normalizeHttpOrigin,
  sanitizeEmbedMetadata,
  type EmbedConfig,
} from './embed';

export interface EmbedConfigLookupInput {
  publicKey: string;
  origin: string;
}

export type EmbedConfigLookup = (input: EmbedConfigLookupInput) => Promise<unknown>;

export interface ParsedEmbedConfigRequest {
  ok: true;
  input: EmbedConfigLookupInput;
}

export interface RejectedEmbedConfigRequest {
  ok: false;
  status: number;
  error: string;
  origin: string | null;
}

const UNAVAILABLE_ERROR = 'Embed configuration is unavailable.';

/**
 * Read the public key and normalized request origin.
 *
 * A browser cross-origin GET always sends `Origin`; exact string comparison is
 * performed by the backend against the embed's registered origin. Same-origin
 * fetches may omit `Origin`, so that case is accepted only for a same-origin
 * (or direct-navigation) request and falls back to the request URL's origin.
 */
export function parseEmbedConfigRequest(
  request: Request,
): ParsedEmbedConfigRequest | RejectedEmbedConfigRequest {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false, status: 400, error: 'A valid request URL is required.', origin: null };
  }

  const originHeader = request.headers.get('origin');
  let origin: string | null = null;

  if (originHeader !== null) {
    origin = normalizeHttpOrigin(originHeader);
    if (!origin) {
      return { ok: false, status: 400, error: 'A valid Origin header is required.', origin: null };
    }
  } else {
    const fetchSite = request.headers.get('sec-fetch-site');
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return {
        ok: false,
        status: 403,
        error: 'Cross-site requests must include an Origin header.',
        origin: null,
      };
    }
    origin = normalizeHttpOrigin(url.origin);
    if (!origin) {
      return { ok: false, status: 400, error: 'A valid request origin is required.', origin: null };
    }
  }

  const rawKey = url.searchParams.get('key');
  const publicKey = rawKey?.trim() ?? '';
  if (!publicKey) {
    return { ok: false, status: 400, error: 'A key query parameter is required.', origin };
  }
  if (!isValidEmbedPublicKey(publicKey)) {
    return { ok: false, status: 400, error: 'The key query parameter is invalid.', origin };
  }

  return { ok: true, input: { publicKey, origin } };
}

function jsonResponse(body: unknown, status: number, origin: string | null): Response {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (origin) headers.set('Access-Control-Allow-Origin', origin);

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...Object.fromEntries(headers),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

/**
 * Public, unauthenticated config endpoint used by the embed runtime.
 *
 * The response is either `null` (no matching key/origin, or no metadata) or
 * `{ metadata: Record<string, string> }`. CORS only exists so a browser can
 * read public metadata; it is not authentication. Backend failures are
 * deliberately collapsed to a generic 503.
 */
export async function handleEmbedConfigRequest(
  request: Request,
  lookup: EmbedConfigLookup,
): Promise<Response> {
  const parsed = parseEmbedConfigRequest(request);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, parsed.status, parsed.origin);
  }

  let result: unknown;
  try {
    result = await lookup(parsed.input);
  } catch {
    return jsonResponse({ error: UNAVAILABLE_ERROR }, 503, parsed.input.origin);
  }

  if (result === null || result === undefined) {
    return jsonResponse(null, 200, parsed.input.origin);
  }

  if (typeof result !== 'object' || Array.isArray(result) || !('metadata' in result)) {
    return jsonResponse({ error: UNAVAILABLE_ERROR }, 503, parsed.input.origin);
  }

  let metadata: Record<string, string> | null;
  try {
    metadata = sanitizeEmbedMetadata((result as Partial<EmbedConfig>).metadata);
  } catch {
    metadata = null;
  }
  if (!metadata) {
    return jsonResponse({ error: UNAVAILABLE_ERROR }, 503, parsed.input.origin);
  }

  return jsonResponse({ metadata }, 200, parsed.input.origin);
}
