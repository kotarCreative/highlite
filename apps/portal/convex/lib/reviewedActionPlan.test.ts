import { describe, expect, it } from 'vitest';

import {
  REVIEWED_ISSUE_ACTION,
  REVIEWED_ISSUE_TEXT_LIMIT,
  REVIEWED_ISSUE_TITLE,
  reviewedIssueArgs,
  reviewedIssueGrantMatches,
  signReviewedIssueGrant,
} from './reviewedActionPlan';

const KEY = 'k'.repeat(43);
const DESTINATION = 'acme/repo';
const TEXT = 'Captions: login is broken after the latest release.';

function signingInput(overrides: Record<string, unknown> = {}) {
  return {
    runId: 'run_123',
    permit: 'p'.repeat(43),
    input: TEXT,
    destination: DESTINATION,
    grant: {
      version: 1,
      tools: [{ name: 'issues.create', alias: 'mcp_0_create_issue', readOnly: false }],
    },
    ...overrides,
  } as Parameters<typeof signReviewedIssueGrant>[1];
}

describe('reviewed issue plan', () => {
  it('pins the reviewed action and derives one fixed-title issue', () => {
    expect(REVIEWED_ISSUE_ACTION).toEqual({
      id: 'issue-create',
      version: 1,
      tool: 'issues.create',
    });
    expect(reviewedIssueArgs(DESTINATION, TEXT)).toEqual({
      destination: DESTINATION,
      title: REVIEWED_ISSUE_TITLE,
      body: TEXT,
    });
    expect(
      reviewedIssueArgs(DESTINATION, `${'x'.repeat(REVIEWED_ISSUE_TEXT_LIMIT)}tail`)?.body,
    ).toBe('x'.repeat(REVIEWED_ISSUE_TEXT_LIMIT));
  });

  it('rejects blank text, blank destinations, and unsafe values', () => {
    expect(reviewedIssueArgs(DESTINATION, '')).toBeNull();
    expect(reviewedIssueArgs(DESTINATION, '   \n\t ')).toBeNull();
    expect(reviewedIssueArgs('   ', TEXT)).toBeNull();
    expect(reviewedIssueArgs('two words', TEXT)).toBeNull();
    expect(reviewedIssueArgs('bad\u0000dest', TEXT)).toBeNull();
    expect(reviewedIssueArgs(DESTINATION, 'bad\u0000text')).toBeNull();
  });

  it('binds the grant to action, destination, run/permit/input, and authority', async () => {
    const input = signingInput();
    const tag = await signReviewedIssueGrant(KEY, input);
    expect(tag.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(tag.signature).toMatch(/^[a-f0-9]{64}$/);
    expect(await reviewedIssueGrantMatches(KEY, input, tag.digest, tag.signature)).toBe(true);

    for (const changed of [
      signingInput({ runId: 'run_other' }),
      signingInput({ permit: 'q'.repeat(43) }),
      signingInput({ input: `${TEXT} altered` }),
      signingInput({ destination: 'acme/other' }),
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
    ]) {
      expect(await reviewedIssueGrantMatches(KEY, changed, tag.digest, tag.signature)).toBe(false);
    }
    expect(await reviewedIssueGrantMatches('x'.repeat(43), input, tag.digest, tag.signature)).toBe(
      false,
    );
  });
});
