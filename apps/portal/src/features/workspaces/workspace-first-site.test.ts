import { describe, expect, it, vi } from 'vitest';

import {
  createWorkspaceOrganization,
  prepareWorkspaceSetup,
  registerFirstSite,
  type FirstSiteLookupFailure,
  type FirstSiteLookupResult,
  type FirstSiteWriteFailure,
  type FirstSiteWriteResult,
  type PreparedWorkspaceSetup,
} from '@/features/workspaces/workspace-first-site';

const DRAFT: PreparedWorkspaceSetup = {
  name: 'Acme',
  slug: 'acme-abc123',
  site: {
    name: 'app.example.com',
    origin: 'https://app.example.com',
  },
};

describe('prepareWorkspaceSetup', () => {
  it('normalizes the website origin and derives the first-site defaults', () => {
    const result = prepareWorkspaceSetup(
      { name: '  Acme product team  ', website: 'https://App.Example.com/' },
      { slugSuffix: 'abc123' },
    );

    expect(result).toEqual({
      ok: true,
      value: {
        name: 'Acme product team',
        slug: 'acme-product-team-abc123',
        site: {
          name: 'app.example.com',
          origin: 'https://app.example.com',
        },
      },
    });
  });

  it('allows loopback plain HTTP for development', () => {
    const result = prepareWorkspaceSetup(
      { name: 'Local', website: 'http://127.0.0.1:3000/' },
      { slugSuffix: 'abc123' },
    );

    expect(result).toMatchObject({
      ok: true,
      value: { site: { name: '127.0.0.1', origin: 'http://127.0.0.1:3000' } },
    });
  });

  it('allows an HTTPS direct one-label wildcard', () => {
    const result = prepareWorkspaceSetup(
      { name: 'Acme', website: 'https://*.Example.com/' },
      { slugSuffix: 'abc123' },
    );

    expect(result).toMatchObject({
      ok: true,
      value: { site: { name: '*.example.com', origin: 'https://*.example.com' } },
    });
  });

  it.each([
    ['non-loopback HTTP', 'http://example.com'],
    ['a path', 'https://example.com/app'],
    ['a query string', 'https://example.com?env=prod'],
    ['a fragment', 'https://example.com#top'],
    ['credentials', 'https://user:secret@example.com'],
    ['a plain HTTP wildcard', 'http://*.example.com'],
    ['a nested wildcard', 'https://*.*.example.com'],
    ['a wildcard path', 'https://*.example.com/app'],
    ['a non-http scheme', 'ftp://example.com'],
  ])('rejects %s', (_label, website) => {
    const result = prepareWorkspaceSetup({ name: 'Acme', website });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.field).toBe('website');
      expect(result.message).toBeTruthy();
    }
  });

  it('requires both fields', () => {
    expect(prepareWorkspaceSetup({ name: '   ', website: 'https://example.com' })).toEqual({
      ok: false,
      field: 'name',
      message: 'Enter a workspace name.',
    });
    expect(prepareWorkspaceSetup({ name: 'Acme', website: '   ' })).toEqual({
      ok: false,
      field: 'website',
      message: 'Enter the website URL for your first site.',
    });
  });

  it('keeps the derived site name within the shared name bound', () => {
    const hostname = `${'a'.repeat(72)}.example.com`;
    const workspaceName = `A workspace name that is deliberately longer than eighty characters. ${'x'.repeat(20)}`;
    const result = prepareWorkspaceSetup(
      { name: workspaceName, website: `https://${hostname}` },
      { slugSuffix: 'abc123' },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.site.name).toHaveLength(80);
      expect(result.value.site.name).toBe(workspaceName.slice(0, 80));
    }
  });
});

describe('createWorkspaceOrganization', () => {
  it('does not create an organization when the website is invalid', async () => {
    const createOrganization = vi.fn();

    const result = await createWorkspaceOrganization(
      { createOrganization },
      { name: 'Acme', website: 'http://example.com' },
    );

    expect(result).toMatchObject({ ok: false, field: 'website' });
    expect(createOrganization).not.toHaveBeenCalled();
  });

  it('creates the organization only after validation and returns the draft', async () => {
    const createOrganization = vi.fn().mockResolvedValue({ ok: true, organizationId: 'org_new' });

    const result = await createWorkspaceOrganization(
      { createOrganization },
      { name: ' Acme ', website: 'https://app.example.com' },
      { slugSuffix: 'abc123' },
    );

    expect(createOrganization).toHaveBeenCalledWith({ name: 'Acme', slug: 'acme-abc123' });
    expect(result).toEqual({
      ok: true,
      organizationId: 'org_new',
      draft: DRAFT,
    });
  });

  it('keeps the draft when the organization call fails', async () => {
    const createOrganization = vi
      .fn()
      .mockResolvedValue({ ok: false, message: 'That didn’t work. Try again.' });

    const result = await createWorkspaceOrganization(
      { createOrganization },
      { name: 'Acme', website: 'https://app.example.com' },
      { slugSuffix: 'abc123' },
    );

    expect(result).toEqual({
      ok: false,
      phase: 'organization',
      message: 'That didn’t work. Try again.',
      draft: DRAFT,
    });
  });
});

describe('registerFirstSite', () => {
  function makeAdapters() {
    return {
      setActive: vi.fn(async (_organizationId: string): Promise<{ error?: unknown }> => ({
        error: null,
      })),
      getActiveOrganizationId: vi.fn(async (): Promise<string | null> => 'org_old'),
      findSite: vi.fn(
        async (_input: {
          expectedOrgId: string;
          origin: string;
        }): Promise<FirstSiteLookupResult | FirstSiteLookupFailure> => ({
          ok: true,
          siteId: null,
        }),
      ),
      createSite: vi.fn(
        async (_input: {
          expectedOrgId: string;
          name: string;
          origin: string;
        }): Promise<FirstSiteWriteResult | FirstSiteWriteFailure> => ({
          ok: true,
          siteId: 'embed_new',
        }),
      ),
      waitForReady: vi.fn(async () => {}),
    };
  }

  const INPUT = {
    organizationId: 'org_new',
    previousOrganizationId: 'org_old',
    draft: DRAFT,
  };

  it('activates the new organization before writing the site with its expected org id', async () => {
    const adapters = makeAdapters();

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({ ok: true, siteId: 'embed_new' });
    expect(adapters.setActive).toHaveBeenCalledWith('org_new');
    expect(adapters.findSite).toHaveBeenCalledWith({
      expectedOrgId: 'org_new',
      origin: 'https://app.example.com',
    });
    expect(adapters.createSite).toHaveBeenCalledWith({
      expectedOrgId: 'org_new',
      name: 'app.example.com',
      origin: 'https://app.example.com',
    });
    expect(adapters.setActive.mock.invocationCallOrder[0]).toBeLessThan(
      adapters.findSite.mock.invocationCallOrder[0],
    );
    expect(adapters.findSite.mock.invocationCallOrder[0]).toBeLessThan(
      adapters.createSite.mock.invocationCallOrder[0],
    );
  });

  it('skips activation when the created organization is already active', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({ ok: true, siteId: 'embed_new' });
    expect(adapters.setActive).not.toHaveBeenCalled();
    expect(adapters.createSite).toHaveBeenCalledTimes(1);
  });

  it('does not write the site when activation is rejected', async () => {
    const adapters = makeAdapters();
    adapters.setActive.mockResolvedValue({ error: { code: 'FORBIDDEN' } });

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toMatchObject({ ok: false, phase: 'activation' });
    expect(adapters.findSite).not.toHaveBeenCalled();
    expect(adapters.createSite).not.toHaveBeenCalled();
  });

  it('does not restore a stale organization after the user switched away', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_other');

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toMatchObject({ ok: false, phase: 'activation' });
    expect(result.ok ? '' : result.message).toContain('changed');
    expect(adapters.setActive).not.toHaveBeenCalled();
    expect(adapters.findSite).not.toHaveBeenCalled();
    expect(adapters.createSite).not.toHaveBeenCalled();
  });

  it('does not automatically retry an ambiguous site write', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');
    adapters.createSite.mockResolvedValue({
      ok: false,
      message: 'The network request failed.',
      retryable: false,
    });

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({
      ok: false,
      phase: 'site',
      message: 'The network request failed.',
    });
    expect(adapters.createSite).toHaveBeenCalledTimes(1);
    expect(adapters.waitForReady).not.toHaveBeenCalled();
  });

  it('adopts an existing site instead of writing another after an ambiguous failure', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');
    adapters.findSite.mockResolvedValue({ ok: true, siteId: 'embed_existing' });

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({ ok: true, siteId: 'embed_existing' });
    expect(adapters.createSite).not.toHaveBeenCalled();
  });

  it('retries only definitely-unwritten site failures, looking up before each attempt', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');
    adapters.createSite
      .mockResolvedValueOnce({
        ok: false,
        message: 'Your session is not ready.',
        retryable: true,
      })
      .mockResolvedValueOnce({
        ok: false,
        message: 'The active workspace is still switching.',
        retryable: true,
      })
      .mockResolvedValueOnce({ ok: true, siteId: 'embed_new' });

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({ ok: true, siteId: 'embed_new' });
    expect(adapters.createSite).toHaveBeenCalledTimes(3);
    expect(adapters.findSite).toHaveBeenCalledTimes(3);
    expect(adapters.waitForReady).toHaveBeenCalledTimes(2);
    expect(adapters.setActive).not.toHaveBeenCalled();
  });

  it('retries a read-only lookup that has not caught up with the organization', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');
    adapters.findSite
      .mockResolvedValueOnce({
        ok: false,
        message: 'The workspace is still syncing.',
        retryable: true,
      })
      .mockResolvedValueOnce({ ok: true, siteId: null });

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({ ok: true, siteId: 'embed_new' });
    expect(adapters.findSite).toHaveBeenCalledTimes(2);
    expect(adapters.waitForReady).toHaveBeenCalledTimes(1);
  });

  it('reports a site failure without changing the organization', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');
    adapters.createSite.mockResolvedValue({
      ok: false,
      message: 'Site write failed.',
      retryable: false,
    });

    const result = await registerFirstSite(adapters, INPUT);

    expect(result).toEqual({ ok: false, phase: 'site', message: 'Site write failed.' });
    expect(adapters.setActive).not.toHaveBeenCalled();
  });

  it('retries the same organization after a partial failure without creating another', async () => {
    const createOrganization = vi.fn().mockResolvedValue({ ok: true, organizationId: 'org_new' });
    const created = await createWorkspaceOrganization(
      { createOrganization },
      { name: 'Acme', website: 'https://app.example.com' },
      { slugSuffix: 'abc123' },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const adapters = makeAdapters();
    adapters.getActiveOrganizationId.mockResolvedValue('org_new');
    adapters.createSite.mockResolvedValue({
      ok: false,
      message: 'The network request failed.',
      retryable: false,
    });

    const first = await registerFirstSite(adapters, {
      organizationId: created.organizationId,
      previousOrganizationId: 'org_old',
      draft: created.draft,
    });
    expect(first).toMatchObject({ ok: false, phase: 'site' });

    adapters.findSite.mockResolvedValue({ ok: true, siteId: 'embed_new' });
    const second = await registerFirstSite(adapters, {
      organizationId: created.organizationId,
      previousOrganizationId: 'org_old',
      draft: created.draft,
    });
    expect(second).toEqual({ ok: true, siteId: 'embed_new' });

    expect(createOrganization).toHaveBeenCalledTimes(1);
    expect(adapters.setActive).not.toHaveBeenCalled();
    expect(adapters.createSite).toHaveBeenCalledTimes(1);
    expect(adapters.createSite.mock.calls[0][0].expectedOrgId).toBe('org_new');
  });

  it('reasserts the same organization when activation must be retried', async () => {
    const adapters = makeAdapters();
    adapters.setActive
      .mockResolvedValueOnce({ error: { code: 'FORBIDDEN' } })
      .mockResolvedValueOnce({ error: null });

    const first = await registerFirstSite(adapters, INPUT);
    expect(first).toMatchObject({ ok: false, phase: 'activation' });

    const second = await registerFirstSite(adapters, INPUT);
    expect(second).toEqual({ ok: true, siteId: 'embed_new' });
    expect(adapters.setActive.mock.calls).toEqual([['org_new'], ['org_new']]);
    expect(adapters.createSite).toHaveBeenCalledTimes(1);
    expect(adapters.createSite.mock.calls[0][0].expectedOrgId).toBe('org_new');
  });

  it('refuses to restore the setup organization on a retry after the user switched', async () => {
    const adapters = makeAdapters();
    adapters.getActiveOrganizationId
      .mockResolvedValueOnce('org_new')
      .mockResolvedValue('org_other');
    adapters.createSite.mockResolvedValue({
      ok: false,
      message: 'The network request failed.',
      retryable: false,
    });

    const first = await registerFirstSite(adapters, INPUT);
    expect(first).toMatchObject({ ok: false, phase: 'site' });

    const second = await registerFirstSite(adapters, INPUT);
    expect(second).toMatchObject({ ok: false, phase: 'activation' });
    expect(adapters.setActive).not.toHaveBeenCalled();
    expect(adapters.createSite).toHaveBeenCalledTimes(1);
    expect(adapters.findSite).toHaveBeenCalledTimes(1);
  });
});
