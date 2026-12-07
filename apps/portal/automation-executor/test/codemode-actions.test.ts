import assert from 'node:assert/strict';
import test from 'node:test';

import {
  APPROVED_ACTIONS,
  ISSUE_TRIAGE,
  ISSUE_TRIAGE_SOURCE,
  REVIEWED_ISSUE_CREATE,
  REVIEWED_ISSUE_CREATE_SOURCE,
  approvedAction,
} from '../src/codemode-actions.ts';
import { CODEMODE_LIMITS } from '../src/codemode-protocol.ts';
import { REVIEWED_ISSUE_ACTION } from '../../convex/lib/reviewedActionPlan.ts';

test('the action catalog is version-pinned; read stays read-only and the write is write-once', () => {
  assert.equal(approvedAction('issue-triage', 1), ISSUE_TRIAGE);
  assert.equal(approvedAction('issue-triage', 2), null);
  assert.equal(approvedAction('issue-create', 1), REVIEWED_ISSUE_CREATE);
  assert.equal(approvedAction('issue-create', 2), null);
  assert.equal(approvedAction('unknown', 1), null);
  assert.equal(APPROVED_ACTIONS.length, 2);

  assert.equal(ISSUE_TRIAGE.mode, 'read');
  assert.deepEqual([...ISSUE_TRIAGE.readOnlyTools], ['issues.search']);
  assert.equal(ISSUE_TRIAGE.maxWrites ?? 0, 0);
  assert.ok(ISSUE_TRIAGE.maxToolCalls > 0);
  assert.ok(ISSUE_TRIAGE.maxToolCalls <= CODEMODE_LIMITS.toolCalls);

  assert.equal(REVIEWED_ISSUE_CREATE.id, REVIEWED_ISSUE_ACTION.id);
  assert.equal(REVIEWED_ISSUE_CREATE.version, REVIEWED_ISSUE_ACTION.version);
  assert.equal(REVIEWED_ISSUE_CREATE.mode, 'write');
  assert.deepEqual([...REVIEWED_ISSUE_CREATE.readOnlyTools], []);
  assert.deepEqual([...REVIEWED_ISSUE_CREATE.writeTools!], [REVIEWED_ISSUE_ACTION.tool]);
  assert.equal(REVIEWED_ISSUE_CREATE.maxWrites, 1);
  assert.equal(REVIEWED_ISSUE_CREATE.maxToolCalls, 1);
});

test('the issue-triage runner is static source with no host, model, or network binding', () => {
  assert.equal(ISSUE_TRIAGE.source, ISSUE_TRIAGE_SOURCE);
  for (const forbidden of [
    'fetch(',
    'import ',
    'require(',
    'eval(',
    'new Function',
    'process.',
    'import.meta',
    'WebSocket',
    'XMLHttpRequest',
    'apiKey',
    'Authorization',
    'model',
    'create',
    'comment',
    'transition',
    'delete',
  ]) {
    assert.equal(ISSUE_TRIAGE_SOURCE.includes(forbidden), false, forbidden);
  }
});

test('the issue-triage runner reads only the reviewed logical tool and bounded input', () => {
  assert.match(ISSUE_TRIAGE_SOURCE, /tools\.issues\.search\(/);
  assert.match(ISSUE_TRIAGE_SOURCE, /input\.summary/);
  assert.match(ISSUE_TRIAGE_SOURCE, /return \{ decision:/);
  assert.equal(ISSUE_TRIAGE_SOURCE.includes('mcp_'), false);
});

test('the reviewed write runner calls only the fixed logical tool once with no caller args', () => {
  assert.equal(REVIEWED_ISSUE_CREATE.source, REVIEWED_ISSUE_CREATE_SOURCE);
  assert.match(REVIEWED_ISSUE_CREATE_SOURCE, /tools\.issues\.create\(\{\}\)/);
  assert.equal((REVIEWED_ISSUE_CREATE_SOURCE.match(/tools\.issues\.create\(/g) ?? []).length, 1);
  assert.equal(REVIEWED_ISSUE_CREATE_SOURCE.includes('destination'), false);
  assert.equal(REVIEWED_ISSUE_CREATE_SOURCE.includes('mcp_'), false);
  for (const forbidden of [
    'fetch(',
    'import ',
    'require(',
    'eval(',
    'new Function',
    'process.',
    'import.meta',
    'WebSocket',
    'XMLHttpRequest',
    'apiKey',
    'Authorization',
    'model',
  ]) {
    assert.equal(REVIEWED_ISSUE_CREATE_SOURCE.includes(forbidden), false, forbidden);
  }
});
