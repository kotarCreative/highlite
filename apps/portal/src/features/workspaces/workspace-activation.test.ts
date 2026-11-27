import { describe, expect, it } from 'vitest';

import {
  activateWorkspace,
  WORKSPACE_SWITCH_FAILED_MESSAGE,
  type WorkspaceActivationAdapter,
} from '@/features/workspaces/workspace-activation';

describe('activateWorkspace', () => {
  it('activates the requested workspace before refreshing the session', async () => {
    const calls: string[] = [];
    const adapter: WorkspaceActivationAdapter = {
      setActive: async (organizationId) => {
        calls.push(`setActive:${organizationId}`);
        return { error: null };
      },
      refresh: async () => {
        calls.push('refresh');
      },
    };

    const result = await activateWorkspace('org-b', adapter);

    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(['setActive:org-b', 'refresh']);
  });

  it('does not refresh when Better Auth rejects the change', async () => {
    const calls: string[] = [];
    const adapter: WorkspaceActivationAdapter = {
      setActive: async () => {
        calls.push('setActive');
        return { error: { code: 'FORBIDDEN' } };
      },
      refresh: async () => {
        calls.push('refresh');
      },
    };

    const result = await activateWorkspace('org-b', adapter);

    expect(result).toEqual({
      ok: false,
      message: 'You don’t have permission to do that.',
    });
    expect(calls).toEqual(['setActive']);
  });

  it('maps unknown Better Auth codes to the generic failure copy', async () => {
    const result = await activateWorkspace('org-b', {
      setActive: async () => ({ error: { code: 'NOT_A_REAL_CODE' } }),
    });

    expect(result).toEqual({ ok: false, message: 'That didn’t work. Try again.' });
  });

  it('uses the generic switch copy when the transport throws before refreshing', async () => {
    const calls: string[] = [];
    const adapter: WorkspaceActivationAdapter = {
      setActive: async () => {
        calls.push('setActive');
        throw new Error('offline');
      },
      refresh: async () => {
        calls.push('refresh');
      },
    };

    const result = await activateWorkspace('org-b', adapter);

    expect(result).toEqual({ ok: false, message: WORKSPACE_SWITCH_FAILED_MESSAGE });
    expect(calls).toEqual(['setActive']);
  });

  it('uses a caller-supplied fallback for transport failures', async () => {
    const result = await activateWorkspace(
      'org-b',
      {
        setActive: async () => {
          throw new Error('offline');
        },
      },
      { failureMessage: 'We couldn’t open your workspace. Try again.' },
    );

    expect(result).toEqual({
      ok: false,
      message: 'We couldn’t open your workspace. Try again.',
    });
  });

  it('does not report success when the session refresh fails', async () => {
    const calls: string[] = [];
    const adapter: WorkspaceActivationAdapter = {
      setActive: async () => {
        calls.push('setActive');
        return { error: null };
      },
      refresh: async () => {
        calls.push('refresh');
        throw new Error('offline');
      },
    };

    const result = await activateWorkspace('org-b', adapter);

    expect(result).toEqual({ ok: false, message: WORKSPACE_SWITCH_FAILED_MESSAGE });
    expect(calls).toEqual(['setActive', 'refresh']);
  });

  it('skips the refresh for reactive auto-selection', async () => {
    const calls: string[] = [];

    const result = await activateWorkspace('org-b', {
      setActive: async (organizationId) => {
        calls.push(`setActive:${organizationId}`);
        return { error: null };
      },
    });

    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(['setActive:org-b']);
  });
});
