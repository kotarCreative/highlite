/**
 * Generate a URL-safe workspace slug for Better Auth's organization plugin.
 *
 * The visible workspace name is unchanged; the slug is only an addressable
 * identifier and must be unique. A short random suffix keeps two teams with the
 * same display name from colliding. The suffix can be injected in tests.
 */

const SLUG_BASE_MAX = 40;
const RANDOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function slugifyWorkspaceName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_BASE_MAX)
    .replace(/-+$/g, '');

  return slug || 'workspace';
}

function randomSuffix(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (const byte of bytes) {
    suffix += RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length];
  }
  return suffix;
}

export function createWorkspaceSlug(name: string, suffix = randomSuffix()): string {
  const base = slugifyWorkspaceName(name);
  const safeSuffix =
    suffix
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 12) || randomSuffix();
  return `${base}-${safeSuffix}`;
}
