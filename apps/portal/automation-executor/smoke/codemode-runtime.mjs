/**
 * Local end-to-end proof and cost benchmark for reviewed CodeMode actions.
 *
 * Runs the real executor Worker in the installed Miniflare/workerd runtime and
 * a synthetic, loopback-only MCP/model broker:
 *
 * 1. `/actions/run` executes the reviewed issue-triage script with one
 *    read-only tool grant.
 * 2. The sandbox calls only its logical tool; the broker sees the Convex alias,
 *    never the logical name, model settings, executor key, run id, or permit.
 * 3. `/run` still completes on the unchanged automatic path with a synthetic
 *    model, so the benchmark compares the same local runtime.
 * 4. A Dynamic Worker with `globalOutbound: null` cannot call global `fetch()`.
 * 5. Read-only/digest/action/alias violations are rejected before a run.
 *
 * No provider, cloud account, real MCP server, or remote host is contacted.
 * This is a local proof, not a deployment or an edge isolation proof.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const executorDirectory = path.resolve(directory, '..');
const repoRoot = path.resolve(executorDirectory, '../../..');
const executorKey = 'codemode-smoke-key-'.padEnd(43, 'x');
const permit = '00000000-0000-4000-8000-000000000001';
const brokerPath = '/api/session-automation/broker';
const logicalTool = 'issues.search';
const aliasTool = 'mcp_0_search_issues';
const writeTool = 'issues.create';
const writeAlias = 'mcp_0_create_issue';
const writeDestination = 'acme/reviewed-connector';
const writeInput = 'Captions: login is broken after the latest release.';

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

/**
 * Load the executor's own canonical grant digest and selection parser instead
 * of restating either rule in this smoke.
 */
async function loadProtocol(outdir) {
  await build({
    entryPoints: [
      path.join(executorDirectory, 'src', 'codemode-protocol.ts'),
      path.join(executorDirectory, 'src', 'action-selection.ts'),
    ],
    bundle: true,
    write: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outdir,
    outExtension: { '.js': '.mjs' },
    sourcemap: false,
  });
  await build({
    entryPoints: [path.join(executorDirectory, '..', 'convex', 'lib', 'reviewedActionPlan.ts')],
    bundle: true,
    write: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outfile: path.join(outdir, 'reviewed-action-plan.mjs'),
    sourcemap: false,
  });
  const [protocol, selection, plan] = await Promise.all([
    import(pathToFileURL(path.join(outdir, 'codemode-protocol.mjs')).href),
    import(pathToFileURL(path.join(outdir, 'action-selection.mjs')).href),
    import(pathToFileURL(path.join(outdir, 'reviewed-action-plan.mjs')).href),
  ]);
  return { protocol, selection, plan };
}

function toolGrant() {
  return {
    name: logicalTool,
    alias: aliasTool,
    description: 'Search existing issues. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'number' } },
      required: ['query'],
      additionalProperties: false,
    },
    readOnly: true,
  };
}

async function grantFor(protocol, tool = toolGrant()) {
  const tools = [tool];
  const authority = { version: 1, tools };
  return {
    version: 1,
    digest: await protocol.codemodeGrantDigest(authority),
    signature: await protocol.codemodeGrantSignature(authority, executorKey),
    tools,
  };
}

function writeToolGrant(overrides = {}) {
  return {
    name: writeTool,
    alias: writeAlias,
    description: 'Create one reviewed issue.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    readOnly: false,
    ...overrides,
  };
}

async function writeGrantFor(plan, body, tool = writeToolGrant(), tagOverrides = {}) {
  const tools = [tool];
  const tag = await plan.signReviewedIssueGrant(executorKey, {
    runId: body.runId,
    permit: body.permit,
    input: body.input,
    destination: body.destination,
    grant: { version: 1, tools },
  });
  return {
    version: 1,
    tools,
    ...tag,
    ...tagOverrides,
  };
}

async function writeBody(plan, suffix, bodyOverrides = {}, tool, tagOverrides = {}) {
  const body = {
    runId: `run_codemode_write_${suffix}`,
    permit,
    actionId: plan.REVIEWED_ISSUE_ACTION.id,
    actionVersion: plan.REVIEWED_ISSUE_ACTION.version,
    destination: writeDestination,
    input: writeInput,
    ...bodyOverrides,
  };
  return {
    ...body,
    grant: await writeGrantFor(plan, body, tool, tagOverrides),
  };
}

function startBroker() {
  const requests = [];
  const modelTurns = new Map();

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
      requests.push({ ...input, at: Date.now() });
      const send = (value, status = 200) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(value));
      };

      if (input.op === 'live') return send({ ok: true });
      if (input.op === 'tool') {
        if (input.name === writeAlias) {
          if (String(input.runId).startsWith('run_codemode_write_fail')) {
            return send({ ok: false, uncertain: false });
          }
          if (String(input.runId).startsWith('run_codemode_write_uncertain')) {
            return send({ ok: false, uncertain: true });
          }
          return send({
            ok: true,
            text: JSON.stringify({ issue: { key: 'HLP-2', title: 'Created from recording' } }),
          });
        }
        if (input.name !== aliasTool) return send({ ok: false, uncertain: false });
        if (String(input.runId).startsWith('run_codemode_tool_fail')) {
          return send({ ok: false, uncertain: false });
        }
        if (String(input.runId).startsWith('run_codemode_tool_uncertain')) {
          return send({ ok: false, uncertain: true });
        }
        return send({
          ok: true,
          text: JSON.stringify({ issues: [{ key: 'HLP-1', title: 'Login is broken' }] }),
        });
      }
      if (input.op !== 'model') return send({ error: 'bad op' }, 400);

      const modelInput = input.input ?? {};
      const messages = Array.isArray(modelInput.messages) ? modelInput.messages : [];
      const tools = Array.isArray(modelInput.tools) ? modelInput.tools : [];
      const turn = (modelTurns.get(input.runId) ?? 0) + 1;
      modelTurns.set(input.runId, turn);
      if (turn === 1 && tools.length > 0) {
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
                    function: { name: tools[0].function.name, arguments: '{"query":"login"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
      }
      const hasToolResult = messages.some((message) => message?.role === 'tool');
      if (!hasToolResult) {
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
                    function: { name: tools[0]?.function?.name ?? aliasTool, arguments: '{}' },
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

async function post(mf, pathname, body, authorization = `Bearer ${executorKey}`) {
  return mf.dispatchFetch(`http://localhost${pathname}`, {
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

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[middle - 1] + sorted[middle]) / 2)
    : sorted[middle];
}

async function main() {
  try {
    execFileSync(process.execPath, [path.join(executorDirectory, 'build.mjs'), '--check'], {
      cwd: executorDirectory,
      stdio: 'pipe',
    });
  } catch {
    throw new Error(
      'sandbox or codemode artifact is stale; run `node build.mjs` before the runtime smoke',
    );
  }

  const { module, entry } = await loadMiniflare();
  const log = new module.Log(module.LogLevel.ERROR);
  const host = await bundleHost();
  const temp = await mkdtemp(path.join(tmpdir(), 'highlite-codemode-smoke-'));
  const { protocol, selection, plan } = await loadProtocol(temp);

  const broker = await startBroker();
  const mf = makeMiniflare(
    module,
    [
      workerOptions('executor-codemode-smoke', host, {
        LOADER: { type: 'worker-loader' },
        HIGHLITE_AUTOMATION_EXECUTOR_KEY: { type: 'text', value: executorKey },
        HIGHLITE_AUTOMATION_BROKER_URL: { type: 'text', value: broker.url },
      }),
    ],
    log,
  );

  try {
    // 0. One injected/mock model call chooses a reviewed action from an
    //    explicit user instruction. It returns strict JSON only; the parser
    //    rejects invented tools, code, source, grant material, actions, or
    //    versions. No live model is contacted.
    const instruction =
      'Look for an existing duplicate of this report. Do not file, edit, or comment on anything.';
    let mockModelCalls = 0;
    const chooseOnce = () => {
      mockModelCalls += 1;
      return JSON.stringify({
        actionId: 'issue-triage',
        actionVersion: 1,
        input: { summary: 'Login is broken after the latest release.' },
      });
    };
    const chosen = selection.parseActionSelection(chooseOnce());
    assert.deepEqual(chosen, {
      actionId: 'issue-triage',
      actionVersion: 1,
      input: { summary: 'Login is broken after the latest release.' },
    });
    assert.equal(mockModelCalls, 1);
    for (const invalid of [
      { actionId: 'invented-action', actionVersion: 1, input: {} },
      { actionId: 'issue-triage', actionVersion: 2, input: {} },
      { actionId: 'issue-triage', actionVersion: 1, input: {}, tools: ['issues.search'] },
      { actionId: 'issue-triage', actionVersion: 1, input: {}, source: 'await fetch(...)' },
      { actionId: 'issue-triage', actionVersion: 1, input: {}, grant: { version: 1 } },
      { actionId: 'issue-create', actionVersion: 1, input: 'Captions: login is broken.' },
    ]) {
      assert.equal(selection.parseActionSelection(JSON.stringify(invalid)), null);
    }

    const grant = await grantFor(protocol);
    const actionBody = (suffix, overrides = {}, input = chosen.input) => ({
      runId: `run_codemode_${suffix}`,
      permit,
      actionId: chosen.actionId,
      actionVersion: chosen.actionVersion,
      input,
      grant,
      ...overrides,
    });

    // 1. The reviewed action completes with one read-only tool call.
    const completed = await post(mf, '/actions/run', actionBody('completed'));
    assert.equal(completed.status, 200);
    assert.deepEqual(await completed.json(), { status: 'completed', toolCalls: 1 });

    // 1b. Model/source fields are not part of the action contract; even if a
    //     caller adds them, no model operation or injected code is possible.
    assert.deepEqual(
      await (
        await post(
          mf,
          '/actions/run',
          actionBody('ignored', {
            model: { providerId: 'openai', config: { defaultModel: 'gpt-4.1-mini' } },
            source: 'await fetch("https://example.com/")',
            tools: [{ name: 'issues.create', description: 'write', inputSchema: {} }],
          }),
        )
      ).json(),
      { status: 'completed', toolCalls: 1 },
    );

    // 2. The broker sees the Convex alias, not the logical name or any model
    //    operation, and still receives the per-run envelope.
    const actionOps = broker.requests.map((request) => request.op);
    assert.ok(actionOps.includes('live'));
    assert.ok(actionOps.includes('tool'));
    assert.equal(actionOps.includes('model'), false);
    const actionTool = broker.requests.find((request) => request.op === 'tool');
    assert.equal(actionTool.name, aliasTool);
    assert.notEqual(actionTool.name, logicalTool);
    assert.equal(actionTool.runId, 'run_codemode_completed');
    assert.equal(actionTool.permit, permit);

    // 3. The response never carries script, input, evidence, tool text, grant,
    //    permit, or upstream detail.
    const responseText = JSON.stringify(
      await (await post(mf, '/actions/run', actionBody('shape'))).json(),
    );
    assert.deepEqual(Object.keys(JSON.parse(responseText)).sort(), ['status', 'toolCalls']);
    assert.equal(responseText.includes('Login is broken'), false);
    assert.equal(responseText.includes('HLP-1'), false);
    assert.equal(responseText.includes('issues.search'), false);

    // 4. A read-only tool failure is clean unless the broker reports
    //    uncertainty; neither result is retried or returned with evidence.
    assert.deepEqual(await (await post(mf, '/actions/run', actionBody('tool_fail'))).json(), {
      status: 'failed',
      toolCalls: 1,
    });
    assert.deepEqual(await (await post(mf, '/actions/run', actionBody('tool_uncertain'))).json(), {
      status: 'uncertain',
      toolCalls: 1,
    });

    // 5. Rejected authority never reaches the sandbox/broker.
    const beforeRejections = broker.requests.length;
    const writeGrant = await grantFor(protocol, { ...toolGrant(), readOnly: false });
    assert.equal(
      (await post(mf, '/actions/run', actionBody('write', { grant: writeGrant }))).status,
      400,
    );

    const extraGrant = await grantFor(protocol, {
      ...toolGrant(),
      name: 'issues.create',
      alias: 'mcp_0_create_issue',
    });
    assert.equal(
      (await post(mf, '/actions/run', actionBody('extra', { grant: extraGrant }))).status,
      400,
    );

    const badDigest = await grantFor(protocol);
    badDigest.digest = '0'.repeat(64);
    assert.equal(
      (await post(mf, '/actions/run', actionBody('digest', { grant: badDigest }))).status,
      400,
    );
    const badSignature = await grantFor(protocol);
    badSignature.signature = '0'.repeat(64);
    assert.equal(
      (await post(mf, '/actions/run', actionBody('signature', { grant: badSignature }))).status,
      400,
    );
    assert.equal(
      (await post(mf, '/actions/run', actionBody('action', { actionVersion: 2 }))).status,
      400,
    );
    assert.equal(
      (await post(mf, '/actions/run', actionBody('auth'), 'Bearer wrong-key')).status,
      401,
    );
    assert.equal((await post(mf, '/actions/run', { runId: 'bad' })).status, 400);
    assert.equal(broker.requests.length, beforeRejections);

    // 6. The reviewed write action derives the canonical issue host-side and
    //    makes exactly one write with no model request.
    const writeCompleted = await writeBody(plan, 'completed');
    const writeResponse = await post(mf, '/actions/run', writeCompleted);
    assert.equal(writeResponse.status, 200);
    assert.deepEqual(await writeResponse.json(), { status: 'completed', toolCalls: 1 });

    const writeRequest = broker.requests.find(
      (request) => request.op === 'tool' && request.runId === 'run_codemode_write_completed',
    );
    assert.notEqual(writeRequest, undefined);
    assert.equal(writeRequest.name, writeAlias);
    assert.notEqual(writeRequest.name, writeTool);
    assert.deepEqual(writeRequest.args, {
      destination: writeDestination,
      title: plan.REVIEWED_ISSUE_TITLE,
      body: writeInput,
    });
    assert.equal(JSON.stringify(writeRequest.args).includes('issues.create'), false);
    assert.equal(
      broker.requests.filter(
        (request) => request.op === 'tool' && request.runId === 'run_codemode_write_completed',
      ).length,
      1,
    );
    assert.equal(
      broker.requests.filter(
        (request) => request.op === 'model' && request.runId === 'run_codemode_write_completed',
      ).length,
      0,
    );

    const writeShape = JSON.stringify(
      await (await post(mf, '/actions/run', await writeBody(plan, 'shape'))).json(),
    );
    assert.deepEqual(Object.keys(JSON.parse(writeShape)).sort(), ['status', 'toolCalls']);
    assert.equal(writeShape.includes(writeInput), false);
    assert.equal(writeShape.includes('HLP-2'), false);
    assert.equal(writeShape.includes('issues.create'), false);

    // 6b. A clean or uncertain write failure is terminal. The broker sees one
    //     attempt and the executor never retries.
    assert.deepEqual(await (await post(mf, '/actions/run', await writeBody(plan, 'fail'))).json(), {
      status: 'failed',
      toolCalls: 1,
    });
    assert.deepEqual(
      await (await post(mf, '/actions/run', await writeBody(plan, 'uncertain'))).json(),
      { status: 'uncertain', toolCalls: 1 },
    );
    assert.equal(
      broker.requests.filter(
        (request) => request.op === 'tool' && request.runId === 'run_codemode_write_fail',
      ).length,
      1,
    );
    assert.equal(
      broker.requests.filter(
        (request) => request.op === 'tool' && request.runId === 'run_codemode_write_uncertain',
      ).length,
      1,
    );

    // 7. Altered or unreviewed write authority never reaches the broker.
    const beforeWriteRejections = broker.requests.length;

    const tamperedDestination = await writeBody(plan, 'tamper_destination');
    tamperedDestination.destination = 'acme/other';
    assert.equal((await post(mf, '/actions/run', tamperedDestination)).status, 400);

    const tamperedInput = await writeBody(plan, 'tamper_input');
    tamperedInput.input = `${writeInput} altered`;
    assert.equal((await post(mf, '/actions/run', tamperedInput)).status, 400);

    const tamperedRun = await writeBody(plan, 'tamper_run');
    tamperedRun.runId = 'run_codemode_write_other';
    assert.equal((await post(mf, '/actions/run', tamperedRun)).status, 400);

    const tamperedPermit = await writeBody(plan, 'tamper_permit');
    tamperedPermit.permit = 'q'.repeat(43);
    assert.equal((await post(mf, '/actions/run', tamperedPermit)).status, 400);

    const tamperedAlias = await writeBody(plan, 'tamper_alias');
    tamperedAlias.grant.tools[0].alias = 'mcp_9_create_elsewhere';
    assert.equal((await post(mf, '/actions/run', tamperedAlias)).status, 400);

    const readOnlyWriteGrant = await writeBody(
      plan,
      'tamper_readonly',
      {},
      writeToolGrant({ readOnly: true }),
    );
    assert.equal((await post(mf, '/actions/run', readOnlyWriteGrant)).status, 400);

    const wrongWriteTool = await writeBody(
      plan,
      'wrong_tool',
      {},
      writeToolGrant({ name: 'issues.search' }),
    );
    assert.equal((await post(mf, '/actions/run', wrongWriteTool)).status, 400);

    const readToolWriteGrant = await writeBody(plan, 'read_tool', {}, toolGrant());
    assert.equal((await post(mf, '/actions/run', readToolWriteGrant)).status, 400);

    const extraWriteTool = await writeBody(plan, 'extra_tool');
    extraWriteTool.grant.tools.push(
      writeToolGrant({ name: 'issues.search', alias: 'mcp_1_search_issues', readOnly: true }),
    );
    assert.equal((await post(mf, '/actions/run', extraWriteTool)).status, 400);

    const writeGrantForReadAction = await writeBody(plan, 'read_action');
    assert.equal(
      (
        await post(mf, '/actions/run', {
          runId: 'run_codemode_read_write_grant',
          permit,
          actionId: 'issue-triage',
          actionVersion: 1,
          input: { summary: 'Login is broken' },
          grant: writeGrantForReadAction.grant,
        })
      ).status,
      400,
    );

    const missingDestination = await writeBody(plan, 'missing_destination');
    delete missingDestination.destination;
    assert.equal((await post(mf, '/actions/run', missingDestination)).status, 400);

    const blankInput = await writeBody(plan, 'blank_input', { input: '   \n\t ' });
    assert.equal((await post(mf, '/actions/run', blankInput)).status, 400);

    const badWriteDigest = await writeBody(plan, 'bad_digest');
    badWriteDigest.grant.digest = '0'.repeat(64);
    assert.equal((await post(mf, '/actions/run', badWriteDigest)).status, 400);

    const badWriteSignature = await writeBody(plan, 'bad_signature');
    badWriteSignature.grant.signature = '0'.repeat(64);
    assert.equal((await post(mf, '/actions/run', badWriteSignature)).status, 400);

    assert.equal(broker.requests.length, beforeWriteRejections);

    // 8. The existing automatic path is unchanged and still makes model calls.
    const baselineBody = (suffix) => ({
      runId: `run_baseline_${suffix}`,
      permit,
      model: { providerId: 'openai', config: { defaultModel: 'gpt-4.1-mini' } },
      prompt: 'Use the synthetic probe tool, then finish.',
      recordingText: 'Synthetic recording text.',
      tools: [
        {
          name: aliasTool,
          description: 'Search existing issues. Read-only.',
          inputSchema: { type: 'object', properties: {}, additionalProperties: true },
        },
      ],
    });
    const baseline = await post(mf, '/run', baselineBody('one'));
    assert.equal(baseline.status, 200);
    assert.deepEqual(await baseline.json(), { status: 'done' });

    const baselineModelCalls = broker.requests.filter(
      (request) => request.op === 'model' && request.runId === 'run_baseline_one',
    ).length;
    assert.ok(baselineModelCalls > 0);

    // 9. Benchmark both paths in the same runtime. Synthetic model responses
    //    are immediate, so duration is reported as runtime overhead only; the
    //    meaningful saving is model requests avoided.
    const runs = 5;
    const codemodeTimes = [];
    for (let index = 0; index < runs; index += 1) {
      const started = performance.now();
      const response = await post(
        mf,
        '/actions/run',
        actionBody(`bench_${index}`, {}, { summary: `Capture ${index}: login is broken.` }),
      );
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: 'completed', toolCalls: 1 });
      codemodeTimes.push(Math.round(performance.now() - started));
    }

    const baselineTimes = [];
    for (let index = 0; index < runs; index += 1) {
      const started = performance.now();
      const response = await post(mf, '/run', baselineBody(`bench_${index}`));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: 'done' });
      baselineTimes.push(Math.round(performance.now() - started));
    }

    const codemodeOps = broker.requests.filter((request) =>
      String(request.runId).startsWith('run_codemode_bench_'),
    );
    const baselineOps = broker.requests.filter((request) =>
      String(request.runId).startsWith('run_baseline_bench_'),
    );
    const codemodeModels = codemodeOps.filter((request) => request.op === 'model').length;
    const baselineModels = baselineOps.filter((request) => request.op === 'model').length;
    const codemodeTools = codemodeOps.filter((request) => request.op === 'tool').length;
    const baselineTools = baselineOps.filter((request) => request.op === 'tool').length;

    assert.equal(codemodeModels, 0);
    assert.ok(baselineModels > 0);
    assert.equal(codemodeTools, runs);
    assert.equal(baselineTools, runs);

    const outbound = await probeOutbound(module, log);
    assert.equal(outbound.status, 200);
    assert.match(outbound.body, /^denied:/);
    assert.match(outbound.body, /not permitted to access the internet/);

    process.stdout.write(
      [
        `runtime: miniflare at ${entry}`,
        `selector:             ${mockModelCalls} mock model call -> ${chosen.actionId} v${chosen.actionVersion}`,
        `reused:               ${chosen.actionId} v${chosen.actionVersion} across ${runs} runs, 0 per-run model calls`,
        'codemode /actions/run: 200 {"status":"completed","toolCalls":1}',
        `broker saw:            alias ${aliasTool}, logical ${logicalTool} absent`,
        `write /actions/run:    200 {"status":"completed","toolCalls":1}`,
        `write broker saw:      alias ${writeAlias}, canonical args {destination,title,body} only`,
        `existing /run:         200 {"status":"done"} (${baselineModelCalls} model calls)`,
        'rejected read:         write grant, extra tool, bad digest/signature, unknown version, auth, malformed',
        'rejected write:        altered destination/input/run/permit/alias, read-only, wrong/extra tool, bad tags',
        'write failures:        clean -> failed, uncertain -> uncertain, one attempt, no retry',
        `benchmark (${runs} runs): codemode median ${median(codemodeTimes)}ms, model requests ${codemodeModels}, tool calls ${codemodeTools}`,
        `benchmark (${runs} runs): /run     median ${median(baselineTimes)}ms, model requests ${baselineModels}, tool calls ${baselineTools}`,
        `model calls total:     ${mockModelCalls + codemodeModels} (1 selection + 0 per run) vs ${baselineModels}`,
        `model requests avoided per run: ${baselineModels / runs}`,
        `dynamic worker fetch:  ${outbound.body}`,
        'PASS: local workerd action proof (no live runs)',
      ].join('\n') + '\n',
    );
  } finally {
    await mf.dispose();
    await new Promise((resolve) => broker.server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
}

await main();
