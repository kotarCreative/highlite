import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const require = createRequire(new URL('../packages/sdk/package.json', import.meta.url));
const JSZip = require('jszip');
const exec = promisify(execFile);

const READ_TOKEN = 'smoke-read';
const INGEST_TOKEN = 'smoke-ingest';
const JIRA_EMAIL = 'tester@example.com';
const JIRA_TOKEN = 'jira-smoke-secret';
const PROMPT_MARKER = 'Focus on usability defects and preserve evidence references.';
const tempRoot =
  process.env.HIGHLITE_SMOKE_TMPDIR ?? (existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir());
const root = await mkdtemp(join(tempRoot, 'highlite-recipes-'));
const configDir = join(root, 'config');
const binary = fileURLToPath(
  new URL(
    `../target/debug/highlite-relay${process.platform === 'win32' ? '.exe' : ''}`,
    import.meta.url,
  ),
);
const basic = `Basic ${Buffer.from(`${JIRA_EMAIL}:${JIRA_TOKEN}`).toString('base64')}`;
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let relay;
let address;
let aiCalls = 0;
let metadataFailure = false;
const issues = [];
const attachments = [];

const remote = httpServer(async (request, response) => {
  if (request.method === 'GET') {
    response.setHeader('Content-Type', 'application/json');
    if (metadataFailure || request.headers.authorization !== basic) {
      response.statusCode = 502;
      response.end(JSON.stringify({ error: 'jira-smoke-secret must never be echoed' }));
      return;
    }
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/rest/api/3/myself') {
      response.end(
        JSON.stringify({ accountId: 'tester', active: true, displayName: 'Alex at Highlite' }),
      );
    } else if (url.pathname === '/rest/api/3/project/search') {
      response.end(
        JSON.stringify({
          isLast: true,
          values: [
            { key: 'TEAM', name: 'Product experience' },
            { key: 'WEB', name: 'Website' },
          ],
        }),
      );
    } else if (url.pathname === '/rest/api/3/issue/createmeta/TEAM/issuetypes') {
      response.end(
        JSON.stringify({
          total: 2,
          issueTypes: [
            { id: '10001', name: 'Bug', subtask: false },
            { id: '10002', name: 'Task', subtask: false },
          ],
        }),
      );
    } else if (url.pathname === '/rest/api/3/issue/createmeta/WEB/issuetypes') {
      response.end(
        JSON.stringify({ total: 1, issueTypes: [{ id: '10004', name: 'Story', subtask: false }] }),
      );
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
    return;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  response.setHeader('Content-Type', 'application/json');
  if (request.url === '/v1/chat/completions') {
    const input = JSON.parse(body.toString());
    aiCalls += 1;
    assert.ok(input.messages[0].content.includes(PROMPT_MARKER));
    assert.ok(input.messages[0].content.includes('Jira attachment sharing is enabled'));
    assert.ok(!JSON.stringify(input).includes(JIRA_TOKEN));
    response.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                summary: 'Captured usability defect',
                description: 'Observed: the action failed. Evidence: captured narration.',
              }),
            },
          },
        ],
      }),
    );
    return;
  }
  if (/^\/rest\/api\/3\/issue\/[^/]+\/attachments$/.test(request.url)) {
    assert.equal(request.headers.authorization, basic);
    assert.equal(request.headers['x-atlassian-token'], 'no-check');
    const contentType = request.headers['content-type'];
    assert.ok(contentType.startsWith('multipart/form-data; boundary='));
    const boundary = contentType.split('boundary=')[1];
    const headerEnd = body.indexOf('\r\n\r\n') + 4;
    const headers = body.subarray(0, headerEnd).toString();
    assert.ok(headers.includes('name="file"'));
    const filename = headers.split('filename="')[1].split('"')[0];
    const end = body.indexOf(Buffer.from(`\r\n--${boundary}`), headerEnd);
    attachments.push({ filename, bytes: body.subarray(headerEnd, end) });
    response.end(JSON.stringify([{ id: `attachment-${attachments.length}` }]));
    return;
  }
  assert.equal(request.url, '/rest/api/3/issue');
  assert.equal(request.headers.authorization, basic);
  issues.push(JSON.parse(body.toString()));
  response.statusCode = 201;
  response.end(JSON.stringify({ id: String(issues.length), key: `TEAM-${issues.length}` }));
});

function api(path, { method = 'GET', token = READ_TOKEN, body } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return fetch(`http://${address}${path}`, init).then(async (response) => {
    const text = await response.text();
    assert.ok(!text.includes(JIRA_TOKEN), `${method} ${path} echoed the Jira token`);
    return { status: response.status, json: JSON.parse(text), text };
  });
}

async function waitForRun(sessionId, predicate, description) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const response = await api(`/v1/sessions/${sessionId}/recipes/jira-issue`);
    assert.equal(response.status, 200, response.text);
    if (predicate(response.json.run)) return response.json.run;
    await delay(50);
  }
  assert.fail(`recipe did not reach ${description}`);
}

try {
  await new Promise((resolve) => remote.listen(0, '127.0.0.1', resolve));
  const remoteUrl = `http://127.0.0.1:${remote.address().port}`;
  const reserve = createServer();
  await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve));
  address = `127.0.0.1:${reserve.address().port}`;
  await new Promise((resolve) => reserve.close(resolve));

  // The provider points at the local fake; no external provider is contacted.
  await exec(binary, [
    'providers',
    'connect',
    'local',
    '--kind',
    'openai-compatible',
    '--model',
    'test-model',
    '--base-url',
    `${remoteUrl}/v1`,
    '--no-api-key',
    '--config-dir',
    configDir,
  ]);

  relay = spawn(
    binary,
    ['--bind', address, '--data-dir', join(root, 'data'), '--config-dir', configDir],
    {
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) => !name.startsWith('HIGHLITE_RELAY_') && name !== 'HIGHLITE_ASR_COMMAND',
          ),
        ),
        HIGHLITE_RELAY_INGEST_TOKEN: INGEST_TOKEN,
        HIGHLITE_RELAY_READ_TOKEN: READ_TOKEN,
        HIGHLITE_RELAY_ALLOWED_HOSTS: address,
        HIGHLITE_RELAY_ALLOWED_ORIGINS: '',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  await new Promise((resolve, reject) => {
    let diagnostics = '';
    const timer = setTimeout(() => reject(new Error('Relay startup timed out')), 15000);
    relay.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    relay.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Relay exited: ${code}\n${diagnostics}`));
    });
    relay.stderr.on('data', (chunk) => {
      diagnostics += chunk.toString();
      if (diagnostics.includes('listening on')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });

  const unauthenticated = await fetch(`http://${address}/v1/recipes/jira-issue`);
  assert.equal(unauthenticated.status, 401);

  let config = await api('/v1/recipes/jira-issue');
  assert.equal(config.status, 200);
  assert.equal(config.json.managementEnabled, true);
  assert.equal(config.json.recipe.settings, null);
  assert.equal(config.json.recipe.hasApiToken, false);

  // Discovery failures surface a fixed error and never reflect the submitted token.
  metadataFailure = true;
  const failed = await api('/v1/recipes/jira-issue/connection', {
    method: 'POST',
    body: { siteUrl: remoteUrl, email: JIRA_EMAIL, apiToken: JIRA_TOKEN },
  });
  assert.equal(failed.status, 502);
  assert.match(failed.json.error, /HTTP 502/);
  metadataFailure = false;

  const connection = await api('/v1/recipes/jira-issue/connection', {
    method: 'POST',
    body: { siteUrl: remoteUrl, email: JIRA_EMAIL, apiToken: JIRA_TOKEN },
  });
  assert.equal(connection.status, 200, connection.text);
  assert.equal(connection.json.displayName, 'Alex at Highlite');
  assert.deepEqual(connection.json.projects, [
    { value: 'TEAM', name: 'Product experience' },
    { value: 'WEB', name: 'Website' },
  ]);

  const settings = {
    enabled: true,
    autoDraft: true,
    publishMode: 'review',
    includeImages: false,
    attachImages: true,
    prompt: PROMPT_MARKER,
    jira: {
      siteUrl: remoteUrl,
      email: JIRA_EMAIL,
      projectKey: 'TEAM',
      issueTypeId: '10001',
      extraFields: { labels: ['highlite'] },
    },
  };
  const configured = await api('/v1/recipes/jira-issue', {
    method: 'POST',
    body: { settings, apiToken: JIRA_TOKEN },
  });
  assert.equal(configured.status, 200, configured.text);
  assert.equal(configured.json.settings.enabled, true);
  assert.equal(configured.json.hasApiToken, true);
  config = await api('/v1/recipes/jira-issue');
  assert.equal(config.json.recipe.settings.autoDraft, true);
  assert.equal(config.json.recipe.settings.attachImages, true);
  assert.equal(config.json.recipe.settings.jira.siteUrl, remoteUrl);
  assert.equal(config.json.recipe.hasApiToken, true);

  // Saved credentials can be tested without sending the token again.
  const savedConnection = await api('/v1/recipes/jira-issue/connection', {
    method: 'POST',
    body: { siteUrl: remoteUrl, email: JIRA_EMAIL },
  });
  assert.equal(savedConnection.status, 200, savedConnection.text);
  const types = await api('/v1/recipes/jira-issue/issue-types', {
    method: 'POST',
    body: { siteUrl: remoteUrl, email: JIRA_EMAIL, projectKey: 'TEAM' },
  });
  assert.equal(types.status, 200, types.text);
  assert.deepEqual(types.json.issueTypes, [
    { value: '10001', name: 'Bug' },
    { value: '10002', name: 'Task' },
  ]);

  const fixture = JSON.parse(
    await readFile(new URL('../fixtures/capture.json', import.meta.url), 'utf8'),
  );
  const sessionId = 'jira-api-smoke';
  const manifest = { ...fixture.manifest, sessionId };
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest));
  for (const keyframe of manifest.keyframes) zip.file(keyframe.imagePath, onePixelPng);
  const upload = await fetch(`http://${address}/v1/sessions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INGEST_TOKEN}`, 'Content-Type': 'application/zip' },
    body: await zip.generateAsync({ type: 'nodebuffer' }),
  });
  assert.equal(upload.status, 201, await upload.text());

  const draft = await waitForRun(sessionId, (run) => run.status === 'draft', 'draft');
  assert.equal(aiCalls, 1);
  assert.equal(issues.length, 0);
  assert.equal(draft.draft.summary, 'Captured usability defect');
  const attachmentIds = draft.availableAttachments.map((choice) => choice.id);
  assert.ok(attachmentIds.includes('contact-sheet'));
  assert.ok(attachmentIds.includes('frame-01'));
  assert.ok(attachmentIds.some((id) => /^frame-\d{2}$/.test(id)));

  const invalidEdit = await api(`/v1/sessions/${sessionId}/recipes/jira-issue/draft`, {
    method: 'POST',
    body: {
      revision: draft.revision,
      draft: { summary: 'Reviewed defect', description: 'Reviewed evidence.', attachments: ['x'] },
    },
  });
  assert.equal(invalidEdit.status, 409);
  const edited = await api(`/v1/sessions/${sessionId}/recipes/jira-issue/draft`, {
    method: 'POST',
    body: {
      revision: draft.revision,
      draft: {
        summary: 'Reviewed usability defect',
        description: 'Reviewed evidence.',
        attachments: ['frame-01'],
      },
    },
  });
  assert.equal(edited.status, 200, edited.text);
  assert.deepEqual(edited.json.draft.attachments, ['frame-01']);

  const stalePublish = await api(`/v1/sessions/${sessionId}/recipes/jira-issue/publish`, {
    method: 'POST',
    body: { revision: draft.revision },
  });
  assert.equal(stalePublish.status, 409);
  const publish = await api(`/v1/sessions/${sessionId}/recipes/jira-issue/publish`, {
    method: 'POST',
    body: { revision: edited.json.revision },
  });
  assert.equal(publish.status, 202, publish.text);

  const published = await waitForRun(
    sessionId,
    (run) => run.status === 'published' && run.attachmentResults[0]?.status === 'uploaded',
    'published with attachment',
  );
  assert.equal(published.issueKey, 'TEAM-1');
  assert.equal(published.issueUrl, `${remoteUrl}/browse/TEAM-1`);
  assert.deepEqual(published.attachmentResults, [
    { id: 'frame-01', name: 'frame-01.png', status: 'uploaded' },
  ]);
  assert.equal(published.error, null);
  assert.equal(aiCalls, 1);
  assert.equal(issues.length, 1);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].filename, 'frame-01.png');
  assert.equal(attachments[0].bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(issues[0].fields.summary, 'Reviewed usability defect');
  assert.equal(issues[0].fields.description.type, 'doc');
  assert.equal(issues[0].fields.project.key, 'TEAM');
  assert.equal(issues[0].fields.issuetype.id, '10001');
  assert.deepEqual(issues[0].fields.labels, ['highlite']);
  assert.deepEqual(issues[0].properties, [
    {
      key: 'highlite.session',
      value: { sessionId, recipe: 'jira-issue', version: '1.2.0' },
    },
  ]);

  // Approval is idempotent once the issue exists: no second Jira issue or upload.
  const repeated = await api(`/v1/sessions/${sessionId}/recipes/jira-issue/publish`, {
    method: 'POST',
    body: { revision: edited.json.revision },
  });
  assert.equal(repeated.status, 202, repeated.text);
  assert.equal(repeated.json.status, 'published');
  assert.equal(issues.length, 1);
  assert.equal(attachments.length, 1);

  process.stdout.write('Jira recipe API smoke test passed.\n');
} finally {
  if (relay?.pid && relay.exitCode === null) {
    const exited = new Promise((resolve) => relay.once('exit', resolve));
    relay.kill('SIGTERM');
    await exited;
  }
  await new Promise((resolve) => remote.close(resolve));
  await rm(root, { recursive: true, force: true });
}
