/**
 * Framework-free validation and link helpers for the auth screens.
 *
 * These helpers deliberately accept only an invitation ID. The portal never
 * reads a `returnTo`/`redirect` parameter from the URL, so a crafted link
 * cannot bounce a freshly authenticated user to an arbitrary destination.
 */

const INVITATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;
const AUTH_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,}$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_EMAIL_LENGTH = 320;

export function normalizeInvitationId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return INVITATION_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function normalizeResetToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return RESET_TOKEN_PATTERN.test(trimmed) ? trimmed : null;
}

/** Only enum-like Better Auth error codes cross into UI copy helpers. */
export function normalizeAuthErrorCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return AUTH_ERROR_CODE_PATTERN.test(trimmed) ? trimmed : null;
}

/** Search validator shape for pages that preserve an invitation deep link. */
export function invitationSearch(value: unknown): { invitationId?: string } {
  const invitationId = normalizeInvitationId(value);
  return invitationId ? { invitationId } : {};
}

/** Search validator shape for the reset-password page. */
export function resetPasswordSearch(
  tokenValue: unknown,
  errorValue?: unknown,
): { token?: string; error?: string } {
  const token = normalizeResetToken(tokenValue);
  const code = normalizeAuthErrorCode(errorValue);
  return {
    ...(token ? { token } : {}),
    ...(code ? { error: code } : {}),
  };
}

/** Search validator shape for the verification landing page. */
export function verifyEmailSearch(
  invitationId: unknown,
  errorCode: unknown,
): { invitationId?: string; error?: string } {
  const id = normalizeInvitationId(invitationId);
  const code = normalizeAuthErrorCode(errorCode);
  return {
    ...(id ? { invitationId: id } : {}),
    ...(code ? { error: code } : {}),
  };
}

export function invitationAcceptPath(invitationId: string): string {
  const id = normalizeInvitationId(invitationId);
  if (!id) throw new Error('A valid invitation ID is required.');
  return `/accept-invitation?invitationId=${encodeURIComponent(id)}`;
}

/**
 * Non-throwing variant for browser redirects. A malformed or absent ID maps to
 * `null`, letting the caller fall back to regular portal/auth navigation.
 */
export function safeInvitationAcceptPath(value: unknown): string | null {
  const id = normalizeInvitationId(value);
  return id ? invitationAcceptPath(id) : null;
}

/** Sign-in/sign-up links preserve only the invitation ID. */
export function invitationAuthPath(
  page: 'sign-in' | 'sign-up',
  invitationId?: string | null,
): string {
  const id = normalizeInvitationId(invitationId);
  return id ? `/${page}?invitationId=${encodeURIComponent(id)}` : `/${page}`;
}

function httpOrigin(origin: string): string {
  const url = new URL(origin);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The portal origin must be an http(s) origin.');
  }
  return url.origin;
}

/**
 * Better Auth redirects a completed verification to this same-origin page.
 * The invitation ID is optional and is re-validated before use.
 */
export function verificationCallbackUrl(origin: string, invitationId?: string | null): string {
  const url = new URL('/verify-email', httpOrigin(origin));
  const id = normalizeInvitationId(invitationId);
  if (id) url.searchParams.set('invitationId', id);
  return url.toString();
}

/** Where a reset email returns the browser after the token is consumed. */
export function resetPasswordRedirectUrl(origin: string): string {
  return new URL('/reset-password', httpOrigin(origin)).toString();
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string): boolean {
  const email = normalizeEmail(value);
  return (
    email.length > 0 && email.length <= MAX_EMAIL_LENGTH && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  );
}

export interface PasswordValidation {
  ok: boolean;
  message?: string;
}

export function validatePassword(password: string, confirmation?: string): PasswordValidation {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, message: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, message: `Use at most ${MAX_PASSWORD_LENGTH} characters.` };
  }
  if (confirmation !== undefined && password !== confirmation) {
    return { ok: false, message: 'The passwords don’t match.' };
  }
  return { ok: true };
}

export function validateDisplayName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter your name.';
  if (trimmed.length > 80) return 'That name is too long.';
  return null;
}
