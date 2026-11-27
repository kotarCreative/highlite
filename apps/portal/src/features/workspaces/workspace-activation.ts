import { authErrorMessage } from '@/features/auth/auth-errors';

/**
 * The two effects a workspace activation needs, narrowed so the sequencing
 * below can be exercised without Better Auth or React.
 */
export interface WorkspaceActivationAdapter {
  /** Persist the active organization for the signed session. */
  setActive: (organizationId: string) => Promise<{ error?: unknown }>;
  /**
   * Re-read the live session after the server accepted the change.
   *
   * Explicit switches provide this and wait for it before navigating.
   * Auto-selection omits it and relies on the reactive session update.
   */
  refresh?: () => Promise<void>;
}

export interface WorkspaceActivationOptions {
  /** Copy used when the transport throws or the post-activation refresh fails. */
  failureMessage?: string;
}

export type WorkspaceActivationResult = { ok: true } | { ok: false; message: string };

export const WORKSPACE_SWITCH_FAILED_MESSAGE = 'Couldn’t switch workspaces. Try again.';

/**
 * Switch the signed session to another workspace.
 *
 * Order is part of the contract: Better Auth's active organization changes
 * first, then the caller-supplied refresh re-reads the session. A rejected
 * change returns its mapped copy without refreshing or letting the UI navigate
 * to data for the previous workspace.
 */
export async function activateWorkspace(
  organizationId: string,
  adapter: WorkspaceActivationAdapter,
  options: WorkspaceActivationOptions = {},
): Promise<WorkspaceActivationResult> {
  const failureMessage = options.failureMessage ?? WORKSPACE_SWITCH_FAILED_MESSAGE;

  try {
    const result = await adapter.setActive(organizationId);
    if (result.error) {
      return { ok: false, message: authErrorMessage(result.error) };
    }

    if (adapter.refresh) {
      await adapter.refresh();
    }

    return { ok: true };
  } catch {
    return { ok: false, message: failureMessage };
  }
}
