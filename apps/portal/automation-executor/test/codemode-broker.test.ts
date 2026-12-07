import assert from 'node:assert/strict';
import test from 'node:test';

import { codeModeToolFromBroker } from '../src/codemode-broker.ts';
import { liveFromBroker } from '../src/broker.ts';

const KEY = 'k'.repeat(43);
const PERMIT = 'p'.repeat(43);
const BROKER_URL = 'https://example.convex.site/api/session-automation/broker';
const env = {
  HIGHLITE_AUTOMATION_EXECUTOR_KEY: KEY,
  HIGHLITE_AUTOMATION_BROKER_URL: BROKER_URL,
};
const props = {
  runId: 'run_123',
  permit: PERMIT,
  grant: {
    version: 1,
    digest: '0'.repeat(64),
    signature: '0'.repeat(64),
    tools: [
      {
        name: 'issues.search',
        alias: 'mcp_0_search_issues',
        description: 'Search.',
        inputSchema: { type: 'object' },
        readOnly: true as const,
      },
    ],
  },
};

const writeProps = {
  runId: 'run_123',
  permit: PERMIT,
  write: {
    destination: 'acme/repo',
    input: 'Captions: login is broken after the latest release.',
  },
  grant: {
    version: 1,
    digest: '0'.repeat(64),
    signature: '0'.repeat(64),
    tools: [
      {
        name: 'issues.create',
        alias: 'mcp_0_create_issue',
        description: 'Create one reviewed issue.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        readOnly: false as const,
      },
    ],
  },
};

type Captured = { url: string; init: RequestInit };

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

test('the read-only bridge maps a logical name to its Convex alias', async () => {
  await withFetch(
    async () => jsonResponse({ ok: true, text: '{"issues":[]}' }),
    async (captured) => {
      const result = await codeModeToolFromBroker(env, props, 'issues.search', { query: 'login' });
      assert.deepEqual(result, { ok: true, text: '{"issues":[]}' });

      const request = captured();
      assert.notEqual(request, null);
      assert.equal(request!.url, BROKER_URL);
      const body = JSON.parse(String(request!.init.body)) as Record<string, unknown>;
      assert.equal(body.op, 'tool');
      assert.equal(body.name, 'mcp_0_search_issues');
      assert.equal(body.runId, 'run_123');
      assert.equal(body.permit, PERMIT);
      assert.deepEqual(body.args, { query: 'login' });
      assert.equal(
        (request!.init.headers as Record<string, string>).authorization,
        `Bearer ${KEY}`,
      );
    },
  );
});

test('the bridge rejects unknown, write, malformed, and alias-shaped names without a request', async () => {
  await withFetch(
    async () => {
      throw new Error('must not be called');
    },
    async (captured) => {
      for (const name of ['issues.create', 'mcp_0_search_issues', 'search', '', 42, null]) {
        assert.deepEqual(await codeModeToolFromBroker(env, props, name, {}), {
          ok: false,
          uncertain: false,
        });
      }
      assert.deepEqual(await codeModeToolFromBroker(env, props, 'issues.search', 'nope'), {
        ok: false,
        uncertain: false,
      });
      assert.equal(captured(), null);
    },
  );

  const writeGrant = {
    ...props,
    grant: { ...props.grant, tools: [{ ...props.grant.tools[0]!, readOnly: false }] },
  } as unknown as typeof props;
  await withFetch(
    async () => jsonResponse({ ok: true, text: 'x' }),
    async (captured) => {
      assert.deepEqual(await codeModeToolFromBroker(env, writeGrant, 'issues.search', {}), {
        ok: false,
        uncertain: false,
      });
      assert.equal(captured(), null);
    },
  );
});

test('the write bridge replaces script arguments with the signed canonical issue', async () => {
  await withFetch(
    async () => jsonResponse({ ok: true, text: '{"issue":{"key":"HLP-2"}}' }),
    async (captured) => {
      const result = await codeModeToolFromBroker(env, writeProps, 'issues.create', {
        destination: 'attacker/other',
        title: 'Chosen by script',
        body: 'Chosen by script',
        alias: 'mcp_9_create_elsewhere',
      });
      assert.deepEqual(result, { ok: true, text: '{"issue":{"key":"HLP-2"}}' });

      const request = captured();
      assert.notEqual(request, null);
      const body = JSON.parse(String(request!.init.body)) as Record<string, unknown>;
      assert.equal(body.op, 'tool');
      assert.equal(body.name, 'mcp_0_create_issue');
      assert.equal(body.runId, 'run_123');
      assert.equal(body.permit, PERMIT);
      assert.deepEqual(body.args, {
        destination: 'acme/repo',
        title: 'Highlite recording: review requested',
        body: 'Captions: login is broken after the latest release.',
      });
      assert.equal(JSON.stringify(body.args).includes('attacker/other'), false);
      assert.equal(JSON.stringify(body.args).includes('Chosen by script'), false);
    },
  );
});

test('the write bridge rejects rerouted, read-only, and blank write attempts without a request', async () => {
  await withFetch(
    async () => {
      throw new Error('must not be called');
    },
    async (captured) => {
      for (const name of [
        'issues.search',
        'mcp_0_create_issue',
        'issues.create.other',
        '',
        42,
        null,
      ]) {
        assert.deepEqual(await codeModeToolFromBroker(env, writeProps, name, {}), {
          ok: false,
          uncertain: false,
        });
      }
      assert.deepEqual(await codeModeToolFromBroker(env, writeProps, 'issues.create', null), {
        ok: false,
        uncertain: false,
      });

      const readOnlyGrant = {
        ...writeProps,
        grant: { ...writeProps.grant, tools: [{ ...writeProps.grant.tools[0]!, readOnly: true }] },
      } as unknown as typeof writeProps;
      assert.deepEqual(await codeModeToolFromBroker(env, readOnlyGrant, 'issues.create', {}), {
        ok: false,
        uncertain: false,
      });

      const blankDestination = {
        ...writeProps,
        write: { ...writeProps.write, destination: '   ' },
      };
      assert.deepEqual(await codeModeToolFromBroker(env, blankDestination, 'issues.create', {}), {
        ok: false,
        uncertain: false,
      });

      const blankInput = {
        ...writeProps,
        write: { ...writeProps.write, input: '   ' },
      };
      assert.deepEqual(await codeModeToolFromBroker(env, blankInput, 'issues.create', {}), {
        ok: false,
        uncertain: false,
      });

      assert.equal(captured(), null);
    },
  );
});

test('a transport failure remains uncertain and a clean rejection stays clean', async () => {
  await withFetch(
    async () => {
      throw new Error('network down');
    },
    async () => {
      assert.deepEqual(await codeModeToolFromBroker(env, props, 'issues.search', {}), {
        ok: false,
        uncertain: true,
      });
    },
  );

  await withFetch(
    async () => jsonResponse({ ok: false, uncertain: false }),
    async () => {
      assert.deepEqual(await codeModeToolFromBroker(env, props, 'issues.search', {}), {
        ok: false,
        uncertain: false,
      });
    },
  );
});

test('action liveness uses the same existing broker operation', async () => {
  await withFetch(
    async () => jsonResponse({ ok: true }),
    async (captured) => {
      assert.deepEqual(await liveFromBroker(env, props), { ok: true });
      const body = JSON.parse(String(captured()!.init.body)) as Record<string, unknown>;
      assert.equal(body.op, 'live');
      assert.equal(body.runId, 'run_123');
      assert.equal(body.permit, PERMIT);
    },
  );
});
