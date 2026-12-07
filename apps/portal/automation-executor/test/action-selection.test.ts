import assert from 'node:assert/strict';
import test from 'node:test';

import { ACTION_SELECTION_LIMITS, parseActionSelection } from '../src/action-selection.ts';

const valid = {
  actionId: 'issue-triage',
  actionVersion: 1,
  input: { summary: 'Login is broken after the latest release.' },
};

test('a single model-style selection resolves to the reviewed action', () => {
  const parsed = parseActionSelection(JSON.stringify(valid));
  assert.deepEqual(parsed, valid);
  assert.deepEqual(parseActionSelection(valid), valid);
});

test('selection rejects any invented tool, code, source, grant, or extra field', () => {
  for (const extra of [
    { tools: ['issues.search'] },
    { source: 'await tools.issues.search({})' },
    { code: 'return 1' },
    { grant: { version: 1 } },
    { model: 'gpt-4.1-mini' },
    { prompt: 'do more' },
    { actionId2: 'issue-triage' },
  ]) {
    assert.equal(parseActionSelection(JSON.stringify({ ...valid, ...extra })), null, String(extra));
  }
});

test('selection rejects unknown actions, versions, and malformed ids', () => {
  assert.equal(parseActionSelection({ ...valid, actionId: 'invented-action' }), null);
  assert.equal(parseActionSelection({ ...valid, actionVersion: 2 }), null);
  assert.equal(parseActionSelection({ ...valid, actionVersion: 0 }), null);
  assert.equal(parseActionSelection({ ...valid, actionId: 'Issue-Triage' }), null);
  assert.equal(parseActionSelection({ ...valid, actionId: 'bad_id' }), null);
});

test('selection cannot choose the reviewed write action', () => {
  assert.equal(
    parseActionSelection({
      actionId: 'issue-create',
      actionVersion: 1,
      input: 'Captions: login is broken.',
    }),
    null,
  );
  assert.equal(
    parseActionSelection({
      actionId: 'issue-create',
      actionVersion: 1,
      input: { summary: 'Login is broken.' },
    }),
    null,
  );
});

test('selection rejects malformed, oversized, and non-object output', () => {
  assert.equal(parseActionSelection('not-json'), null);
  assert.equal(parseActionSelection('{"actionId":"issue-triage"}'), null);
  assert.equal(parseActionSelection([]), null);
  assert.equal(parseActionSelection(null), null);
  assert.equal(parseActionSelection(42), null);
  assert.equal(
    parseActionSelection(JSON.stringify({ ...valid, input: { summary: 'x'.repeat(8_001) } })),
    null,
  );
  assert.equal(parseActionSelection('x'.repeat(ACTION_SELECTION_LIMITS.bytes + 1)), null);
  assert.equal(parseActionSelection({ ...valid, input: undefined }), null);
  assert.equal(parseActionSelection({ ...valid, input: { nested: { __proto__: {} } } }), null);
});

test('the parsed selection drops nothing and cannot carry a runner', () => {
  const parsed = parseActionSelection(JSON.stringify(valid));
  assert.notEqual(parsed, null);
  assert.deepEqual(Object.keys(parsed!).sort(), ['actionId', 'actionVersion', 'input']);
  assert.equal('source' in parsed!, false);
  assert.equal('tools' in parsed!, false);
  assert.equal('grant' in parsed!, false);
  assert.equal('code' in parsed!, false);
});
