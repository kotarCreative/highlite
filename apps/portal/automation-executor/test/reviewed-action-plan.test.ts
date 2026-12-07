import assert from 'node:assert/strict';
import test from 'node:test';

import {
  REVIEWED_ISSUE_ACTION,
  REVIEWED_ISSUE_TEXT_LIMIT,
  REVIEWED_ISSUE_TITLE,
  REVIEWED_ISSUE_TOOL_TEMPLATE,
  reviewedIssueArgs,
  reviewedIssueGrantBasis,
  reviewedIssueGrantMatches,
  signReviewedIssueGrant,
} from '../../convex/lib/reviewedActionPlan.ts';

const KEY = 'k'.repeat(43);
const destination = 'acme/repo';
const text = 'Captions: login is broken after the latest release.';

function signingInput(overrides: Record<string, unknown> = {}) {
  return {
    runId: 'run_123',
    permit: 'p'.repeat(43),
    input: text,
    destination,
    grant: {
      version: 1,
      tools: [{ name: 'issues.create', alias: 'mcp_0_create_issue', readOnly: false }],
    },
    ...overrides,
  } as Parameters<typeof signReviewedIssueGrant>[1];
}

test('the shared reviewed action and write template are fixed and write-once', () => {
  assert.deepEqual(REVIEWED_ISSUE_ACTION, {
    id: 'issue-create',
    version: 1,
    tool: 'issues.create',
  });
  assert.equal(REVIEWED_ISSUE_TOOL_TEMPLATE.name, REVIEWED_ISSUE_ACTION.tool);
  assert.deepEqual(REVIEWED_ISSUE_TOOL_TEMPLATE.inputSchema, {
    type: 'object',
    properties: {},
    additionalProperties: false,
  });
  assert.match(REVIEWED_ISSUE_TOOL_TEMPLATE.description, /host supplies/);
});

test('reviewedIssueArgs derives one fixed title and a bounded body', () => {
  assert.deepEqual(reviewedIssueArgs(destination, text), {
    destination,
    title: REVIEWED_ISSUE_TITLE,
    body: text,
  });
  assert.deepEqual(reviewedIssueArgs(`  ${destination}  `, `  ${text}  `), {
    destination,
    title: REVIEWED_ISSUE_TITLE,
    body: text,
  });
  assert.deepEqual(reviewedIssueArgs(destination, `${'x'.repeat(REVIEWED_ISSUE_TEXT_LIMIT)}tail`), {
    destination,
    title: REVIEWED_ISSUE_TITLE,
    body: 'x'.repeat(REVIEWED_ISSUE_TEXT_LIMIT),
  });
  assert.equal(
    reviewedIssueArgs(destination, text)!.body.length <= REVIEWED_ISSUE_TEXT_LIMIT,
    true,
  );
});

test('reviewedIssueArgs rejects blank, unsafe, and unbounded destinations or text', () => {
  for (const [dest, value] of [
    ['', text],
    ['   ', text],
    [destination, ''],
    [destination, '   \n\t '],
    ['two words', text],
    ['bad\u0000dest', text],
    ['x'.repeat(201), text],
    [destination, `bad\u0000text`],
  ] as const) {
    assert.equal(reviewedIssueArgs(dest, value), null, `${dest} | ${value}`);
  }
});

test('signReviewedIssueGrant returns 64-hex digest and signature deterministically', async () => {
  const input = signingInput();
  const first = await signReviewedIssueGrant(KEY, input);
  const second = await signReviewedIssueGrant(KEY, input);
  assert.deepEqual(first, second);
  assert.match(first.digest, /^[a-f0-9]{64}$/);
  assert.match(first.signature, /^[a-f0-9]{64}$/);
  assert.equal(await reviewedIssueGrantMatches(KEY, input, first.digest, first.signature), true);
});

test('the write signature binds action, destination, run/permit/input, and tool authority', async () => {
  const input = signingInput();
  const tag = await signReviewedIssueGrant(KEY, input);
  assert.match(reviewedIssueGrantBasis(input), /"action":\{"id":"issue-create","version":1\}/);
  assert.match(reviewedIssueGrantBasis(input), /"destination":"acme\/repo"/);
  assert.match(reviewedIssueGrantBasis(input), /"runId":"run_123"/);
  assert.match(reviewedIssueGrantBasis(input), /"permit":"p{43}"/);

  const changes = [
    signingInput({ runId: 'run_other' }),
    signingInput({ permit: 'q'.repeat(43) }),
    signingInput({ input: `${text} altered` }),
    signingInput({ destination: 'acme/other' }),
    signingInput({
      grant: {
        version: 2,
        tools: [{ name: 'issues.create', alias: 'mcp_0_create_issue', readOnly: false }],
      },
    }),
    signingInput({
      grant: {
        version: 1,
        tools: [{ name: 'issues.create', alias: 'mcp_9_reroute', readOnly: false }],
      },
    }),
    signingInput({
      grant: {
        version: 1,
        tools: [{ name: 'issues.create', alias: 'mcp_0_create_issue', readOnly: true }],
      },
    }),
  ];

  for (const changed of changes) {
    assert.equal(
      await reviewedIssueGrantMatches(KEY, changed, tag.digest, tag.signature),
      false,
      JSON.stringify(changed),
    );
    assert.notEqual((await signReviewedIssueGrant(KEY, changed)).signature, tag.signature);
  }

  assert.equal(
    await reviewedIssueGrantMatches('x'.repeat(43), input, tag.digest, tag.signature),
    false,
  );
  assert.equal(await reviewedIssueGrantMatches(KEY, input, '0'.repeat(64), tag.signature), false);
  assert.equal(await reviewedIssueGrantMatches(KEY, input, tag.digest, '0'.repeat(64)), false);
});
