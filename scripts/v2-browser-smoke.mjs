// Repeatable host-page smoke for the v2 browser embed.
//
// It serves the built production v2 bundle and canonical wasm from a loopback
// mock portal under the documented CSP, captures through a canvas-backed
// getDisplayMedia stream, compiles locally with WASM, reviews the result, and
// performs one explicit Send to a loopback mock /v2/sessions relay. It also
// proves that a host policy which denies worker-src blob: or
// 'wasm-unsafe-eval' surfaces the raw fallback and never offers Send.
//
// This script is intentionally dependency-free beyond the repository's
// existing playwright-core. It never builds assets, never contacts a network
// service, and uses placeholder credentials. Run it after:
//
//   pnpm --filter @highlite/portal embed:build
//   node scripts/v2-browser-smoke.mjs
//
// Environment:
//   CHROMIUM_PATH                 override the Chromium binary
//   HIGHLITE_SMOKE_TMP            short temp root for browser profiles
//   HIGHLITE_SMOKE_ARTIFACTS      artifact root (default target/tmp/v2-browser-smoke)
//   HIGHLITE_SMOKE_CLEAN=1        remove the run artifact directory on success

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
const embedDir = join(repoRoot, 'apps/portal/public/embed');
const embedScript = join(embedDir, 'v2.js');
const embedWasm = join(embedDir, 'compiler-v2.wasm');
const artifactRoot = resolve(
  repoRoot,
  process.env.HIGHLITE_SMOKE_ARTIFACTS ?? 'target/tmp/v2-browser-smoke',
);
const tempRoot = resolve(repoRoot, process.env.HIGHLITE_SMOKE_TMP ?? 'target/tmp');

for (const [label, path] of [
  ['v2 embed bundle', embedScript],
  ['v2 wasm compiler', embedWasm],
]) {
  if (!existsSync(path)) {
    throw new Error(
      `${label} missing at ${path}.\n` +
        'Build the settled assets first:\n' +
        '  pnpm --filter @highlite/portal embed:build',
    );
  }
}

const executablePath = [
  process.env.CHROMIUM_PATH,
  join(homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome'),
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
]
  .filter(Boolean)
  .find((candidate) => existsSync(candidate));
if (!executablePath) {
  throw new Error('Chromium was not found. Set CHROMIUM_PATH to its location.');
}

const publicKey = `pk_smoke${'0'.repeat(24)}`;
const ingestToken = `ingest-smoke-${crypto.randomUUID()}`;
const comments = 'Primary action: complete purchase\nFollow-up: café ✓ <tag> "quoted" & saved.';
const sessionId = `smoke-${crypto.randomUUID()}`;

function log(message) {
  process.stdout.write(`${message}\n`);
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Could not allocate a loopback port.'));
        return;
      }
      const port = address.port;
      server.close((error) => (error ? reject(error) : resolvePort(port)));
    });
  });
}

const relayPort = await freePort();
const portalPort = await freePort();
const relayBase = `http://127.0.0.1:${relayPort}`;
const portalBase = `http://127.0.0.1:${portalPort}`;
const relayEndpoint = `${relayBase}/v2/sessions`;

function escapeHtmlAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * The documented CSP, with one directive optionally removed to reproduce the
 * two supported host-policy failures. `default-src 'none'` makes an omitted
 * worker-src deny the Blob worker rather than silently fall back.
 */
function contentSecurityPolicy(mode) {
  return [
    "default-src 'none'",
    `script-src 'self'${mode === 'no-wasm-unsafe-eval' ? '' : " 'wasm-unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    `connect-src 'self' blob: ${relayBase}`,
    ...(mode === 'no-worker-src' ? [] : ['worker-src blob:']),
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function fixtureHtml() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Highlite v2 browser smoke</title>
    <style>
      body { margin: 0; padding: 48px; background: #f7f1e4; color: #30232d;
        font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; }
      main { max-width: 720px; margin: 0 auto; padding: 28px; border: 1px solid #d8cbbd;
        border-radius: 16px; background: #fffdf5; }
      h1 { margin-top: 0; }
      button { min-height: 44px; padding: 10px 16px; border: 0; border-radius: 10px;
        background: #efff3d; color: #30232d; font: inherit; font-weight: 700; cursor: pointer; }
    </style>
  </head>
  <body>
    <main>
      <h1>Checkout</h1>
      <p>Local fixture page for the Highlite v2 browser smoke.</p>
      <button id="complete-purchase" type="button">Complete purchase</button>
      <button id="open-settings" type="button">Open settings</button>
      <p id="result" role="status"></p>
    </main>
    <script defer
      src="/embed/v2.js"
      data-highlite-key="${escapeHtmlAttribute(publicKey)}"
      data-highlite-relay-endpoint="${escapeHtmlAttribute(relayEndpoint)}"
      data-highlite-relay-token="${escapeHtmlAttribute(ingestToken)}"></script>
  </body>
</html>`;
}

const portalRequests = [];
const portal = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', portalBase);
  portalRequests.push({ method: request.method ?? 'GET', path: url.pathname + url.search });

  if (url.pathname === '/favicon.ico') {
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    response.end();
    return;
  }
  if (url.pathname === '/') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': contentSecurityPolicy('ok'),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(fixtureHtml());
    return;
  }
  if (url.pathname === '/csp-no-worker-src' || url.pathname === '/csp-no-wasm-unsafe-eval') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': contentSecurityPolicy(
        url.pathname === '/csp-no-worker-src' ? 'no-worker-src' : 'no-wasm-unsafe-eval',
      ),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(fixtureHtml());
    return;
  }
  if (url.pathname === '/embed/v2.js') {
    response.writeHead(200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(await readFile(embedScript));
    return;
  }
  if (url.pathname === '/embed/compiler-v2.wasm') {
    response.writeHead(200, {
      'Content-Type': 'application/wasm',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(await readFile(embedWasm));
    return;
  }
  if (url.pathname === '/api/embed-config') {
    const origin = request.headers.origin;
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
      ...(origin === portalBase ? { 'Access-Control-Allow-Origin': origin } : {}),
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(JSON.stringify({ metadata: { smoke: 'v2-browser' } }));
    return;
  }
  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Not found');
});

const relayState = {
  preflights: 0,
  posts: [],
  other: [],
};

function corsHeaders(origin) {
  if (origin !== portalBase) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Disposition, Location',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

const relay = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', relayBase);
  const origin = request.headers.origin;
  const cors = corsHeaders(origin);

  if (request.method === 'OPTIONS') {
    relayState.preflights += 1;
    if (origin !== portalBase) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }
    response.writeHead(204, cors);
    response.end();
    return;
  }

  if (request.method !== 'POST' || url.pathname !== '/v2/sessions') {
    relayState.other.push({ method: request.method, path: url.pathname });
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }

  if (origin !== portalBase) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Forbidden');
    return;
  }
  if (request.headers.authorization !== `Bearer ${ingestToken}`) {
    response.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', ...cors });
    response.end('Unauthorized');
    return;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const contentType = request.headers['content-type'] ?? '';
  if (!/application\/zip/i.test(contentType) || body.length === 0) {
    response.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8', ...cors });
    response.end('Expected a ZIP');
    return;
  }

  relayState.posts.push({
    body,
    authorization: request.headers.authorization,
    contentType,
    cookie: request.headers.cookie,
    origin,
  });
  response.writeHead(201, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...cors,
  });
  response.end(JSON.stringify({ sessionId, status: 'ready' }));
});

await new Promise((resolveListen, reject) => {
  portal.once('error', reject);
  portal.listen(portalPort, '127.0.0.1', resolveListen);
});
await new Promise((resolveListen, reject) => {
  relay.once('error', reject);
  relay.listen(relayPort, '127.0.0.1', resolveListen);
});

async function assertRelayCorsContract() {
  const preflight = await fetch(relayEndpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: portalBase,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), portalBase);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(
    preflight.headers.get('access-control-allow-headers'),
    'Authorization, Content-Type',
  );
  assert.equal(
    preflight.headers.get('access-control-expose-headers'),
    'Content-Disposition, Location',
  );
  assert.equal(preflight.headers.get('access-control-max-age'), '600');
  assert.equal(preflight.headers.get('vary'), 'Origin');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);

  const denied = await fetch(relayEndpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://not-allowed.example.test',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
}

await assertRelayCorsContract();
const preflightBaseline = relayState.preflights;

const runId = new Date().toISOString().replaceAll(/[:.]/g, '-');
const runDir = join(artifactRoot, `run-${runId}`);
await mkdir(runDir, { recursive: true });
const profileBase = await mkdtemp(join(tempRoot, 'v2smoke-'));

function zipEntries(buffer) {
  assert.ok(buffer.length >= 22, 'The uploaded ZIP is too short to contain a directory.');
  const minimum = Math.max(0, buffer.length - 0xffff - 22);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) continue;
    if (offset + 22 + buffer.readUInt16LE(offset + 20) <= buffer.length) {
      eocd = offset;
      break;
    }
  }
  assert.notEqual(eocd, -1, 'The uploaded ZIP has no end-of-central-directory record.');

  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let offset = centralOffset;

  for (let index = 0; index < count; index += 1) {
    assert.equal(
      buffer.readUInt32LE(offset),
      0x02014b50,
      'The uploaded ZIP has an invalid central-directory entry.',
    );
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');

    assert.equal(
      buffer.readUInt32LE(localOffset),
      0x04034b50,
      `The uploaded ZIP has an invalid local header for ${name}.`,
    );
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const bytes =
      method === 0
        ? Buffer.from(raw)
        : method === 8
          ? inflateRawSync(raw)
          : assert.fail(`The uploaded ZIP uses unsupported compression method ${method}.`);
    assert.equal(
      bytes.length,
      uncompressedSize,
      `The uploaded ZIP entry ${name} has an unexpected size.`,
    );
    entries.set(name, bytes);

    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function instrumentPage(page) {
  const state = {
    wasmRequests: [],
    relayRequests: [],
    externalRequests: [],
    console: [],
    pageErrors: [],
  };
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('http')) return;
    const record = {
      method: request.method(),
      url,
      headers: request.headers(),
    };
    if (url.startsWith(relayBase)) state.relayRequests.push(record);
    else if (!url.startsWith(portalBase)) state.externalRequests.push(record);
    if (url.endsWith('/embed/compiler-v2.wasm')) state.wasmRequests.push(record);
  });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      state.console.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => state.pageErrors.push(error.message));
  return state;
}

async function readReview(page) {
  return page.locator('[data-highlite-embed-review]').evaluate((host) => {
    const shadow = host.shadowRoot;
    const badge = shadow.querySelector('.badge');
    const save = shadow.querySelector('a[download]');
    const send = [...shadow.querySelectorAll('button')].find((button) =>
      /send capture/i.test(button.textContent ?? ''),
    );
    return {
      frames: shadow.querySelectorAll('img').length,
      badge: badge && !badge.hidden ? badge.textContent.trim() : '',
      save: save
        ? {
            hidden: save.hidden,
            text: save.textContent.trim(),
            download: save.getAttribute('download'),
          }
        : null,
      send: send ? { hidden: send.hidden, disabled: send.disabled } : null,
      status: shadow.querySelector('.status')?.textContent?.trim() ?? '',
    };
  });
}

async function readPreview(page) {
  return page.evaluate(async () => {
    const host = document.querySelector('[data-highlite-embed-review]');
    const image = [...(host?.shadowRoot?.querySelectorAll('img') ?? [])].find((candidate) =>
      candidate.src.startsWith('blob:'),
    );
    if (!image) return null;
    if (typeof image.decode === 'function') {
      try {
        await image.decode();
      } catch {
        // The blob fetch below still reads the preview.
      }
    }
    const response = await fetch(image.src);
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return {
      base64: btoa(binary),
      width: image.naturalWidth,
      height: image.naturalHeight,
    };
  });
}

async function captureUntilStop(page, state) {
  const launcher = page.getByRole('button', { name: 'Open Highlite tools' });
  await launcher.waitFor({ state: 'visible', timeout: 30_000 });
  await launcher.click();
  await page.getByRole('button', { name: 'Start Highlite' }).click();

  const share = page.getByRole('button', { name: 'Share this tab' });
  if (await share.isVisible().catch(() => false)) await share.click();
  const mark = page.getByRole('button', { name: 'Mark a moment in Highlite' });
  await mark.waitFor({ state: 'visible', timeout: 30_000 });

  await page.locator('#complete-purchase').click();
  await page.waitForTimeout(350);
  await mark.click();
  await page.waitForTimeout(350);
  await page.locator('#open-settings').click();
  await page.waitForTimeout(350);
  await mark.click();
  await page.waitForTimeout(500);

  assert.equal(
    state.wasmRequests.length,
    0,
    'The v2 compiler must not be loaded before the capture stops.',
  );
  await page.getByRole('button', { name: 'Stop Highlite' }).click();
}

async function openReview(page) {
  const host = page.locator('[data-highlite-embed-review]');
  await host.waitFor({ state: 'visible', timeout: 120_000 });
  await page.waitForFunction(() => {
    const image = document
      .querySelector('[data-highlite-embed-review]')
      ?.shadowRoot?.querySelector('img');
    return image && image.complete && image.naturalWidth > 0;
  });
  return host;
}

async function assertLoopbackOnly(state) {
  assert.deepEqual(
    state.externalRequests.map((request) => request.url),
    [],
    'The smoke must stay on loopback; an external browser request was observed.',
  );
}

async function assertCspFailure(path, label, expectedWasmRequests, expectPageCspMessage) {
  const page = await context.newPage();
  const state = instrumentPage(page);
  const postsBefore = relayState.posts.length;
  try {
    await page.goto(`${portalBase}${path}`, { waitUntil: 'load' });
    await captureUntilStop(page, state);
    await openReview(page);
    await page.waitForTimeout(500);

    const review = await readReview(page);
    assert.match(
      review.badge,
      /Raw capture\b.*\bnot compiled/i,
      `${label}: a blocked CSP must label the fallback as raw, not compiled.`,
    );
    assert.equal(
      review.send?.hidden,
      true,
      `${label}: a raw fallback must never offer relay Send.`,
    );
    assert.equal(review.save?.hidden, false, `${label}: the raw fallback must offer a local save.`);
    assert.equal(
      review.save?.download,
      'highlite-session-raw.zip',
      `${label}: the raw fallback must save highlite-session-raw.zip.`,
    );
    assert.match(review.save?.text ?? '', /save raw zip/i);
    assert.equal(
      relayState.posts.length,
      postsBefore,
      `${label}: a raw fallback must not upload anything.`,
    );
    assert.equal(
      state.relayRequests.filter((request) => request.method === 'POST').length,
      0,
      `${label}: a raw fallback must not POST to /v2/sessions.`,
    );
    assert.equal(
      state.wasmRequests.length,
      expectedWasmRequests,
      `${label}: unexpected compiler-asset loading after the blocked policy.`,
    );
    assert.deepEqual(state.pageErrors, [], `${label}: unexpected page error.`);

    if (expectPageCspMessage) {
      // Worker creation fails in the page, so the policy rejection is visible
      // to the host. A WebAssembly denial happens inside the Blob worker and is
      // proved by the raw fallback and the fetched compiler asset instead.
      const cspMessages = state.console.filter((message) =>
        /content security policy|worker-src/i.test(message),
      );
      assert.ok(
        cspMessages.length > 0,
        `${label}: the blocked policy must surface a CSP failure, got:\n${state.console.join('\n')}`,
      );
    }

    await page.screenshot({ path: join(runDir, `${label}.png`) });
    await assertLoopbackOnly(state);
    log(`  - ${label}: resisted the blocked policy with a labelled raw fallback`);
  } finally {
    await page.close();
  }
}

let context;

try {
  log(`Run dir: ${runDir}`);
  log(`Mock portal: ${portalBase}`);
  log(`Mock relay:  ${relayBase}`);

  let lastLaunchError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const profile = `${profileBase}-${attempt}`;
    await rm(profile, { recursive: true, force: true }).catch(() => {});
    try {
      context = await chromium.launchPersistentContext(profile, {
        executablePath,
        headless: true,
        env: { ...process.env, TMPDIR: tempRoot },
        viewport: { width: 1280, height: 900 },
        args: [
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--renderer-process-limit=1',
          '--js-flags=--max-old-space-size=512',
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
        ],
      });
      break;
    } catch (error) {
      lastLaunchError = error;
      if (attempt === 1) await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
    }
  }
  if (!context) throw lastLaunchError;

  await context.addInitScript(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 800;
    const drawing = canvas.getContext('2d');
    let tick = 0;
    const draw = () => {
      tick += 1;
      drawing.fillStyle = '#f4f6fb';
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      drawing.fillStyle = '#111827';
      drawing.font = '700 34px system-ui, sans-serif';
      drawing.fillText('Checkout', 64, 96);
      drawing.fillStyle = '#6b7280';
      drawing.font = '500 20px system-ui, sans-serif';
      drawing.fillText(`Frame ${tick} · v2 browser smoke`, 64, 138);
      drawing.fillStyle = '#efff3d';
      drawing.fillRect(64, 190, 260, 56);
      drawing.fillStyle = '#30232d';
      drawing.font = '700 20px system-ui, sans-serif';
      drawing.fillText('Complete purchase', 88, 226);
      window.requestAnimationFrame(draw);
    };
    window.requestAnimationFrame(draw);

    const stream = canvas.captureStream(5);
    window.__v2Smoke = { displayCalls: 0 };
    const mediaDevices = navigator.mediaDevices;
    try {
      Object.defineProperty(mediaDevices, 'getDisplayMedia', {
        configurable: true,
        value: async () => {
          window.__v2Smoke.displayCalls += 1;
          return stream;
        },
      });
    } catch {
      const patched = Object.create(mediaDevices ?? {});
      patched.getDisplayMedia = async () => {
        window.__v2Smoke.displayCalls += 1;
        return stream;
      };
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: patched,
      });
    }
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: async () => ({ state: 'prompt' }) },
    });
  });

  const page = await context.newPage();
  const state = instrumentPage(page);

  await page.goto(portalBase, { waitUntil: 'load' });
  await captureUntilStop(page, state);
  const host = await openReview(page);
  await page.waitForTimeout(500);

  assert.ok(
    (await page.evaluate(() => window.__v2Smoke?.displayCalls ?? 0)) >= 1,
    'The production frame provider must request a display stream.',
  );
  assert.ok(state.wasmRequests.length >= 1, 'The v2 compiler asset must load only after Stop.');
  assert.equal(
    relayState.posts.length,
    0,
    'Stop and review must not POST to /v2/sessions; only explicit Send may upload.',
  );

  const review = await readReview(page);
  assert.ok(review.frames > 0, 'The compiled review must show selected frame images.');
  assert.equal(review.badge, '', 'A successful compile must not show the raw-fallback badge.');
  assert.equal(review.send?.hidden, false, 'A compiled relay review must offer Send capture.');
  assert.equal(review.save?.hidden, true, 'Send mode must not offer a local save link.');

  const preview = await readPreview(page);
  assert.ok(preview, 'The compiled review must expose a preview image.');
  assert.ok(preview.width > 0 && preview.height > 0, 'The preview image must decode.');
  const previewBytes = Buffer.from(preview.base64, 'base64');
  await writeFile(join(runDir, 'compiled-review-preview.png'), previewBytes);

  const commentsField = host.locator('textarea');
  await commentsField.waitFor({ state: 'visible' });
  assert.equal(await commentsField.inputValue(), '', 'A fresh review starts with blank comments.');
  await commentsField.fill(comments);
  assert.equal(await commentsField.inputValue(), comments, 'Comments must stay verbatim.');
  await page.waitForTimeout(500);
  assert.equal(relayState.posts.length, 0, 'Typing comments must not upload anything.');
  await page.screenshot({ path: join(runDir, 'compiled-review-before-send.png') });

  const responsePromise = page.waitForResponse(
    (response) => response.url() === relayEndpoint && response.request().method() === 'POST',
    { timeout: 120_000 },
  );
  await host.getByRole('button', { name: /send capture/i }).click();
  const response = await responsePromise;
  await page.waitForTimeout(500);

  assert.equal(
    relayState.posts.length,
    1,
    'Exactly one explicit Send POST must reach /v2/sessions.',
  );
  assert.equal(
    relayState.preflights - preflightBaseline,
    1,
    'The browser must make exactly one CORS preflight for the explicit upload.',
  );

  const uploaded = relayState.posts[0];
  assert.equal(uploaded.authorization, `Bearer ${ingestToken}`);
  assert.equal(uploaded.cookie, undefined, 'The browser upload must not carry cookies.');
  assert.equal(uploaded.origin, portalBase);
  assert.match(uploaded.contentType, /application\/zip/i);
  await writeFile(join(runDir, 'sent-compiled.zip'), uploaded.body);

  assert.ok(
    [200, 201].includes(response.status()),
    `Unexpected relay status ${response.status()}.`,
  );
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload).sort(), ['sessionId', 'status']);
  assert.equal(payload.status, 'ready');
  assert.equal(payload.sessionId, sessionId);

  const afterSend = await readReview(page);
  assert.match(afterSend.status, /capture sent/i, 'The review must confirm the explicit send.');

  const entries = zipEntries(uploaded.body);
  const names = [...entries.keys()];
  for (const required of ['manifest.json', 'summary.md', 'report.json', 'comments.txt']) {
    assert.ok(names.includes(required), `The sent ZIP must contain ${required}.`);
  }
  const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  assert.equal(
    typeof manifest.sessionId,
    'string',
    'The sent ZIP manifest must carry the browser capture id.',
  );
  assert.ok(manifest.sessionId.length > 0);
  assert.ok(manifest.keyframes.length > 0, 'The sent ZIP manifest must carry compiled keyframes.');
  assert.deepEqual(
    entries.get('comments.txt'),
    Buffer.from(comments, 'utf8'),
    'The sent ZIP must carry the exact review comments.',
  );

  const frames = names.filter((name) => /^frames\/frame-\d+\.png$/i.test(name)).sort();
  assert.ok(frames.length > 0, 'The sent ZIP must contain rendered frame PNGs.');
  assert.equal(
    frames.length,
    review.frames,
    'The reviewed frame count must match the rendered frame count.',
  );
  assert.ok(
    frames.some((name) => entries.get(name).equals(previewBytes)),
    'At least one visible review preview must byte-match a frame in the sent ZIP.',
  );
  assert.ok(entries.get('summary.md').length > 0, 'The sent ZIP must carry a compiled summary.');

  await assertLoopbackOnly(state);
  assert.deepEqual(state.pageErrors, [], `Unexpected page errors:\n${state.pageErrors.join('\n')}`);
  const unexpectedConsole = state.console.filter(
    (message) =>
      !/favicon|401 \(Unauthorized\)|Failed to load resource.*(?:401|404)/i.test(message),
  );
  assert.deepEqual(
    unexpectedConsole,
    [],
    `Unexpected browser console output:\n${unexpectedConsole.join('\n')}`,
  );

  log('Compiled capture/review/Send passed:');
  log('  - compiler asset loaded only after Stop, and nothing was uploaded before Send');
  log('  - exactly one explicit POST carried the compiled ZIP and ingest-only bearer token');
  log('  - the ZIP contains compiled report/summary/frames and the exact comments.txt');
  log('  - the visible preview byte-matches a rendered frame');

  await assertCspFailure('/csp-no-worker-src', 'csp-no-worker-src', 0, true);
  await assertCspFailure('/csp-no-wasm-unsafe-eval', 'csp-no-wasm-unsafe-eval', 1, false);

  log('');
  log('v2 browser smoke passed.');
  log(`Artifacts: ${runDir}`);
  if (process.env.HIGHLITE_SMOKE_CLEAN === '1') {
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
} catch (error) {
  process.stderr.write(
    `\nV2 BROWSER SMOKE FAILED: ${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.stderr.write(`Artifacts: ${runDir}\n`);
  process.exitCode = 1;
} finally {
  await context?.close().catch(() => {});
  await new Promise((resolveClose) => portal.close(resolveClose));
  await new Promise((resolveClose) => relay.close(resolveClose));
  await rm(profileBase, { recursive: true, force: true }).catch(() => {});
  await rm(`${profileBase}-1`, { recursive: true, force: true }).catch(() => {});
  await rm(`${profileBase}-2`, { recursive: true, force: true }).catch(() => {});
}
