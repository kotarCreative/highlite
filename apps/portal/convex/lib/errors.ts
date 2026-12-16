import { ConvexError } from 'convex/values';

export type AppErrorCode =
  | 'unauthenticated'
  | 'no_organization'
  | 'workspace_changed'
  | 'forbidden'
  | 'invalid_name'
  | 'invalid_origin'
  | 'invalid_metadata'
  | 'limit_reached'
  | 'not_found'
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

export type AppErrorData = {
  code: AppErrorCode;
  message: string;
};

/**
 * Throw a structured error so the portal can show a useful message without
 * depending on backend error-message text.
 */
export function appError(code: AppErrorCode, message: string): never {
  throw new ConvexError({ code, message } satisfies AppErrorData);
}
