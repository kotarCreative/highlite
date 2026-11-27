import { describe, expect, it } from 'vitest';

import {
  authErrorCode,
  authErrorMessage,
  isEmailNotVerifiedError,
} from '@/features/auth/auth-errors';

describe('auth error mapping', () => {
  it('maps known Better Auth codes to stable copy', () => {
    expect(authErrorMessage({ code: 'INVALID_EMAIL_OR_PASSWORD' })).toMatch(/didn’t match/);
    expect(authErrorMessage({ code: 'EMAIL_NOT_VERIFIED' })).toMatch(/verify/i);
    expect(authErrorMessage({ code: 'INVITATION_NOT_FOUND' })).toMatch(/invitation/i);
    expect(authErrorMessage({ code: 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION' })).toMatch(
      /different email/i,
    );
  });

  it('never echoes an unknown or raw upstream message', () => {
    const message = authErrorMessage({
      code: 'SOME_NEW_CODE',
      message: 'stack trace with internal details',
    });
    expect(message).toBe('That didn’t work. Try again.');
    expect(message).not.toContain('stack trace');
    expect(authErrorMessage(null)).toBe('That didn’t work. Try again.');
    expect(authErrorMessage({ message: 'plain upstream text' })).toBe(
      'That didn’t work. Try again.',
    );
  });

  it('reads enum-like codes from the message field', () => {
    expect(authErrorCode({ message: 'EMAIL_NOT_VERIFIED' })).toBe('EMAIL_NOT_VERIFIED');
    expect(authErrorCode({ message: 'not an enum' })).toBeNull();
    expect(isEmailNotVerifiedError({ code: 'EMAIL_NOT_VERIFIED' })).toBe(true);
    expect(isEmailNotVerifiedError({ code: 'INVALID_EMAIL_OR_PASSWORD' })).toBe(false);
  });
});
