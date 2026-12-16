import {
  EMBED_NAME_MAX_LENGTH,
  normalizeSiteOriginPattern,
} from '../../../convex/captures/embedPolicy';
import { createWorkspaceSlug } from './slug';
import { activateWorkspace } from './workspace-activation';

/**
 * Pure policy and sequencing for the first-site part of workspace creation.
 *
 * The card validates the form and creates the Better Auth organization through
 * its normal client lifecycle. The async activation and first-site write live
 * here so the UI can retry them without creating a second organization, and so
 * the order (validate, create organization, activate, create site) is exercised
 * without React or Convex.
 */

export interface WorkspaceSetupInput {
  name: string;
  website: string;
}

export interface PreparedWorkspaceSetup {
  name: string;
  slug: string;
  site: {
    name: string;
    origin: string;
  };
}

export type WorkspaceSetupField = 'name' | 'website';

export type PrepareWorkspaceSetupResult =
  | { ok: true; value: PreparedWorkspaceSetup }
  | { ok: false; field: WorkspaceSetupField; message: string };

export interface PrepareWorkspaceSetupOptions {
  /** Test seam matching `createWorkspaceSlug`; production callers omit it. */
  slugSuffix?: string;
}

function firstSiteName(hostname: string, workspaceName: string): string {
  const candidate = hostname.length <= EMBED_NAME_MAX_LENGTH ? hostname : workspaceName;
  return candidate.slice(0, EMBED_NAME_MAX_LENGTH);
}

/**
 * Validate the workspace form before any organization is created.
 *
 * The website uses the shared site origin policy: HTTPS anywhere, plain HTTP
 * only for loopback development, and no paths, queries, fragments, or
 * credentials. An HTTPS direct one-label wildcard such as
 * `https://*.example.com` is allowed for subdomains. The first site's display
 * name defaults to the normalized hostname, with the workspace name as a
 * bounded fallback.
 */
export function prepareWorkspaceSetup(
  input: WorkspaceSetupInput,
  options: PrepareWorkspaceSetupOptions = {},
): PrepareWorkspaceSetupResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, field: 'name', message: 'Enter a workspace name.' };
  }

  const website = input.website.trim();
  if (!website) {
    return { ok: false, field: 'website', message: 'Enter the website URL for your first site.' };
  }

  const originResult = normalizeSiteOriginPattern(website);
  if (!originResult.ok) {
    return { ok: false, field: 'website', message: originResult.message };
  }

  return {
    ok: true,
    value: {
      name,
      slug: createWorkspaceSlug(name, options.slugSuffix),
      site: {
        name: firstSiteName(new URL(originResult.value).hostname, name),
        origin: originResult.value,
      },
    },
  };
}

export interface WorkspaceOrganizationAdapter {
  createOrganization(input: {
    name: string;
    slug: string;
  }): Promise<{ ok: true; organizationId: string } | { ok: false; message: string }>;
}

export type CreateWorkspaceOrganizationResult =
  | { ok: true; organizationId: string; draft: PreparedWorkspaceSetup }
  | { ok: false; field: WorkspaceSetupField; message: string }
  | { ok: false; phase: 'organization'; message: string; draft: PreparedWorkspaceSetup };

/**
 * Prevalidate, then create the Better Auth organization. A validation failure
 * never reaches the organization adapter, so an invalid website cannot leave a
 * half-created workspace behind.
 */
export async function createWorkspaceOrganization(
  adapter: WorkspaceOrganizationAdapter,
  input: WorkspaceSetupInput,
  options: PrepareWorkspaceSetupOptions = {},
): Promise<CreateWorkspaceOrganizationResult> {
  const prepared = prepareWorkspaceSetup(input, options);
  if (!prepared.ok) {
    return prepared;
  }

  const created = await adapter.createOrganization({
    name: prepared.value.name,
    slug: prepared.value.slug,
  });
  if (!created.ok) {
    return {
      ok: false,
      phase: 'organization',
      message: created.message,
      draft: prepared.value,
    };
  }

  return {
    ok: true,
    organizationId: created.organizationId,
    draft: prepared.value,
  };
}

export interface FirstSiteLookupResult {
  ok: true;
  /** Existing site with the same exact origin, or null when none was found. */
  siteId: string | null;
}

export interface FirstSiteLookupFailure {
  ok: false;
  message: string;
  /** A read-only lookup can always be retried; it cannot duplicate a site. */
  retryable: boolean;
}

export interface FirstSiteWriteResult {
  ok: true;
  siteId: string;
}

export interface FirstSiteWriteFailure {
  ok: false;
  message: string;
  /**
   * True only when the failed write definitely did not commit, so an automatic
   * retry cannot create a duplicate. Ambiguous transport failures stay false
   * and require the explicit retry, which checks for an existing site first.
   */
  retryable: boolean;
}

export interface FirstSiteRegistrationAdapters {
  setActive: (organizationId: string) => Promise<{ error?: unknown }>;
  /** Live Better Auth active organization, or null when it cannot be read. */
  getActiveOrganizationId: () => Promise<string | null>;
  /**
   * Existing-site lookup through the tenant-scoped `embeds.list` query. It also
   * proves that Convex sees the activated organization before a write.
   */
  findSite(input: {
    expectedOrgId: string;
    origin: string;
  }): Promise<FirstSiteLookupResult | FirstSiteLookupFailure>;
  createSite(input: {
    expectedOrgId: string;
    name: string;
    origin: string;
  }): Promise<FirstSiteWriteResult | FirstSiteWriteFailure>;
  /** Wait for the Convex client/JWT to become usable, then let the session settle. */
  waitForReady?: () => Promise<void>;
}

export interface FirstSiteRegistrationInput {
  organizationId: string;
  /** Organization that was active before this workspace was created. */
  previousOrganizationId: string | null;
  draft: PreparedWorkspaceSetup;
}

export type FirstSiteRegistrationResult =
  | { ok: true; siteId: string }
  | { ok: false; phase: 'activation' | 'site'; message: string };

const FIRST_SITE_WRITE_ATTEMPTS = 3;

const WORKSPACE_CHANGED_MESSAGE =
  'Your active workspace changed before setup finished. Open Sites, or switch back and retry.';

async function readActiveOrganization(
  adapters: FirstSiteRegistrationAdapters,
): Promise<string | null> {
  try {
    return await adapters.getActiveOrganizationId();
  } catch {
    return null;
  }
}

/**
 * Activate the new organization unless the user has already moved on.
 *
 * The new organization is normally activated as part of `organization.create`,
 * so a live session that already names it needs no second mutation. If the
 * session names a third organization, the user switched away deliberately:
 * reasserting the setup organization here would hijack that choice, so setup
 * fails and stays explicit instead.
 */
async function activateForSetup(
  adapters: FirstSiteRegistrationAdapters,
  input: FirstSiteRegistrationInput,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const activeOrganizationId = await readActiveOrganization(adapters);

  if (
    activeOrganizationId !== null &&
    activeOrganizationId !== input.organizationId &&
    activeOrganizationId !== input.previousOrganizationId
  ) {
    return { ok: false, message: WORKSPACE_CHANGED_MESSAGE };
  }

  if (activeOrganizationId === input.organizationId) {
    return { ok: true };
  }

  const activation = await activateWorkspace(input.organizationId, {
    setActive: adapters.setActive,
  });
  if (!activation.ok) {
    return { ok: false, message: activation.message };
  }

  return { ok: true };
}

/**
 * Register the first site after activation.
 *
 * Convex authentication can trail the Better Auth activation response, and
 * `embeds.create` permits more than one site with the same origin. Every write
 * therefore starts with the live tenant-scoped site list: a `null` result means
 * the signed organization has not caught up yet and is retried, and a matching
 * origin is adopted instead of inserted again. Only failures that definitely
 * committed nothing are retried automatically; an ambiguous transport failure
 * is surfaced so the explicit retry can do the lookup first.
 */
export async function registerFirstSite(
  adapters: FirstSiteRegistrationAdapters,
  input: FirstSiteRegistrationInput,
): Promise<FirstSiteRegistrationResult> {
  const activation = await activateForSetup(adapters, input);
  if (!activation.ok) {
    return { ok: false, phase: 'activation', message: activation.message };
  }

  let lastMessage = 'The workspace connection isn’t ready yet. Try again.';

  for (let attempt = 0; attempt < FIRST_SITE_WRITE_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      await adapters.waitForReady?.();
    }

    const existing = await adapters.findSite({
      expectedOrgId: input.organizationId,
      origin: input.draft.site.origin,
    });
    if (!existing.ok) {
      lastMessage = existing.message;
      if (!existing.retryable) {
        return { ok: false, phase: 'site', message: existing.message };
      }
      continue;
    }

    // Reuse an earlier write, including one whose response was lost.
    if (existing.siteId !== null) {
      return { ok: true, siteId: existing.siteId };
    }

    const site = await adapters.createSite({
      expectedOrgId: input.organizationId,
      name: input.draft.site.name,
      origin: input.draft.site.origin,
    });
    if (site.ok) {
      return { ok: true, siteId: site.siteId };
    }

    lastMessage = site.message;
    if (!site.retryable) {
      return { ok: false, phase: 'site', message: site.message };
    }
  }

  return { ok: false, phase: 'site', message: lastMessage };
}
