/**
 * Canonical URLs and email payloads used by Better Auth flows.
 *
 * Every link the portal emails must stay on the portal origin configured in
 * `SITE_URL`; a caller-supplied callback URL is never trusted on its own.
 */

import { normalizeEmbedOrigin } from '../captures/embedPolicy';
import type { AuthEmailMessage } from './mail';

export type { AuthEmailMessage };

function parseHttpUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute http(s) URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use http or https.`);
  }
  if (url.origin === 'null') {
    throw new Error(`${label} must have a real origin.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(`${label} must not include credentials.`);
  }
  return url;
}

/**
 * Resolve the portal origin strictly rather than normalizing a typo away.
 *
 * The shared embed-origin policy already owns these rules: HTTPS everywhere,
 * plain HTTP only for loopback development, and no paths, queries, fragments,
 * credentials, wildcards, or surrounding whitespace. Reusing it keeps the
 * portal's link allowlist and the embed origin rules from drifting apart.
 */
function canonicalSiteOrigin(value: string, label: string): string {
  const result = normalizeEmbedOrigin(value);
  if (!result.ok) {
    throw new Error(`${label} must be a canonical origin: ${result.message}`);
  }
  return result.value;
}

export function getConfiguredSiteUrl(): string {
  const raw = process.env.SITE_URL;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('SITE_URL is not configured for the Convex deployment.');
  }
  return canonicalSiteOrigin(raw, 'SITE_URL');
}

export function buildAcceptInvitationUrl(siteUrl: string, invitationId: string): string {
  const origin = canonicalSiteOrigin(siteUrl, 'SITE_URL');
  const id = invitationId.trim();
  if (id.length === 0) {
    throw new Error('An invitation id is required to build an invitation link.');
  }
  const url = new URL('/accept-invitation', origin);
  url.searchParams.set('invitationId', id);
  return url.toString();
}

/**
 * Better Auth builds verification and password-reset URLs from the request's
 * callback URL. Only accept URLs whose origin is the same configured portal
 * origin, otherwise fail closed before any email is sent.
 */
export function assertAllowedAuthCallbackUrl(siteUrl: string, callbackUrl: string): string {
  const siteOrigin = canonicalSiteOrigin(siteUrl, 'SITE_URL');
  const target = parseHttpUrl(callbackUrl, 'Auth callback URL');
  if (target.origin !== siteOrigin) {
    throw new Error('Auth callback URL is outside the configured SITE_URL origin.');
  }
  return target.toString();
}

export function buildVerificationEmail(input: {
  siteUrl: string;
  email: string;
  callbackUrl: string;
}): AuthEmailMessage {
  const callbackUrl = assertAllowedAuthCallbackUrl(input.siteUrl, input.callbackUrl);
  return {
    to: input.email,
    subject: 'Verify your Highlite email',
    text: `Verify your email address by opening this link:\n\n${callbackUrl}`,
  };
}

export function buildPasswordResetEmail(input: {
  siteUrl: string;
  email: string;
  callbackUrl: string;
}): AuthEmailMessage {
  const callbackUrl = assertAllowedAuthCallbackUrl(input.siteUrl, input.callbackUrl);
  return {
    to: input.email,
    subject: 'Reset your Highlite password',
    text: `Reset your Highlite password by opening this link:\n\n${callbackUrl}\n\nIf you did not request this, you can ignore this email.`,
  };
}

export function buildInvitationEmail(input: {
  siteUrl: string;
  invitationId: string;
  email: string;
  organizationName: string;
}): AuthEmailMessage {
  const invitationUrl = buildAcceptInvitationUrl(input.siteUrl, input.invitationId);
  return {
    to: input.email,
    subject: `Join ${input.organizationName} on Highlite`,
    text: `You have been invited to ${input.organizationName}.\n\nAccept the invitation:\n\n${invitationUrl}`,
  };
}
