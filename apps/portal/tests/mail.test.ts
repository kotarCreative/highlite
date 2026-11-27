import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthEmailError, sendAuthEmail, type AuthEmailMessage } from '../convex/lib/mail';

// Fake values only. These must never be real deployment credentials.
const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const API_TOKEN = 'fake-email-api-token';
const FROM = 'auth@example.test';
const TO = 'person@example.test';

const MESSAGE: AuthEmailMessage = {
  to: TO,
  subject: 'Reset your password',
  text: 'Open the reset link to choose a new password.',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function successResponse(messageId = 'message_test_123'): Response {
  return jsonResponse({
    success: true,
    errors: [],
    messages: [],
    result: {
      message_id: messageId,
      delivered: [TO],
      permanent_bounces: [],
      queued: [],
      suppressed_recipients: [],
    },
  });
}

function stubFetch(
  implementation: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function captureError(promise: Promise<unknown>): Promise<AuthEmailError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AuthEmailError);
    return error as AuthEmailError;
  }
  throw new Error('Expected sendAuthEmail to reject.');
}

beforeEach(() => {
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCOUNT_ID);
  vi.stubEnv('CLOUDFLARE_EMAIL_API_TOKEN', API_TOKEN);
  vi.stubEnv('AUTH_EMAIL_FROM', FROM);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sendAuthEmail', () => {
  it('posts a text email to the Cloudflare Email Sending REST endpoint', async () => {
    const fetchMock = stubFetch(async () => successResponse());

    await sendAuthEmail(MESSAGE);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/email/sending/send`,
    );
    expect(init?.method).toBe('POST');

    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${API_TOKEN}`);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('accept')).toBe('application/json');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({
      to: TO,
      from: FROM,
      subject: MESSAGE.subject,
      text: MESSAGE.text,
    });
  });

  it('fails clearly when deployment configuration is missing', async () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    vi.stubEnv('CLOUDFLARE_EMAIL_API_TOKEN', '   ');
    vi.stubEnv('AUTH_EMAIL_FROM', undefined);
    const fetchMock = stubFetch(async () => successResponse());

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('missing_config');
    expect(error.message).toContain('CLOUDFLARE_ACCOUNT_ID');
    expect(error.message).toContain('CLOUDFLARE_EMAIL_API_TOKEN');
    expect(error.message).toContain('AUTH_EMAIL_FROM');
    expect(error.message).not.toContain(ACCOUNT_ID);
    expect(error.message).not.toContain(API_TOKEN);
    expect(error.message).not.toContain(TO);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed sender without echoing its value', async () => {
    vi.stubEnv('AUTH_EMAIL_FROM', 'not an email address');
    const fetchMock = stubFetch(async () => successResponse());

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('invalid_config');
    expect(error.message).toContain('AUTH_EMAIL_FROM');
    expect(error.message).not.toContain('not an email address');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sanitizes upstream failure responses and never reports success', async () => {
    const upstreamDetail = `backend detail ${API_TOKEN} ${TO}`;
    const fetchMock = stubFetch(async () =>
      jsonResponse(
        {
          success: false,
          errors: [{ code: 10001, message: upstreamDetail }],
          messages: [],
          result: null,
        },
        500,
      ),
    );

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('delivery_failed');
    expect(error.message).toBe('Transactional email delivery failed.');
    expect(error.message).not.toContain(API_TOKEN);
    expect(error.message).not.toContain(TO);
    expect(error.message).not.toContain('backend detail');
    expect(error.message).not.toContain('10001');
    expect(error).not.toHaveProperty('cause');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats a 2xx response with success false as a failed send', async () => {
    stubFetch(async () => jsonResponse({ success: false, errors: [], result: null }));

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('delivery_failed');
    expect(error.message).toBe('Transactional email delivery failed.');
  });

  it('does not report success when Cloudflare suppresses the recipient', async () => {
    stubFetch(async () =>
      jsonResponse({
        success: true,
        result: {
          message_id: 'message_test_123',
          delivered: [],
          permanent_bounces: [],
          queued: [],
          suppressed_recipients: [TO],
        },
      }),
    );

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('delivery_failed');
    expect(error.message).toBe('Transactional email delivery failed.');
    expect(error.message).not.toContain(TO);
  });

  it('rejects a success response without a message ID', async () => {
    stubFetch(async () => jsonResponse({ success: true, result: {} }));

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('invalid_response');
    expect(error.message).toBe('Transactional email service returned an invalid response.');
  });

  it('rejects malformed JSON', async () => {
    stubFetch(async () => new Response('<html>upstream error</html>', { status: 200 }));

    const error = await captureError(sendAuthEmail(MESSAGE));

    expect(error.code).toBe('invalid_response');
    expect(error.message).not.toContain('html');
    expect(error.message).not.toContain('upstream error');
  });

  it('classifies network and timeout failures without leaking details', async () => {
    stubFetch(async () => {
      throw new TypeError(`network failure for ${TO}`);
    });
    const networkError = await captureError(sendAuthEmail(MESSAGE));
    expect(networkError.code).toBe('delivery_failed');
    expect(networkError.message).toBe('Transactional email delivery failed.');
    expect(networkError.message).not.toContain(TO);

    stubFetch(async () => {
      throw new DOMException('upstream timeout', 'TimeoutError');
    });
    const timeoutError = await captureError(sendAuthEmail(MESSAGE));
    expect(timeoutError.code).toBe('timeout');
    expect(timeoutError.message).toBe('Transactional email delivery timed out.');
  });

  it('rejects invalid messages before making a network request', async () => {
    const fetchMock = stubFetch(async () => successResponse());

    const badRecipient = await captureError(
      sendAuthEmail({ ...MESSAGE, to: `${TO}\nBcc: other@example.test` }),
    );
    expect(badRecipient.code).toBe('invalid_message');
    expect(badRecipient.message).not.toContain(TO);
    expect(badRecipient.message).not.toContain('other@example.test');

    const badSubject = await captureError(
      sendAuthEmail({ ...MESSAGE, subject: 'Reset\nBcc: other@example.test' }),
    );
    expect(badSubject.code).toBe('invalid_message');

    const emptyText = await captureError(sendAuthEmail({ ...MESSAGE, text: '   ' }));
    expect(emptyText.code).toBe('invalid_message');

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
