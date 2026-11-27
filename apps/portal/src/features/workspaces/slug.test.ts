import { describe, expect, it } from 'vitest';

import { createWorkspaceSlug, slugifyWorkspaceName } from '@/features/workspaces/slug';

describe('workspace slugs', () => {
  it('normalizes names into URL-safe bases', () => {
    expect(slugifyWorkspaceName('Acme Product Team')).toBe('acme-product-team');
    expect(slugifyWorkspaceName('  Café & Co.  ')).toBe('cafe-co');
    expect(slugifyWorkspaceName('---')).toBe('workspace');
    expect(slugifyWorkspaceName('')).toBe('workspace');
    expect(slugifyWorkspaceName('x'.repeat(100))).toHaveLength(40);
  });

  it('adds an injectable suffix and stays slug-safe', () => {
    const slug = createWorkspaceSlug('Acme Product Team', 'AbC123');
    expect(slug).toBe('acme-product-team-abc123');
    expect(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)).toBe(true);
  });

  it('sanitizes a caller-supplied suffix', () => {
    expect(createWorkspaceSlug('Team', '../evil')).toBe('team-evil');
    expect(createWorkspaceSlug('Team', '***')).toMatch(/^team-[a-z0-9]{6}$/);
  });
});
