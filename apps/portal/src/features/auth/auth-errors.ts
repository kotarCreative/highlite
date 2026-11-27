/**
 * Map Better Auth client error codes to portal copy.
 *
 * Better Auth returns `{ data, error }` instead of throwing. The stable part of
 * an error is its machine `code`; raw upstream messages are never rendered in
 * the portal. Unknown codes collapse to a generic failure.
 */

const COPY: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'That email and password combination didn’t match.',
  INVALID_EMAIL: 'Enter a valid email address.',
  EMAIL_NOT_VERIFIED: 'Verify your email address before signing in.',
  USER_ALREADY_EXISTS: 'An account with that email already exists. Sign in instead.',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL:
    'An account with that email already exists. Sign in instead.',
  PASSWORD_TOO_SHORT: 'Use at least 8 characters for your password.',
  PASSWORD_TOO_LONG: 'That password is too long.',
  INVALID_TOKEN: 'That link is invalid or has expired. Request a new one.',
  TOKEN_EXPIRED: 'That link has expired. Request a new one.',
  SESSION_EXPIRED: 'Your session expired. Sign in again to continue.',
  UNAUTHORIZED: 'Sign in to continue.',
  FORBIDDEN: 'You don’t have permission to do that.',

  INVITATION_NOT_FOUND: 'That invitation is no longer available. Ask an admin for a new one.',
  YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION:
    'This invitation was sent to a different email address.',
  EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION:
    'Verify your email address before accepting this invitation.',
  EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION:
    'Verify your email address to see invitations addressed to you.',
  ORGANIZATION_MEMBERSHIP_LIMIT_REACHED: 'This workspace has reached its member limit.',
  NO_ACTIVE_ORGANIZATION: 'Choose a workspace before continuing.',

  ORGANIZATION_NOT_FOUND: 'That workspace no longer exists.',
  ORGANIZATION_ALREADY_EXISTS: 'A workspace with that name or address already exists.',
  ORGANIZATION_SLUG_ALREADY_TAKEN:
    'That workspace address is already taken. Try a slightly different name.',
  YOU_ARE_NOT_A_MEMBER_OF_THIS_ORGANIZATION: 'You are not a member of that workspace.',
  USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION: 'That person is not a member of this workspace.',
  USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION:
    'That person is already a member of this workspace.',
  USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION:
    'There’s already a pending invitation for that email.',
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USERS_TO_THIS_ORGANIZATION:
    'Only workspace admins can invite teammates.',
  YOU_ARE_NOT_ALLOWED_TO_INVITE_USER_WITH_THIS_ROLE:
    'You can’t invite someone with that role. Ask a workspace owner.',
  YOU_ARE_NOT_ALLOWED_TO_CANCEL_THIS_INVITATION: 'Only workspace admins can revoke invitations.',
  YOU_ARE_NOT_ALLOWED_TO_LIST_INVITATIONS: 'Only workspace admins can view pending invitations.',
  YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION: 'You are not allowed to create a workspace.',
  INVITATION_LIMIT_REACHED: 'This workspace has reached its pending invitation limit.',
};

const GENERIC_MESSAGE = 'That didn’t work. Try again.';

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const record = error as { code?: unknown; message?: unknown; error?: unknown };
  const code = nonEmptyString(record.code);
  if (code) return code;

  // Some transports return the raw API body inside `error`.
  const nested = record.error;
  if (typeof nested === 'object' && nested !== null) {
    const nestedRecord = nested as { code?: unknown; message?: unknown };
    const nestedCode = nonEmptyString(nestedRecord.code);
    if (nestedCode) return nestedCode;
    const nestedMessage = nonEmptyString(nestedRecord.message);
    if (nestedMessage && /^[A-Z][A-Z0-9_]{2,}$/.test(nestedMessage)) return nestedMessage;
  }

  // Some Better Auth transports surface the code as an enum-like message.
  const message = nonEmptyString(record.message);
  if (message && /^[A-Z][A-Z0-9_]{2,}$/.test(message)) return message;

  return undefined;
}

/** Human-readable copy for a Better Auth failure. Never echoes raw text. */
export function authErrorMessage(error: unknown, fallback = GENERIC_MESSAGE): string {
  const code = errorCode(error);
  if (code && COPY[code]) return COPY[code];
  return fallback;
}

/** Stable code accessor, useful for branching without matching copy. */
export function authErrorCode(error: unknown): string | null {
  return errorCode(error) ?? null;
}

export function isEmailNotVerifiedError(error: unknown): boolean {
  return authErrorCode(error) === 'EMAIL_NOT_VERIFIED';
}
