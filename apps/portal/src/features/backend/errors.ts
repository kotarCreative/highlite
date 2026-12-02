import { ConvexError } from 'convex/values';

export type PortalErrorCode =
  | 'unauthenticated'
  | 'no_organization'
  | 'forbidden'
  | 'invalid_name'
  | 'invalid_origin'
  | 'invalid_metadata'
  | 'limit_reached'
  | 'not_found'
  | 'workspace_changed'
  | 'integration_not_configured'
  | 'provider_unsupported'
  | 'invalid_config'
  | 'invalid_credential'
  | 'already_connected'
  | 'integration_not_found'
  | 'integration_secret_missing';

export interface PortalError {
  code?: PortalErrorCode;
  message: string;
}

const COPY: Record<PortalErrorCode, string> = {
  unauthenticated: 'Your session expired. Sign in again to continue.',
  no_organization: 'Choose a workspace before changing site settings.',
  forbidden: 'Only workspace owners and admins can change site settings.',
  invalid_name: 'Enter a valid name for this site.',
  invalid_origin:
    'Use a canonical website origin such as https://example.com. Plain HTTP is only supported for localhost.',
  invalid_metadata: 'Check the metadata format. Use one short, public key=value pair per line.',
  limit_reached: 'This workspace has reached its site limit.',
  not_found: 'That site is no longer registered.',
  workspace_changed:
    'The active workspace changed before the request finished. Nothing was written to the old workspace.',
  integration_not_configured:
    'Integration credential storage is not configured on this deployment. An operator must set the server-only encryption key.',
  provider_unsupported: 'That provider is not supported.',
  invalid_config: 'Check the provider settings and try again.',
  invalid_credential: 'Enter a valid credential. It is never shown again after saving.',
  already_connected: 'This provider is already connected. Manage the existing connection instead.',
  integration_not_found: 'That connection is no longer available.',
  integration_secret_missing:
    'The saved credential is missing or unreadable. Rotate or reconnect this provider.',
};

const GENERIC_MESSAGE = 'Something went wrong. Try again.';

function isPortalErrorCode(value: unknown): value is PortalErrorCode {
  return typeof value === 'string' && value in COPY;
}

/**
 * Turn a Convex failure into copy the portal can show.
 *
 * Backend error text is deliberately not surfaced. The stable contract is the
 * structured `code`; unknown failures collapse to a generic message.
 */
export function toPortalError(error: unknown): PortalError {
  if (error instanceof ConvexError) {
    const data = error.data as { code?: unknown } | undefined;
    if (isPortalErrorCode(data?.code)) {
      return { code: data.code, message: COPY[data.code] };
    }
  }

  return { message: GENERIC_MESSAGE };
}
