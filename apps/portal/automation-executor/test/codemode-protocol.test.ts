import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REVIEWED_ISSUE_ACTION,
  reviewedIssueGrantMatches,
  signReviewedIssueGrant,
} from '../../convex/lib/reviewedActionPlan.ts';
import {
  CODEMODE_LIMITS,
  codemodeGrantBasis,
  codemodeGrantDigest,
  codemodeGrantDigestMatches,
  codemodeGrantSignature,
  codemodeGrantSignatureMatches,
  parseCodeModeOutcome,
  parseCodeModeRunInput,
} from '../src/codemode-protocol.ts';

const KEY = 'k'.repeat(43);
const RUN_ID = 'run_123';
const PERMIT = 'p'.repeat(43);
const WRITE_DESTINATION = 'acme/repo';
const WRITE_INPUT = 'Captions: login is broken after the latest release.';

const tool = {
  name: 'issues.search',
  alias: 'mcp_0_search_issues',
  description: 'Search existing issues.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  readOnly: true as const,
};

const writeTool = {
  name: 'issues.create',
  alias: 'mcp_0_create_issue',
  description: 'Create one reviewed issue.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  readOnly: false as const,
};

async function grant(overrides: Record<string, unknown> = {}) {
  const value = {
    version: 1,
    tools: [tool],
    ...overrides,
  };
  const authority = { version: value.version, tools: value.tools };
  return {
    ...value,
    digest: await codemodeGrantDigest(authority),
    signature: await codemodeGrantSignature(authority, KEY),
  };
}

async function run(overrides: Record<string, unknown> = {}) {
  return {
    runId: RUN_ID,
    permit: PERMIT,
    actionId: 'issue-triage',
    actionVersion: 1,
    input: { summary: 'Login is broken' },
    grant: await grant(),
    ...overrides,
  };
}

async function writeRun(
  bodyOverrides: Record<string, unknown> = {},
  grantOverrides: Record<string, unknown> = {},
) {
  const body = {
    runId: RUN_ID,
    permit: PERMIT,
    actionId: REVIEWED_ISSUE_ACTION.id,
    actionVersion: REVIEWED_ISSUE_ACTION.version,
    destination: WRITE_DESTINATION,
    input: WRITE_INPUT,
    ...bodyOverrides,
  };
  const version = typeof grantOverrides.version === 'number' ? grantOverrides.version : 1;
  const tools = Array.isArray(grantOverrides.tools) ? grantOverrides.tools : [writeTool];
  const tag = await signReviewedIssueGrant(KEY, {
    runId: body.runId as string,
    permit: body.permit as string,
    input: body.input as string,
    destination: body.destination as string,
    grant: { version, tools: tools as (typeof writeTool)[] },
  });
  return {
    ...body,
    grant: {
      version,
      tools,
      ...tag,
      ...grantOverrides,
    },
  };
}

test('parseCodeModeRunInput accepts the reviewed action and read-only grant', async () => {
  const parsed = parseCodeModeRunInput(await run());
  assert.notEqual(parsed, null);
  assert.equal(parsed!.mode, 'read');
  assert.equal(parsed!.actionId, 'issue-triage');
  assert.equal(parsed!.grant.tools[0]!.readOnly, true);
  assert.equal(parsed!.maxToolCalls, 2);
  assert.deepEqual(parsed!.input, { summary: 'Login is broken' });
});

test('parseCodeModeRunInput accepts the reviewed write with destination and string input', async () => {
  const parsed = parseCodeModeRunInput(await writeRun());
  assert.notEqual(parsed, null);
  assert.equal(parsed!.mode, 'write');
  assert.equal(parsed!.actionId, 'issue-create');
  assert.equal(parsed!.actionVersion, 1);
  assert.equal(parsed!.destination, WRITE_DESTINATION);
  assert.equal(parsed!.input, WRITE_INPUT);
  assert.equal(parsed!.grant.tools[0]!.readOnly, false);
  assert.equal(parsed!.maxToolCalls, 1);
});

test('the reviewed write rejects object input, blank text, and missing or unsafe destinations', async () => {
  for (const body of [
    { input: { summary: 'not a string' } },
    { input: '' },
    { input: '   \n\t ' },
    { input: 'x'.repeat(CODEMODE_LIMITS.inputStringChars + 1) },
    { destination: '' },
    { destination: '   ' },
    { destination: 'two words' },
    { destination: `bad\u0000dest` },
    { destination: 'x'.repeat(201) },
    { destination: undefined },
  ]) {
    assert.equal(parseCodeModeRunInput(await writeRun(body)), null, JSON.stringify(body));
  }
});

test('the reviewed write rejects read grants, extra tools, and non-catalog tools', async () => {
  assert.equal(
    parseCodeModeRunInput(await writeRun({}, { tools: [{ ...writeTool, readOnly: true }] })),
    null,
  );
  assert.equal(
    parseCodeModeRunInput(
      await writeRun({}, { tools: [writeTool, { ...writeTool, name: 'issues.search' }] }),
    ),
    null,
  );
  assert.equal(
    parseCodeModeRunInput(
      await writeRun({}, { tools: [{ ...writeTool, name: 'issues.search', readOnly: false }] }),
    ),
    null,
  );
});

test('a read action cannot accept the reviewed write grant', async () => {
  const parsed = parseCodeModeRunInput(
    await run({ grant: await writeRun().then((body) => body.grant) }),
  );
  assert.equal(parsed, null);
});

test('parseCodeModeRunInput rejects unknown or mismatched actions', async () => {
  assert.equal(parseCodeModeRunInput(await run({ actionId: 'unknown-action' })), null);
  assert.equal(parseCodeModeRunInput(await run({ actionVersion: 2 })), null);
  assert.equal(parseCodeModeRunInput(await run({ actionVersion: 0 })), null);
  assert.equal(parseCodeModeRunInput(await run({ actionId: 'bad_action' })), null);
});

test('parseCodeModeRunInput rejects any write-capable or extra tool', async () => {
  assert.equal(
    parseCodeModeRunInput(
      await run({ grant: await grant({ tools: [{ ...tool, readOnly: false }] }) }),
    ),
    null,
  );
  assert.equal(
    parseCodeModeRunInput(
      await run({
        grant: await grant({
          tools: [{ ...tool, name: 'issues.create', alias: 'mcp_0_create_issue' }],
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseCodeModeRunInput(
      await run({
        grant: await grant({
          tools: [tool, { ...tool, name: 'issues.get', alias: 'mcp_0_get_issue' }],
        }),
      }),
    ),
    null,
  );
});

test('parseCodeModeRunInput rejects duplicate names, duplicate aliases, and bad aliases', async () => {
  assert.equal(
    parseCodeModeRunInput(
      await run({
        grant: await grant({
          tools: [tool, { ...tool, alias: 'mcp_1_search_issues' }],
        }),
      }),
    ),
    null,
  );
  assert.equal(
    parseCodeModeRunInput(
      await run({
        grant: await grant({
          tools: [tool, { ...tool, name: 'issues.find', alias: tool.alias }],
        }),
      }),
    ),
    null,
  );
  for (const alias of ['', 'has space', 'mcp.0.search', 'x'.repeat(65)]) {
    assert.equal(
      parseCodeModeRunInput(await run({ grant: await grant({ tools: [{ ...tool, alias }] }) })),
      null,
      alias,
    );
  }
});

test('parseCodeModeRunInput bounds input data and rejects unsafe keys', async () => {
  assert.equal(
    parseCodeModeRunInput(
      await run({ input: { summary: 'x'.repeat(CODEMODE_LIMITS.inputStringChars + 1) } }),
    ),
    null,
  );
  assert.equal(parseCodeModeRunInput(await run({ input: { nested: { __proto__: {} } } })), null);
  assert.equal(
    parseCodeModeRunInput(
      await run({ input: { nested: { a: { b: { c: { d: { e: { f: {} } } } } } } } }),
    ),
    null,
  );
  assert.equal(parseCodeModeRunInput(await run({ input: 'not-an-object' })), null);
  assert.equal(parseCodeModeRunInput(await run({ input: { value: undefined } })), null);
});

test('parseCodeModeRunInput rejects malformed identity, digest, and body', async () => {
  assert.equal(parseCodeModeRunInput(null), null);
  assert.equal(parseCodeModeRunInput(await run({ runId: '' })), null);
  assert.equal(parseCodeModeRunInput(await run({ permit: 'short' })), null);
  const badDigest = await run();
  badDigest.grant.digest = 'A'.repeat(64);
  assert.equal(parseCodeModeRunInput(badDigest), null);
  const badSignature = await run();
  badSignature.grant.signature = 'not-hex';
  assert.equal(parseCodeModeRunInput(badSignature), null);
  const missingTools = await run();
  missingTools.grant.tools = [];
  assert.equal(parseCodeModeRunInput(missingTools), null);
});

test('grant digest covers only the sorted version/name/alias authority', async () => {
  const first = {
    version: 3,
    tools: [
      { name: 'z.last', alias: 'mcp_0_z' },
      { name: 'a.first', alias: 'mcp_1_a' },
    ],
  };
  const second = {
    version: 3,
    tools: [
      { name: 'a.first', alias: 'mcp_1_a' },
      { name: 'z.last', alias: 'mcp_0_z' },
    ],
  };
  assert.equal(codemodeGrantBasis(first), codemodeGrantBasis(second));
  assert.equal(await codemodeGrantDigest(first), await codemodeGrantDigest(second));
  assert.notEqual(
    await codemodeGrantDigest(first),
    await codemodeGrantDigest({
      version: 3,
      tools: [
        { name: 'a.first', alias: 'mcp_different' },
        { name: 'z.last', alias: 'mcp_0_z' },
      ],
    }),
  );

  const full = {
    version: 3,
    digest: await codemodeGrantDigest(first),
    signature: await codemodeGrantSignature(first, KEY),
    tools: [
      { ...tool, ...first.tools[0]!, name: 'a.first', alias: 'mcp_1_a' },
      { ...tool, ...first.tools[1]!, name: 'z.last', alias: 'mcp_0_z' },
    ],
  };
  assert.equal(await codemodeGrantDigestMatches(full), true);
  assert.equal(
    await codemodeGrantDigestMatches({ ...full, digest: await codemodeGrantDigest(second) }),
    true,
  );
  assert.equal(await codemodeGrantDigestMatches({ ...full, digest: '0'.repeat(64) }), false);

  assert.equal(await codemodeGrantSignatureMatches(full, KEY), true);
  assert.equal(await codemodeGrantSignatureMatches(full, 'x'.repeat(43)), false);
  assert.equal(
    await codemodeGrantSignatureMatches({ ...full, signature: '0'.repeat(64) }, KEY),
    false,
  );
  assert.equal(
    await codemodeGrantSignatureMatches(
      {
        ...full,
        signature: await codemodeGrantSignature(
          { version: 3, tools: [{ name: 'a.first', alias: 'mcp_changed' }] },
          KEY,
        ),
      },
      KEY,
    ),
    false,
  );
});

test('the write grant binds action identity, destination, run/permit/input, and tool authority', async () => {
  const body = await writeRun();
  const input = {
    runId: body.runId,
    permit: body.permit,
    input: body.input,
    destination: body.destination,
    grant: {
      version: body.grant.version,
      tools: body.grant.tools,
    },
  };

  assert.equal(
    await reviewedIssueGrantMatches(KEY, input, body.grant.digest, body.grant.signature),
    true,
  );
  assert.equal(
    await reviewedIssueGrantMatches(KEY, input, '0'.repeat(64), body.grant.signature),
    false,
  );
  assert.equal(
    await reviewedIssueGrantMatches(KEY, input, body.grant.digest, '0'.repeat(64)),
    false,
  );
  assert.equal(
    await reviewedIssueGrantMatches('x'.repeat(43), input, body.grant.digest, body.grant.signature),
    false,
  );

  for (const changed of [
    { ...input, runId: 'run_other' },
    { ...input, permit: 'q'.repeat(43) },
    { ...input, input: `${input.input} altered` },
    { ...input, destination: 'acme/other' },
    { ...input, grant: { ...input.grant, version: 2 } },
    {
      ...input,
      grant: { ...input.grant, tools: [{ ...input.grant.tools[0], alias: 'mcp_other' }] },
    },
    {
      ...input,
      grant: { ...input.grant, tools: [{ ...input.grant.tools[0], readOnly: true }] },
    },
  ]) {
    assert.equal(
      await reviewedIssueGrantMatches(KEY, changed, body.grant.digest, body.grant.signature),
      false,
      JSON.stringify(changed),
    );
  }
});

test('a write grant signature cannot be reused by the read action basis', async () => {
  const body = await writeRun();
  assert.equal(await codemodeGrantSignatureMatches(body.grant, KEY), false);
  assert.equal(await codemodeGrantDigestMatches(body.grant), false);
});

test('parseCodeModeOutcome accepts only the closed sandbox result shape', () => {
  assert.deepEqual(parseCodeModeOutcome({ ok: true, toolCalls: 1 }), { ok: true, toolCalls: 1 });
  assert.deepEqual(
    parseCodeModeOutcome({ ok: false, kind: 'tool', uncertain: true, toolCalls: 1 }),
    {
      ok: false,
      kind: 'tool',
      uncertain: true,
      toolCalls: 1,
    },
  );
  assert.equal(parseCodeModeOutcome({ ok: true, toolCalls: -1 }), null);
  assert.equal(parseCodeModeOutcome({ ok: true, toolCalls: 11 }), null);
  assert.equal(
    parseCodeModeOutcome({ ok: false, kind: 'nope', uncertain: false, toolCalls: 0 }),
    null,
  );
  assert.equal(parseCodeModeOutcome({ ok: false, kind: 'tool', toolCalls: 0 }), null);
  assert.equal(parseCodeModeOutcome('done'), null);
});
