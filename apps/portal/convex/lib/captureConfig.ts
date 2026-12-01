import { isValidCaptureSigningSecret } from './captureCapability';
import { isCaptureOrgId, isCaptureToken } from './capturePolicy';

/**
 * Server-only deployment configuration for the opt-in raw-source upload.
 *
 * There are two independent halves:
 *
 * - The signing secret mints and verifies the per-site browser capability. One
 *   deployment-level secret serves every registered site; there is no
 *   per-origin, per-organization, or per-snippet token for an operator to
 *   create, paste, or rotate.
 * - The processor token and organization pin serve the server-only source
 *   read. They never participate in browser uploads and remain deliberately
 *   narrower than the set of workspaces that may register a site.
 *
 * Nothing here accepts a value from a request, browser, or database row.
 */

const SIGNING_SECRET_ENV = 'HIGHLITE_CAPTURE_SIGNING_SECRET';
const PROCESSOR_TOKEN_ENV = 'HIGHLITE_CAPTURE_PROCESSOR_TOKEN';
const ORG_ID_ENV = 'HIGHLITE_CAPTURE_ORG_ID';

export type CaptureProcessorConfig = {
  orgId: string;
  processorToken: string;
};

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Read the site-capability signing key.
 *
 * `null` means the deployment cannot mint or accept a site capability, so the
 * admin list must hide the snippet and the HTTP route must fail closed. The key
 * is never a browser value and never returns to a client.
 */
export function readCaptureSigningSecret(): string | null {
  const value = readEnv(SIGNING_SECRET_ENV);
  if (value === undefined || !isValidCaptureSigningSecret(value)) {
    return null;
  }
  return value;
}

/**
 * Read the processor-only source-read configuration.
 *
 * Missing, malformed, or reused credentials return `null` so the route fails
 * closed. The processor token must differ from the site-signing key: neither is
 * a substitute for the other, and a leaked browser capability must never read
 * sources.
 */
export function readCaptureProcessorConfig(): CaptureProcessorConfig | null {
  const orgId = readEnv(ORG_ID_ENV);
  const processorToken = readEnv(PROCESSOR_TOKEN_ENV);
  const signingSecret = readEnv(SIGNING_SECRET_ENV);

  if (
    orgId === undefined ||
    processorToken === undefined ||
    !isCaptureOrgId(orgId) ||
    !isCaptureToken(processorToken)
  ) {
    return null;
  }
  if (signingSecret !== undefined && signingSecret === processorToken) {
    return null;
  }

  return { orgId, processorToken };
}
