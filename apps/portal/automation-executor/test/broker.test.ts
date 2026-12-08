import assert from 'node:assert/strict';
import test from 'node:test';

import { brokerPost, liveFromBroker, modelFromBroker, toolFromBroker } from '../src/broker.ts';

const KEY = 'k'.repeat(43);
const PERMIT = 'p'.repeat(43);
const BROKER_URL = 'https://example.convex.site/api/session-automation/broker';
const env = {
  HIGHLITE_AUTOMATION_EXECUTOR_KEY: KEY,
  HIGHLITE_AUTOMATION_BROKER_URL: BROKER_URL,
};
const props = { runId: 'run_123', permit: PERMIT };

type Captured = {
  url: string;
  init: RequestInit;
};

function withFetch(
  handler: (url: string, init: RequestInit) => Promise<Response>,
  run: (captured: () => Captured | null) => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  let captured: Captured | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured = { url: String(input), init: init ?? {} };
    return handler(String(input), init ?? {});
  }) as typeof fetch;
  return run(() => captured).finally(() => {
    globalThis.fetch = original;
  });
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('brokerPost sends the fixed envelope with host credentials and no redirects', async () => {
  await withFetch(
    async () => jsonResponse({ ok: true }),
    async (captured) => {
      const result = await brokerPost(env, props, { op: 'live' }, 4_096);
      assert.deepEqual(result, { ok: true, text: '{"ok":true}' });

      const request = captured();
      assert.notEqual(request, null);
      assert.equal(request!.url, BROKER_URL);
      assert.equal(request!.init.method, 'POST');
      assert.equal(request!.init.redirect, 'manual');

      const headers = request!.init.headers as Record<string, string>;
      assert.equal(headers.authorization, `Bearer ${KEY}`);
      assert.equal(headers['content-type'], 'application/json');

      const body = JSON.parse(String(request!.init.body)) as Record<string, unknown>;
      assert.equal(body.runId, 'run_123');
      assert.equal(body.permit, PERMIT);
      assert.equal(body.op, 'live');
    },
  );
});

test('brokerPost fails closed on missing configuration or transport errors', async () => {
  await withFetch(
    async () => {
      throw new Error('network down');
    },
    async () => {
      assert.deepEqual(await brokerPost(env, props, { op: 'live' }, 4_096), { ok: false });
      assert.deepEqual(
        await brokerPost(
          { ...env, HIGHLITE_AUTOMATION_EXECUTOR_KEY: 'short' },
          props,
          { op: 'live' },
          4_096,
        ),
        { ok: false },
      );
      assert.deepEqual(
        await brokerPost(
          { ...env, HIGHLITE_AUTOMATION_BROKER_URL: 'https://example.convex.site/other' },
          props,
          { op: 'live' },
          4_096,
        ),
        { ok: false },
      );
    },
  );
});

test('brokerPost rejects redirects, non-success, and oversized responses', async () => {
  await withFetch(
    async () =>
      new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
    async () => {
      assert.deepEqual(await brokerPost(env, props, { op: 'live' }, 4_096), { ok: false });
    },
  );

  await withFetch(
    async () => new Response('no', { status: 403 }),
    async () => {
      assert.deepEqual(await brokerPost(env, props, { op: 'live' }, 4_096), { ok: false });
    },
  );

  await withFetch(
    async () => new Response('x'.repeat(128), { status: 200 }),
    async () => {
      assert.deepEqual(await brokerPost(env, props, { op: 'live' }, 32), { ok: false });
    },
  );
});

test('modelFromBroker returns provider JSON or a clean failure', async () => {
  await withFetch(
    async () => jsonResponse({ choices: [] }),
    async () => {
      assert.deepEqual(await modelFromBroker(env, props, { model: 'gpt-4.1-mini' }), {
        ok: true,
        status: 200,
        body: '{"choices":[]}',
      });
    },
  );

  await withFetch(
    async () => new Response('not-json', { status: 200 }),
    async () => {
      assert.deepEqual(await modelFromBroker(env, props, {}), { ok: false });
    },
  );
});

test('toolFromBroker preserves clean results and treats transport failure as uncertain', async () => {
  await withFetch(
    async () => jsonResponse({ ok: true, text: 'created' }),
    async () => {
      assert.deepEqual(await toolFromBroker(env, props, 'mcp_0_create', {}), {
        ok: true,
        text: 'created',
      });
    },
  );

  await withFetch(
    async () => jsonResponse({ ok: false, uncertain: false }),
    async () => {
      assert.deepEqual(await toolFromBroker(env, props, 'mcp_0_create', {}), {
        ok: false,
        uncertain: false,
      });
    },
  );

  await withFetch(
    async () => {
      throw new Error('timeout');
    },
    async () => {
      assert.deepEqual(await toolFromBroker(env, props, 'mcp_0_create', {}), {
        ok: false,
        uncertain: true,
      });
    },
  );

  await withFetch(
    async () => jsonResponse({ ok: false }),
    async () => {
      assert.deepEqual(await toolFromBroker(env, props, 'mcp_0_create', {}), {
        ok: false,
        uncertain: true,
      });
    },
  );

  // Logical plan names contain a dot and must still reach the broker.
  await withFetch(
    async () => jsonResponse({ ok: true, text: 'read' }),
    async () => {
      assert.deepEqual(await toolFromBroker(env, props, 'step.s0', {}), {
        ok: true,
        text: 'read',
      });
    },
  );

  // Invalid child input never reaches the broker.
  assert.deepEqual(await toolFromBroker(env, props, 'bad name', {}), {
    ok: false,
    uncertain: false,
  });
});

test('liveFromBroker converts malformed or failed checks to false', async () => {
  await withFetch(
    async () => jsonResponse({ ok: true }),
    async () => {
      assert.deepEqual(await liveFromBroker(env, props), { ok: true });
    },
  );

  await withFetch(
    async () => jsonResponse({ ok: 'yes' }),
    async () => {
      assert.deepEqual(await liveFromBroker(env, props), { ok: false });
    },
  );

  await withFetch(
    async () => new Response('down', { status: 503 }),
    async () => {
      assert.deepEqual(await liveFromBroker(env, props), { ok: false });
    },
  );
});
