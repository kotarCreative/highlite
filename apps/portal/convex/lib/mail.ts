/**
 * Transactional auth mail (invitations, email verification, password reset)
 * sent through Cloudflare Email Sending's REST API.
 *
 * Convex HTTP actions run outside Workers, so this deliberately uses the
 * documented REST endpoint instead of the `send_email` Workers binding:
 *   POST https://api.cloudflare.com/client/v4/accounts/{account_id}/email/sending/send
 *
 * The helper is runtime-agnostic (no Node-only SDK) and reads its deployment
 * configuration at call time:
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_EMAIL_API_TOKEN
 *   AUTH_EMAIL_FROM
 *
 * Errors are intentionally generic. They never include the recipient, message
 * body, API token, or the upstream response body, so Better Auth callbacks and
 * deployment logs cannot leak credentials or PII.
 */

const EMAIL_SEND_URL = 'https://api.cloudflare.com/client/v4/accounts';
const EMAIL_SEND_PATH = 'email/sending/send';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_EMAIL_ADDRESS_LENGTH = 254;
const MAX_SUBJECT_LENGTH = 998;

const EMAIL_ADDRESS_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export type AuthEmailMessage = {
  to: string;
  subject: string;
  text: string;
};

export type AuthEmailErrorCode =
  | 'missing_config'
  | 'invalid_config'
  | 'invalid_message'
  | 'delivery_failed'
  | 'timeout'
  | 'invalid_response';

/** Sanitized failure raised to the Better Auth callback. */
export class AuthEmailError extends Error {
  readonly code: AuthEmailErrorCode;

  constructor(code: AuthEmailErrorCode, message: string) {
    super(message);
    this.name = 'AuthEmailError';
    this.code = code;
  }
}

type MailConfig = {
  accountId: string;
  apiToken: string;
  from: string;
};

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isEmailAddress(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_EMAIL_ADDRESS_LENGTH &&
    EMAIL_ADDRESS_PATTERN.test(value)
  );
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function readMailConfig(): MailConfig {
  const accountId = readEnv('CLOUDFLARE_ACCOUNT_ID');
  const apiToken = readEnv('CLOUDFLARE_EMAIL_API_TOKEN');
  const from = readEnv('AUTH_EMAIL_FROM');

  if (accountId === undefined || apiToken === undefined || from === undefined) {
    const missing = [
      accountId === undefined ? 'CLOUDFLARE_ACCOUNT_ID' : null,
      apiToken === undefined ? 'CLOUDFLARE_EMAIL_API_TOKEN' : null,
      from === undefined ? 'AUTH_EMAIL_FROM' : null,
    ].filter((name): name is string => name !== null);
    throw new AuthEmailError(
      'missing_config',
      `Transactional email is not configured. Missing deployment environment variables: ${missing.join(', ')}.`,
    );
  }

  if (!isEmailAddress(from)) {
    throw new AuthEmailError(
      'invalid_config',
      'Transactional email is not configured correctly: AUTH_EMAIL_FROM must be a single email address.',
    );
  }

  return { accountId, apiToken, from };
}

function validateMessage(message: AuthEmailMessage): AuthEmailMessage {
  if (typeof message !== 'object' || message === null) {
    throw new AuthEmailError('invalid_message', 'The transactional email message is invalid.');
  }

  const to = typeof message.to === 'string' ? message.to.trim() : '';
  if (!isEmailAddress(to)) {
    throw new AuthEmailError(
      'invalid_message',
      'The transactional email recipient must be a single valid email address.',
    );
  }

  const subject = typeof message.subject === 'string' ? message.subject.trim() : '';
  if (
    subject.length === 0 ||
    subject.length > MAX_SUBJECT_LENGTH ||
    hasControlCharacters(subject)
  ) {
    throw new AuthEmailError(
      'invalid_message',
      'The transactional email subject must be a single non-empty line.',
    );
  }

  if (typeof message.text !== 'string' || message.text.trim().length === 0) {
    throw new AuthEmailError(
      'invalid_message',
      'The transactional email must include non-empty text content.',
    );
  }

  return { to, subject, text: message.text };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * Send one transactional auth email.
 *
 * Resolves only after Cloudflare accepts the message and returns a message ID.
 * Any configuration, validation, network, timeout, or upstream failure rejects
 * with a sanitized {@link AuthEmailError}; it never reports success for a
 * failed send.
 */
export async function sendAuthEmail(message: AuthEmailMessage): Promise<void> {
  const config = readMailConfig();
  const email = validateMessage(message);

  const endpoint = `${EMAIL_SEND_URL}/${encodeURIComponent(config.accountId)}/${EMAIL_SEND_PATH}`;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${config.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: email.to,
        from: config.from,
        subject: email.subject,
        text: email.text,
      }),
      signal,
    });

    if (!response.ok) {
      throw new AuthEmailError('delivery_failed', 'Transactional email delivery failed.');
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (isAbortFailure(error)) {
        throw new AuthEmailError('timeout', 'Transactional email delivery timed out.');
      }
      throw new AuthEmailError(
        'invalid_response',
        'Transactional email service returned an invalid response.',
      );
    }

    if (!isRecord(payload) || payload.success !== true) {
      throw new AuthEmailError('delivery_failed', 'Transactional email delivery failed.');
    }

    const result = payload.result;
    if (
      !isRecord(result) ||
      typeof result.message_id !== 'string' ||
      result.message_id.length === 0
    ) {
      throw new AuthEmailError(
        'invalid_response',
        'Transactional email service returned an invalid response.',
      );
    }

    // A 2xx response can still report a recipient that was permanently bounced
    // or suppressed. Do not resolve as if the auth mail was sent in that case.
    const permanentlyFailed =
      (Array.isArray(result.permanent_bounces) && result.permanent_bounces.length > 0) ||
      (Array.isArray(result.suppressed_recipients) && result.suppressed_recipients.length > 0);
    if (permanentlyFailed) {
      throw new AuthEmailError('delivery_failed', 'Transactional email delivery failed.');
    }
  } catch (error) {
    if (error instanceof AuthEmailError) {
      throw error;
    }
    if (isAbortFailure(error)) {
      throw new AuthEmailError('timeout', 'Transactional email delivery timed out.');
    }
    throw new AuthEmailError('delivery_failed', 'Transactional email delivery failed.');
  }
}
