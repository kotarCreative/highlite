/**
 * Local runtime smoke for the isolated executor.
 *
 * Runs the real `src/index.ts` inside the installed Miniflare/workerd runtime
 * (the same engine Wrangler uses locally), with a real `worker_loaders` binding
 * and `globalOutbound: null` on the sandbox. A loopback HTTP server stands in
 * for the operator Convex broker; no provider, cloud account, or remote host is
 * contacted.
 *
 * Proves:
 * 1. `POST /run` loads the generated sandbox and completes a model-only run.
 * 2. A tool request crosses the broker capability and completes.
 * 3. A Dynamic Worker with `globalOutbound: null` cannot call global `fetch()`.
 * 4. Wrong bearer auth and malformed input fail without a run.
 *
 * Run with `node smoke/runtime.mjs` from this directory. This is a local proof,
 * not a deployment or an isolation proof for the deployed platform edge.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const executorDirectory = path.resolve(directory, '..');
const repoRoot = path.resolve(executorDirectory, '../../..');
const executorKey = 'smoke-executor-key-'.padEnd(43, 'x');
const permit = '00000000-0000-4000-8000-000000000000';
const brokerPath = '/api/session-automation/broker';

function findMiniflare() {
  const store = path.join(repoRoot, 'node_modules/.pnpm');
  for (const entry of readdirSync(store)) {
    if (!entry.startsWith('miniflare@')) continue;
    const candidate = path.join(store, entry, 'node_modules/miniflare/dist/src/index.js');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Installed Miniflare not found; cannot run the local runtime smoke.');
}

async function loadMiniflare() {
  const entry = findMiniflare();
  const module = await import(pathToFileURL(entry).href);
  return { module, entry };
}

async function bundleHost() {
  const result = await build({
    entryPoints: [path.join(executorDirectory, 'src', 'index.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    charset: 'utf8',
    external: ['cloudflare:workers'],
    loader: { '.txt': 'text' },
    sourcemap: false,
  });
  return result.outputFiles[0].text;
}

function startBroker() {
  const requests = [];
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== brokerPath) {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bearer ${executorKey}`) {
      response.writeHead(401).end();
      return;
    }
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_048_576) request.destroy();
    });
    request.on('end', () => {
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        response.writeHead(400).end();
        return;
      }
      requests.push(input);
      const send = (value, status = 200) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(value));
      };

      if (input.op === 'live') return send({ ok: true });
      if (input.op === 'tool') return send({ ok: true, text: 'Synthetic tool output.' });
      if (input.op !== 'model') return send({ error: 'bad op' }, 400);

      const modelInput = input.input ?? {};
      const messages = Array.isArray(modelInput.messages) ? modelInput.messages : [];
      const tools = Array.isArray(modelInput.tools) ? modelInput.tools : [];
      const hasToolResult = messages.some((message) => message?.role === 'tool');
      if (!hasToolResult && tools.length > 0) {
        return send({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_smoke',
                    type: 'function',
                    function: { name: tools[0].function.name, arguments: '{}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
      }
      return send({
        choices: [
          {
            message: { role: 'assistant', content: 'Synthetic completion.', tool_calls: null },
            finish_reason: 'stop',
          },
        ],
      });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        server,
        requests,
        url: `http://127.0.0.1:${port}${brokerPath}`,
      });
    });
  });
}

function workerOptions(name, script, env) {
  return {
    config: {
      name,
      compatibilityDate: '2026-11-25',
      manifest: {
        mainModule: 'index.js',
        modules: { 'index.js': { type: 'esm', contents: script } },
      },
      env,
    },
  };
}

function makeMiniflare(module, workers, log) {
  return new module.Miniflare({
    workers,
    logRequests: false,
    telemetry: { enabled: false },
    enableDevRegistry: false,
    log,
  });
}

async function postRun(mf, body, authorization = `Bearer ${executorKey}`) {
  return mf.dispatchFetch('http://localhost/run', {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function probeOutbound(module, log) {
  const probe = `
import { WorkerEntrypoint } from 'cloudflare:workers';
export class Probe extends WorkerEntrypoint {
  async run() {
    try {
      await fetch('https://example.com/');
      return 'allowed';
    } catch (error) {
      return 'denied:' + String((error && error.message) || error);
    }
  }
}
`;
  const host = `
export default {
  async fetch(request, env) {
    const worker = env.LOADER.load({
      compatibilityDate: '2026-11-25',
      mainModule: 'probe.js',
      modules: { 'probe.js': ${JSON.stringify(probe)} },
      globalOutbound: null,
    });
    const result = await worker.getEntrypoint('Probe').run();
    return new Response(String(result));
  },
};
`;
  const mf = makeMiniflare(
    module,
    [workerOptions('outbound-probe', host, { LOADER: { type: 'worker-loader' } })],
    log,
  );
  try {
    const response = await mf.dispatchFetch('http://localhost/');
    return { status: response.status, body: await response.text() };
  } finally {
    await mf.dispose();
  }
}

async function main() {
  try {
    execFileSync(process.execPath, [path.join(executorDirectory, 'build.mjs'), '--check'], {
      cwd: executorDirectory,
      stdio: 'pipe',
    });
  } catch {
    throw new Error('sandbox bundle is stale; run `node build.mjs` before the runtime smoke');
  }

  const { module, entry } = await loadMiniflare();
  const log = new module.Log(module.LogLevel.ERROR);
  const host = await bundleHost();
  const broker = await startBroker();

  const mf = makeMiniflare(
    module,
    [
      workerOptions('executor-smoke', host, {
        LOADER: { type: 'worker-loader' },
        HIGHLITE_AUTOMATION_EXECUTOR_KEY: { type: 'text', value: executorKey },
        HIGHLITE_AUTOMATION_BROKER_URL: { type: 'text', value: broker.url },
      }),
    ],
    log,
  );

  try {
    const modelOnly = await postRun(mf, {
      runId: 'run_smoke_model',
      permit,
      model: { providerId: 'openai', config: { defaultModel: 'gpt-4.1-mini' } },
      prompt: 'Return a short synthetic completion.',
      recordingText: 'Synthetic recording text.',
      tools: [],
    });
    assert.equal(modelOnly.status, 200);
    assert.deepEqual(await modelOnly.json(), { status: 'done' });

    const withTool = await postRun(mf, {
      runId: 'run_smoke_tool',
      permit,
      model: { providerId: 'openai', config: { defaultModel: 'gpt-4.1-mini' } },
      prompt: 'Use the synthetic probe tool, then finish.',
      recordingText: 'Synthetic recording text.',
      tools: [
        {
          name: 'mcp_0_probe',
          description: 'A synthetic probe tool.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    });
    assert.equal(withTool.status, 200);
    assert.deepEqual(await withTool.json(), { status: 'done' });

    const unauthorized = await postRun(
      mf,
      {
        runId: 'run_smoke_auth',
        permit,
        model: { providerId: 'openai', config: {} },
        prompt: 'x',
        recordingText: '',
        tools: [],
      },
      'Bearer wrong-key',
    );
    assert.equal(unauthorized.status, 401);

    const malformed = await postRun(mf, { runId: 'run_smoke_bad' });
    assert.equal(malformed.status, 400);

    const ops = broker.requests.map((request) => request.op);
    assert.ok(ops.includes('live'));
    assert.ok(ops.includes('model'));
    assert.ok(ops.includes('tool'));
    assert.ok(broker.requests.every((request) => request.runId && request.permit === permit));

    const outbound = await probeOutbound(module, log);
    assert.equal(outbound.status, 200);
    assert.match(outbound.body, /^denied:/);
    assert.match(outbound.body, /not permitted to access the internet/);

    process.stdout.write(
      [
        `runtime: miniflare at ${entry}`,
        'executor /run (model): 200 {"status":"done"}',
        'executor /run (tool):  200 {"status":"done"}',
        `broker ops observed:   ${ops.join(',')}`,
        'wrong bearer:          401',
        'malformed input:       400',
        `dynamic worker fetch:  ${outbound.body}`,
        'PASS: local runtime proof',
      ].join('\n') + '\n',
    );
  } finally {
    await mf.dispose();
    await new Promise((resolve) => broker.server.close(resolve));
  }
}

await main();
