/** Server-only dispatch and broker configuration. No runtime inherits these settings. */
export const AUTOMATION_BROKER_PATH = '/api/session-automation/broker';

export function automationExecutorConfig() {
  const key = process.env.HIGHLITE_AUTOMATION_EXECUTOR_KEY;
  const raw = process.env.HIGHLITE_AUTOMATION_EXECUTOR_URL;
  if (!key || !/^[A-Za-z0-9_-]{43,128}$/.test(key) || !raw || raw.length > 2_048) return null;
  try {
    const url = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      raw !== `${url.origin}/run` ||
      url.pathname !== '/run'
    )
      return null;
    return { key, url: raw };
  } catch {
    return null;
  }
}

export async function automationDigest(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function automationBrokerAuthorized(key: string, authorization: string | null) {
  if (!authorization || authorization.length > 140) return false;
  const [actual, expected] = await Promise.all([
    automationDigest(authorization),
    automationDigest(`Bearer ${key}`),
  ]);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return diff === 0;
}

export function toolAlias(connectionIndex: number, name: string) {
  return `mcp_${connectionIndex}_${name}`;
}

export function automationObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function automationJson(
  message: Request | Response,
  maxBytes: number,
): Promise<unknown> {
  if (Number(message.headers.get('content-length')) > maxBytes || !message.body) {
    await message.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = message.body.getReader();
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let total = 0;
    let text = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
