import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const READ_TOKEN = 'smoke-read';
const INGEST_TOKEN = 'smoke-ingest';
const PROVIDER_SECRET = 'smoke-provider-secret';
const tempRoot =
  process.env.HIGHLITE_SMOKE_TMPDIR ?? (existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir());
const root = await mkdtemp(join(tempRoot, 'highlite-providers-'));
const configDir = join(root, 'config');
const binary = fileURLToPath(
  new URL(
    `../target/debug/highlite-relay${process.platform === 'win32' ? '.exe' : ''}`,
    import.meta.url,
  ),
);
const reserve = createServer();
await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve));
const { port } = reserve.address();
await new Promise((resolve) => reserve.close(resolve));
const address = `127.0.0.1:${port}`;
let relay;

async function cli(...args) {
  return exec(binary, ['providers', ...args, '--config-dir', configDir]);
}

async function api(path, { method = 'GET', token = READ_TOKEN, body, contentType } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = contentType ?? 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await fetch(`http://${address}${path}`, init);
  const text = await response.text();
  assert.ok(!text.includes(PROVIDER_SECRET), `${method} ${path} echoed the provider secret`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json, text };
}

try {
  // The relay is started without --ui: this smoke covers the CLI/HTTP contract only.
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
        HIGHLITE_RELAY_ALLOW_PIPELINES: 'false',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Relay startup timed out')), 15000);
    let diagnostics = '';
    relay.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    relay.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Relay exited during startup: ${code}\n${diagnostics}`));
    });
    relay.stderr.on('data', (chunk) => {
      diagnostics += chunk.toString();
      if (chunk.toString().includes('listening on')) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });

  assert.equal((await api('/healthz', { token: undefined })).status, 200);
  let list = await api('/v1/providers');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json, { enabled: true, providers: [], defaultProvider: null });
  assert.equal((await api('/v1/providers', { token: INGEST_TOKEN })).status, 401);

  // The local CLI writes the same central store the relay reads.
  const connected = await cli(
    'connect',
    'work',
    '--kind',
    'openai-compatible',
    '--model',
    'smoke-model',
    '--base-url',
    'http://localhost:11434/v1',
    '--no-api-key',
  );
  assert.match(connected.stderr, /Connection saved\./);
  assert.ok(!connected.stdout.includes(PROVIDER_SECRET));
  const cliList = JSON.parse(connected.stdout);
  assert.equal(cliList.defaultProvider, 'work');
  assert.deepEqual(cliList.providers[0], {
    id: 'work',
    kind: 'openai-compatible',
    model: 'smoke-model',
    baseUrl: 'http://localhost:11434/v1',
    hasApiKey: false,
  });

  list = await api('/v1/providers');
  assert.equal(list.status, 200);
  assert.equal(list.json.defaultProvider, 'work');
  assert.equal(list.json.providers.length, 1);
  assert.equal(list.json.providers[0].hasApiKey, false);

  // HTTP writes are visible to the CLI, and credentials never appear in either view.
  const created = await api('/v1/providers/cloud', {
    method: 'POST',
    body: { kind: 'openai', model: 'cloud-model', apiKey: PROVIDER_SECRET },
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.defaultProvider, 'work');
  assert.deepEqual(
    created.json.providers.find((provider) => provider.id === 'cloud'),
    {
      id: 'cloud',
      kind: 'openai',
      model: 'cloud-model',
      baseUrl: 'https://api.openai.com/v1',
      hasApiKey: true,
    },
  );
  const stored = await readFile(join(configDir, 'providers.json'), 'utf8');
  assert.ok(stored.includes(PROVIDER_SECRET));
  assert.ok(!(await cli('list')).stdout.includes(PROVIDER_SECRET));

  const selected = await api('/v1/providers/cloud/default', { method: 'POST' });
  assert.equal(selected.status, 200);
  assert.equal(selected.json.defaultProvider, 'cloud');
  assert.equal(JSON.parse((await cli('list')).stdout).defaultProvider, 'cloud');

  await cli('default', 'work');
  assert.equal((await api('/v1/providers')).json.defaultProvider, 'work');

  const removed = await api('/v1/providers/cloud/disconnect', { method: 'POST' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.defaultProvider, 'work');
  assert.equal(removed.json.providers.length, 1);
  assert.equal(removed.json.providers[0].id, 'work');
  assert.ok(!(await readFile(join(configDir, 'providers.json'), 'utf8')).includes(PROVIDER_SECRET));

  // Invalid input is rejected without reflecting the submitted key.
  const invalid = await api('/v1/providers/broken', {
    method: 'POST',
    body: {
      kind: 'invalid',
      model: 'broken-model',
      apiKey: PROVIDER_SECRET,
    },
  });
  assert.equal(invalid.status, 400);
  const wrongType = await api('/v1/providers/broken', {
    method: 'POST',
    body: JSON.stringify({ kind: 'openai', model: 'broken-model', apiKey: PROVIDER_SECRET }),
    contentType: 'text/plain',
  });
  assert.equal(wrongType.status, 415);

  // Disconnecting through the CLI leaves the HTTP view consistent.
  await cli('disconnect', 'work');
  list = await api('/v1/providers');
  assert.equal(list.json.providers.length, 0);
  assert.equal(list.json.defaultProvider, null);

  process.stdout.write('Provider CLI/HTTP smoke test passed.\n');
} finally {
  if (relay?.pid && relay.exitCode === null) {
    const exited = new Promise((resolve) => relay.once('exit', resolve));
    relay.kill('SIGTERM');
    await exited;
  }
  await rm(root, { recursive: true, force: true });
}
