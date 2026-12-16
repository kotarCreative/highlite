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
  | 'integration_secret_missing'
  | 'invalid_workflow'
  | 'workflow_conflict'
  | 'workflow_not_configured'
  | 'workflow_connections_required'
  | 'workflow_no_runnable_plan'
  | 'workflow_authoring_failed'
  | 'automation_not_found'
  | 'automation_limit_reached'
  | 'invalid_automation_name';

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
    'Use a canonical website origin such as https://example.com, or an HTTPS direct subdomain wildcard such as https://*.example.com. Plain HTTP is only supported for localhost.',
  invalid_metadata: 'Check the metadata format. Use one short, public key=value pair per line.',
  limit_reached: 'This workspace has reached its site limit.',
  not_found: 'That site is no longer registered.',
  workspace_changed:
    'The active workspace changed before the request finished. Nothing was written to the old workspace.',
  integration_not_configured: 'Integration storage is not configured.',
  provider_unsupported: 'That provider is not supported.',
  invalid_config: 'Check the provider settings and try again.',
  invalid_credential: 'Invalid credential.',
  already_connected: 'This provider is already connected. Manage the existing connection instead.',
  integration_not_found: 'That connection is no longer available.',
  integration_secret_missing:
    'The saved credential is missing or unreadable. Rotate or reconnect this provider.',
  invalid_workflow: 'Check the workflow name, steps, and connections before saving.',
  workflow_conflict:
    'Another editor saved this workflow first. Reload the saved draft to continue.',
  workflow_not_configured: 'An operator must configure live workflows for this workspace.',
  workflow_connections_required: 'Test both selected connections before enabling this workflow.',
  workflow_no_runnable_plan:
    'No runnable plan was generated. Choose a Runtime model to analyze recordings or include screenshots, or check the selected MCP connections, then try again.',
  workflow_authoring_failed:
    'The authoring model could not produce a valid plan. Try a clearer prompt or another model.',
  automation_not_found: 'That automation no longer exists.',
  automation_limit_reached: 'This workspace has reached its automation limit.',
  invalid_automation_name: 'Enter a name of 1 to 80 characters.',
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
