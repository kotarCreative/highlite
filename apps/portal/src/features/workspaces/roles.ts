/**
 * Workspace role presentation.
 *
 * Better Auth (the Convex component) is the source of truth for membership and
 * roles. These helpers only decide which controls are worth rendering; every
 * tenant write is still rechecked by Convex against the signed session.
 */

export function roleNames(role: string | readonly string[] | null | undefined): string[] {
  if (!role) return [];
  const values = typeof role === 'string' ? role.split(',') : role;
  return values.map((value) => value.trim()).filter(Boolean);
}

/** Owners inherit admin abilities in the default Better Auth role set. */
export function isWorkspaceAdmin(role: string | readonly string[] | null | undefined): boolean {
  return roleNames(role).some((name) => name === 'admin' || name === 'owner');
}

export function workspaceRoleLabel(role: string | readonly string[] | null | undefined): string {
  const names = roleNames(role);
  if (names.includes('owner')) return 'Owner';
  if (names.includes('admin')) return 'Admin';
  if (names.includes('member')) return 'Member';
  return names.length > 0 ? names.join(', ') : 'Member';
}
