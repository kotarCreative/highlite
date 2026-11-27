import { describe, expect, it } from 'vitest';

import {
  invitationAcceptPath,
  invitationAuthPath,
  invitationSearch,
  isValidEmail,
  normalizeEmail,
  normalizeAuthErrorCode,
  normalizeInvitationId,
  normalizeResetToken,
  resetPasswordRedirectUrl,
  resetPasswordSearch,
  safeInvitationAcceptPath,
  validateDisplayName,
  validatePassword,
  verificationCallbackUrl,
  verifyEmailSearch,
} from '@/features/auth/auth-links';

describe('invitation ids', () => {
  it('accepts opaque Better Auth ids and rejects path-like input', () => {
    expect(normalizeInvitationId('AbC123_-xyz')).toBe('AbC123_-xyz');
    expect(normalizeInvitationId('  AbC123  ')).toBe('AbC123');
    expect(normalizeInvitationId('../sign-in')).toBeNull();
    expect(normalizeInvitationId('a/b')).toBeNull();
    expect(normalizeInvitationId('a b')).toBeNull();
    expect(normalizeInvitationId('')).toBeNull();
    expect(normalizeInvitationId(undefined)).toBeNull();
    expect(normalizeInvitationId('a'.repeat(129))).toBeNull();
  });

  it('builds only internal invitation routes', () => {
    expect(invitationAcceptPath('abc_123')).toBe('/accept-invitation?invitationId=abc_123');
    expect(invitationAuthPath('sign-in', 'abc_123')).toBe('/sign-in?invitationId=abc_123');
    expect(invitationAuthPath('sign-up', 'abc_123')).toBe('/sign-up?invitationId=abc_123');
    expect(invitationAuthPath('sign-in')).toBe('/sign-in');
    expect(() => invitationAcceptPath('../../evil')).toThrow();
  });

  it('never throws or creates an off-site path for malformed boundary input', () => {
    expect(() => safeInvitationAcceptPath('../../evil')).not.toThrow();
    expect(safeInvitationAcceptPath('../../evil')).toBeNull();
    expect(safeInvitationAcceptPath('https://evil.example')).toBeNull();
    expect(safeInvitationAcceptPath(undefined)).toBeNull();
    expect(safeInvitationAcceptPath('abc_123')).toBe('/accept-invitation?invitationId=abc_123');

    expect(invitationAuthPath('sign-in', normalizeInvitationId('../../evil'))).toBe('/sign-in');
    expect(verificationCallbackUrl('https://portal.example', '../../evil')).toBe(
      'https://portal.example/verify-email',
    );
  });

  it('sanitizes route search rather than forwarding arbitrary values', () => {
    expect(invitationSearch('abc_123')).toEqual({ invitationId: 'abc_123' });
    expect(invitationSearch('https://evil.example')).toEqual({});
    expect(invitationSearch(undefined)).toEqual({});
  });

  it('keeps verification callbacks on the portal origin', () => {
    expect(verificationCallbackUrl('https://portal.example', 'abc_123')).toBe(
      'https://portal.example/verify-email?invitationId=abc_123',
    );
    expect(verificationCallbackUrl('http://localhost:3000')).toBe(
      'http://localhost:3000/verify-email',
    );
    expect(verificationCallbackUrl('https://portal.example', 'bad/id')).toBe(
      'https://portal.example/verify-email',
    );
    expect(() => verificationCallbackUrl('javascript:alert(1)')).toThrow();
  });

  it('builds a same-origin reset redirect', () => {
    expect(resetPasswordRedirectUrl('https://portal.example')).toBe(
      'https://portal.example/reset-password',
    );
    expect(resetPasswordSearch('token_123')).toEqual({ token: 'token_123' });
    expect(resetPasswordSearch('https://evil.example')).toEqual({});
    expect(resetPasswordSearch(undefined, 'INVALID_TOKEN')).toEqual({ error: 'INVALID_TOKEN' });
    expect(resetPasswordSearch(undefined, '<script>')).toEqual({});
    expect(resetPasswordSearch('../../evil', '<script>')).toEqual({});
    expect(normalizeResetToken('../../evil')).toBeNull();
    expect(normalizeAuthErrorCode('INVALID_TOKEN')).toBe('INVALID_TOKEN');
    expect(normalizeAuthErrorCode('<script>')).toBeNull();
    expect(normalizeResetToken('abc-_123')).toBe('abc-_123');
    expect(normalizeResetToken('has space')).toBeNull();
  });

  it('accepts only enum-like verification error codes', () => {
    expect(verifyEmailSearch('abc', 'INVALID_TOKEN')).toEqual({
      invitationId: 'abc',
      error: 'INVALID_TOKEN',
    });
    expect(verifyEmailSearch(undefined, '<script>')).toEqual({});
    expect(verifyEmailSearch(undefined, 'lowercase')).toEqual({});
  });
});

describe('auth form validation', () => {
  it('normalizes and validates email addresses', () => {
    expect(normalizeEmail('  User@Example.COM ')).toBe('user@example.com');
    expect(isValidEmail('user@example.com')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail('')).toBe(false);
  });

  it('enforces password length and confirmation', () => {
    expect(validatePassword('short').ok).toBe(false);
    expect(validatePassword('long-enough', 'different').ok).toBe(false);
    expect(validatePassword('long-enough', 'long-enough').ok).toBe(true);
    expect(validatePassword('x'.repeat(129)).ok).toBe(false);
  });

  it('requires a bounded display name', () => {
    expect(validateDisplayName('   ')).toMatch(/name/i);
    expect(validateDisplayName('Ada')).toBeNull();
    expect(validateDisplayName('x'.repeat(81))).toMatch(/long/i);
  });
});
