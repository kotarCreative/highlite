import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AUTOMATION_BROKER_PATH,
  LIMITS,
  authorized,
  isConfiguredExecutorKey,
  normalizeBrokerUrl,
  parseRunInput,
  sanitizeModelBody,
  toRunStatus,
} from '../src/protocol.ts';

const KEY = 'k'.repeat(43);
const PERMIT = 'p'.repeat(43);

const validRun = {
  runId: 'run_123',
  permit: PERMIT,
  model: { providerId: 'openai', config: { defaultModel: 'gpt-4.1-mini' } },
  prompt: '  Create one issue.  ',
  recordingText: 'User opened settings.',
  tools: [
    {
      name: 'mcp_0_create_issue',
      description: ' Create an issue. ',
      inputSchema: { type: 'object', properties: { summary: { type: 'string' } } },
    },
  ],
};

test('parseRunInput accepts the documented body and trims prompt/tool copy', () => {
  const parsed = parseRunInput(validRun);
  assert.notEqual(parsed, null);
  assert.equal(parsed!.prompt, 'Create one issue.');
  assert.equal(parsed!.tools[0]!.description, 'Create an issue.');
  assert.deepEqual(parsed!.model.config, { defaultModel: 'gpt-4.1-mini' });
});

test('parseRunInput rejects malformed identities and providers', () => {
  assert.equal(parseRunInput({ ...validRun, runId: '' }), null);
  assert.equal(parseRunInput({ ...validRun, runId: 'bad id' }), null);
  assert.equal(parseRunInput({ ...validRun, permit: 'short' }), null);
  assert.equal(parseRunInput({ ...validRun, permit: 'p'.repeat(300) }), null);
  assert.equal(parseRunInput({ ...validRun, model: { providerId: 'gemini', config: {} } }), null);
});

test('parseRunInput rejects credential-shaped config and oversized input', () => {
  assert.equal(
    parseRunInput({
      ...validRun,
      model: { providerId: 'openai', config: { apiKey: 'sk-secret' } },
    }),
    null,
  );
  assert.equal(
    parseRunInput({ ...validRun, model: { providerId: 'openai', config: { authorization: 'x' } } }),
    null,
  );
  assert.equal(parseRunInput({ ...validRun, prompt: 'x'.repeat(LIMITS.promptChars + 1) }), null);
  assert.equal(
    parseRunInput({ ...validRun, recordingText: 'x'.repeat(LIMITS.recordingChars + 1) }),
    null,
  );
});

test('parseRunInput rejects tool registry abuse', () => {
  assert.equal(parseRunInput({ ...validRun, tools: 'not-an-array' }), null);
  assert.equal(
    parseRunInput({
      ...validRun,
      tools: Array.from({ length: LIMITS.tools + 1 }, (_, index) => ({
        name: `tool_${index}`,
        description: 'x',
        inputSchema: {},
      })),
    }),
    null,
  );
  assert.equal(
    parseRunInput({
      ...validRun,
      tools: [{ name: 'bad name', description: 'x', inputSchema: {} }],
    }),
    null,
  );
  assert.equal(
    parseRunInput({
      ...validRun,
      tools: [
        { name: 'same', description: 'x', inputSchema: {} },
        { name: 'same', description: 'y', inputSchema: {} },
      ],
    }),
    null,
  );
  assert.equal(
    parseRunInput({
      ...validRun,
      tools: [
        {
          name: 'ok',
          description: 'x',
          inputSchema: { blob: 'x'.repeat(LIMITS.toolSchemaChars + 1) },
        },
      ],
    }),
    null,
  );
});

test('normalizeBrokerUrl accepts only the exact broker endpoint', () => {
  assert.equal(
    normalizeBrokerUrl('https://example.convex.site/api/session-automation/broker'),
    'https://example.convex.site/api/session-automation/broker',
  );
  assert.equal(
    normalizeBrokerUrl('http://127.0.0.1:3211/api/session-automation/broker'),
    'http://127.0.0.1:3211/api/session-automation/broker',
  );
  assert.equal(
    normalizeBrokerUrl('https://example.convex.site/api/session-automation/broker/'),
    null,
  );
  assert.equal(
    normalizeBrokerUrl('https://example.convex.site/api/session-automation/broker?x=1'),
    null,
  );
  assert.equal(normalizeBrokerUrl('https://example.convex.site/other'), null);
  assert.equal(
    normalizeBrokerUrl('http://example.convex.site/api/session-automation/broker'),
    null,
  );
  assert.equal(
    normalizeBrokerUrl('https://user:pass@example.convex.site/api/session-automation/broker'),
    null,
  );
  assert.equal(normalizeBrokerUrl(undefined), null);
  assert.equal(AUTOMATION_BROKER_PATH, '/api/session-automation/broker');
});

test('authorized compares the exact bearer key without accepting near misses', async () => {
  assert.equal(isConfiguredExecutorKey(KEY), true);
  assert.equal(isConfiguredExecutorKey('short'), false);
  assert.equal(await authorized(`Bearer ${KEY}`, KEY), true);
  assert.equal(await authorized(`Bearer ${KEY}x`, KEY), false);
  assert.equal(await authorized(`Bearer ${'k'.repeat(42)}`, KEY), false);
  assert.equal(await authorized(KEY, KEY), false);
  assert.equal(await authorized(null, KEY), false);
});

test('sanitizeModelBody strips capability and header material', () => {
  const body = sanitizeModelBody({
    model: 'gpt-4.1-mini',
    runId: 'run_123',
    permit: PERMIT,
    authorization: 'Bearer leaked',
    headers: { authorization: 'Bearer leaked' },
    'x-api-key': 'leaked',
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.notEqual(body, null);
  assert.deepEqual(Object.keys(body!).sort(), ['messages', 'model']);
  assert.equal('runId' in body!, false);
  assert.equal('permit' in body!, false);
  assert.equal('authorization' in body!, false);
  assert.equal('headers' in body!, false);
  assert.equal(sanitizeModelBody('nope'), null);
  assert.equal(sanitizeModelBody({ blob: 'x'.repeat(LIMITS.modelBodyBytes + 1) }), null);
});

test('toRunStatus accepts only the four terminal statuses', () => {
  assert.equal(toRunStatus('done'), 'done');
  assert.equal(toRunStatus('failed'), 'failed');
  assert.equal(toRunStatus('uncertain'), 'uncertain');
  assert.equal(toRunStatus('stopped'), 'stopped');
  assert.equal(toRunStatus('completed'), 'uncertain');
  assert.equal(toRunStatus(undefined), 'uncertain');
});
