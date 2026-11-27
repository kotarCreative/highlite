import { describe, expect, it } from 'vitest';

import { isWorkspaceAdmin, roleNames, workspaceRoleLabel } from '@/features/workspaces/roles';

describe('workspace roles', () => {
  it('treats admins and owners as workspace admins', () => {
    expect(isWorkspaceAdmin('admin')).toBe(true);
    expect(isWorkspaceAdmin('owner')).toBe(true);
    expect(isWorkspaceAdmin('member')).toBe(false);
    expect(isWorkspaceAdmin(null)).toBe(false);
    expect(isWorkspaceAdmin(undefined)).toBe(false);
  });

  it('handles Better Auth comma-separated and array roles', () => {
    expect(roleNames('admin,member')).toEqual(['admin', 'member']);
    expect(roleNames(['member', 'admin'])).toEqual(['member', 'admin']);
    expect(isWorkspaceAdmin('member,admin')).toBe(true);
    expect(isWorkspaceAdmin(['member', 'owner'])).toBe(true);
    expect(isWorkspaceAdmin('member,viewer')).toBe(false);
  });

  it('picks the highest display role without inventing one', () => {
    expect(workspaceRoleLabel('owner,admin')).toBe('Owner');
    expect(workspaceRoleLabel('member,admin')).toBe('Admin');
    expect(workspaceRoleLabel('member')).toBe('Member');
    expect(workspaceRoleLabel('custom-role')).toBe('custom-role');
    expect(workspaceRoleLabel(null)).toBe('Member');
  });
});
