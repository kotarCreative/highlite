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
  | 'workspace_changed';

export interface PortalError {
  code?: PortalErrorCode;
  message: string;
}

const COPY: Record<PortalErrorCode, string> = {
  unauthenticated: 'Your session expired. Sign in again to continue.',
  no_organization: 'Choose a workspace before changing embed settings.',
  forbidden: 'Only workspace admins and owners can change embed settings.',
  invalid_name: 'Enter a valid name for this site.',
  invalid_origin:
    'Use a canonical website origin such as https://example.com. Plain HTTP is only supported for localhost.',
  invalid_metadata: 'Check the metadata format. Use one short, public key=value pair per line.',
  limit_reached: 'This workspace has reached its site limit.',
  not_found: 'That site is no longer registered.',
  workspace_changed:
    'The active workspace changed before the request finished. Nothing was written to the old workspace.',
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
