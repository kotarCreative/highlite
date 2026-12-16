// Repeatable host-page smoke for the required v2 raw-source upload.
//
// It serves the built production v2 bundle from a loopback mock portal under a
// no-WASM CSP, captures continuous video through a canvas-backed getDisplayMedia
// stream, checks the pre-start disclosure, and uploads exactly once when the user
// activates Stop & upload to a cross-origin loopback mock /api/capture-upload
// route. It also proves that the compiler asset is never requested, that a failed
// upload waits for an explicit Retry with the same id, and that missing,
// malformed, legacy/global-token, or relay-only configuration blocks recording
// with a visible setup error.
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
const artifactRoot = resolve(
  repoRoot,
  process.env.HIGHLITE_SMOKE_ARTIFACTS ?? 'target/tmp/v2-browser-smoke',
);
const tempRoot = resolve(repoRoot, process.env.HIGHLITE_SMOKE_TMP ?? 'target/tmp');

if (!existsSync(embedScript)) {
  throw new Error(
    `v2 embed bundle missing at ${embedScript}.\n` +
      'Build the JS bundle first (--skip-wasm is sufficient for this smoke):\n' +
      '  pnpm --filter @highlite/portal embed:build -- --skip-wasm',
  );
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
const uploadToken = `s1_${publicKey}_${'A'.repeat(43)}`;
const foreignPublicKey = `pk_smoke${'1'.repeat(24)}`;
const foreignToken = `s1_${foreignPublicKey}_${'B'.repeat(43)}`;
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

const uploadPort = await freePort();
const portalPort = await freePort();
const uploadBase = `http://127.0.0.1:${uploadPort}`;
const portalBase = `http://127.0.0.1:${portalPort}`;
const uploadEndpoint = `${uploadBase}/api/capture-upload`;

function escapeHtmlAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * The required raw-upload CSP. It deliberately omits 'wasm-unsafe-eval' and
 * worker-src so a stray compiler load would fail and remain observable.
 */
function contentSecurityPolicy() {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    `connect-src 'self' blob: ${uploadBase}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function fixtureHtml(config = 'upload') {
  const microphoneAttribute =
    config === 'microphone'
      ? `
      data-highlite-microphone="true"`
      : '';
  const uploadAttributes =
    config === 'upload' || config === 'microphone'
      ? `
      data-highlite-upload-endpoint="${escapeHtmlAttribute(uploadEndpoint)}"
      data-highlite-upload-token="${escapeHtmlAttribute(uploadToken)}"`
      : config === 'invalid'
        ? `
      data-highlite-upload-endpoint="${escapeHtmlAttribute(`${uploadBase}/api/other`)}"
      data-highlite-upload-token="too-short"`
        : config === 'legacy-placeholder'
          ? `
      data-highlite-upload-endpoint="${escapeHtmlAttribute(uploadEndpoint)}"
      data-highlite-upload-token="REPLACE_WITH_YOUR_INGEST_TOKEN"`
          : config === 'legacy-global-token'
            ? `
      data-highlite-upload-endpoint="${escapeHtmlAttribute(uploadEndpoint)}"
      data-highlite-upload-token="${'A'.repeat(64)}"`
            : config === 'foreign-token'
              ? `
      data-highlite-upload-endpoint="${escapeHtmlAttribute(uploadEndpoint)}"
      data-highlite-upload-token="${escapeHtmlAttribute(foreignToken)}"`
              : config === 'relay'
                ? `
      data-highlite-relay-endpoint="${escapeHtmlAttribute(`${uploadBase}/v2/sessions`)}"
      data-highlite-relay-token="${escapeHtmlAttribute(uploadToken)}"`
                : '';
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
      data-highlite-key="${escapeHtmlAttribute(publicKey)}"${microphoneAttribute}${uploadAttributes}></script>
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
  if (
    url.pathname === '/' ||
    url.pathname === '/retry-upload' ||
    url.pathname === '/cancel-capture' ||
    url.pathname === '/no-source-video' ||
    url.pathname === '/microphone-capture' ||
    url.pathname === '/missing-upload-config' ||
    url.pathname === '/invalid-upload-config' ||
    url.pathname === '/legacy-placeholder-config' ||
    url.pathname === '/legacy-global-token-config' ||
    url.pathname === '/foreign-token-config' ||
    url.pathname === '/relay-config'
  ) {
    const config =
      url.pathname === '/missing-upload-config'
        ? 'missing'
        : url.pathname === '/invalid-upload-config'
          ? 'invalid'
          : url.pathname === '/legacy-placeholder-config'
            ? 'legacy-placeholder'
            : url.pathname === '/legacy-global-token-config'
              ? 'legacy-global-token'
              : url.pathname === '/foreign-token-config'
                ? 'foreign-token'
                : url.pathname === '/relay-config'
                  ? 'relay'
                  : url.pathname === '/microphone-capture'
                    ? 'microphone'
                    : 'upload';
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': contentSecurityPolicy(),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(fixtureHtml(config));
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

const uploadState = {
  preflights: 0,
  posts: [],
  other: [],
  failuresRemaining: 0,
  holdResponse: null,
};

const uploadRequestHeaders = [
  'Authorization',
  'Content-Type',
  'X-Highlite-Upload-Id',
  'X-Highlite-Session-Metadata',
  'X-Highlite-Workflow-Disclosure',
];

function corsHeaders(origin) {
  if (origin !== portalBase) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': uploadRequestHeaders.join(', '),
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

const upload = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', uploadBase);
  const origin = request.headers.origin;
  const cors = corsHeaders(origin);

  if (request.method === 'OPTIONS') {
    uploadState.preflights += 1;
    if (origin !== portalBase) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }
    response.writeHead(204, cors);
    response.end();
    return;
  }

  if (request.method !== 'POST' || url.pathname !== '/api/capture-upload') {
    uploadState.other.push({ method: request.method, path: url.pathname });
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }

  if (origin !== portalBase) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Forbidden');
    return;
  }
  if (request.headers.authorization !== `Bearer ${uploadToken}`) {
    response.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', ...cors });
    response.end('Unauthorized');
    return;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const contentType = request.headers['content-type'] ?? '';
  const uploadId = request.headers['x-highlite-upload-id'] ?? '';
  if (!/application\/zip/i.test(contentType) || body.length === 0) {
    response.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8', ...cors });
    response.end('Expected a ZIP');
    return;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) {
    response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', ...cors });
    response.end('Expected an upload id');
    return;
  }

  uploadState.posts.push({
    body,
    authorization: request.headers.authorization,
    contentType,
    cookie: request.headers.cookie,
    metadataHeader: request.headers['x-highlite-session-metadata'] ?? null,
    origin,
    uploadId,
    workflowDisclosure: request.headers['x-highlite-workflow-disclosure'],
  });
  await uploadState.holdResponse;
  if (uploadState.failuresRemaining > 0) {
    uploadState.failuresRemaining -= 1;
    response.writeHead(503, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...cors,
    });
    response.end('Temporary failure');
    return;
  }
  response.writeHead(201, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...cors,
  });
  response.end(JSON.stringify({ sessionId, status: 'queued' }));
});

await new Promise((resolveListen, reject) => {
  portal.once('error', reject);
  portal.listen(portalPort, '127.0.0.1', resolveListen);
});
await new Promise((resolveListen, reject) => {
  upload.once('error', reject);
  upload.listen(uploadPort, '127.0.0.1', resolveListen);
});

async function assertUploadCorsContract() {
  const preflight = await fetch(uploadEndpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: portalBase,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': uploadRequestHeaders.join(',').toLowerCase(),
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), portalBase);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal(
    preflight.headers.get('access-control-allow-headers'),
    uploadRequestHeaders.join(', '),
  );
  assert.equal(preflight.headers.get('access-control-max-age'), '600');
  assert.equal(preflight.headers.get('vary'), 'Origin');
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null);

  const denied = await fetch(uploadEndpoint, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://not-allowed.example.test',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
}

await assertUploadCorsContract();
const preflightBaseline = uploadState.preflights;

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
    uploadRequests: [],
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
    if (url.startsWith(uploadBase)) state.uploadRequests.push(record);
    else if (!url.startsWith(portalBase)) state.externalRequests.push(record);
    if (url.includes('compiler-v2.wasm')) state.wasmRequests.push(record);
  });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      state.console.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => state.pageErrors.push(error.message));
  return state;
}

async function readUploadPanel(page) {
  return page.locator('[data-highlite-embed-upload]').evaluate((host) => {
    const shadow = host.shadowRoot;
    const buttons = [...shadow.querySelectorAll('button')];
    return {
      title: shadow.querySelector('.title')?.textContent?.trim() ?? '',
      status: shadow.querySelector('.status')?.textContent?.trim() ?? '',
      retry: buttons.some((button) => /retry/i.test(button.textContent ?? '') && !button.hidden),
      dismiss: buttons.some(
        (button) => /dismiss/i.test(button.textContent ?? '') && !button.hidden,
      ),
    };
  });
}

async function captureUntilStop(page, state, postsBefore = 0) {
  const launcher = page.getByRole('button', { name: 'Open Highlite tools' });
  await launcher.waitFor({ state: 'visible', timeout: 30_000 });
  const notice = page.getByText(/sends the recording to this site's private storage/i);
  assert.equal(await notice.isVisible(), false, 'No upload card should appear above the launcher.');
  await launcher.click();
  const dialog = page.getByRole('dialog', { name: 'Current tab', exact: true });
  const disclosure = dialog.getByText(/Stop & upload sends the recording/);
  assert.ok(
    await disclosure.isVisible(),
    'The first permission dialog must disclose the upload before capture.',
  );
  assert.match(
    await disclosure.textContent(),
    /private storage.*team can review.*shared with AI and connected tools.*Discard sends nothing/i,
  );
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box && viewport && Math.abs(box.x + box.width / 2 - viewport.width / 2) < 2);
  assert.ok(Math.abs(box.y + box.height / 2 - viewport.height / 2) < 2);
  assert.equal(await launcher.isVisible(), false, 'The corner launcher hides during permissions.');
  assert.equal(await page.evaluate(() => window.__v2Smoke.displayCalls), 0);
  await dialog.getByRole('button', { name: 'Share this tab' }).click();
  assert.equal(
    await page.evaluate(() => window.__v2Smoke.permissionVisibleAtDisplayRequest),
    false,
    'The approval dialog must be hidden before the shared tab can supply its first frame.',
  );
  assert.equal(await page.evaluate(() => window.__v2Smoke.microphoneCalls), 0);
  const mark = page.getByRole('button', { name: 'Mark a moment in Highlite' });
  await mark.and(page.locator(':enabled')).waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(
    await page.getByRole('button', { name: 'Freehand annotation' }).getAttribute('aria-pressed'),
    'true',
    'Recording must start in annotation mode.',
  );
  await page.keyboard.press('Control+v');
  assert.equal(
    await page.getByRole('button', { name: 'Interact with page' }).getAttribute('aria-pressed'),
    'true',
    'Control+V must switch to page interaction before clicking the page.',
  );

  await page.locator('#complete-purchase').click();
  await page.waitForTimeout(350);
  await mark.click();
  await page.waitForTimeout(350);
  await page.locator('#open-settings').click();
  await page.waitForTimeout(350);
  await mark.click();
  await page.waitForTimeout(500);

  const captureOpacities = await page.evaluate(() => window.__v2Smoke.screenshotCanvasOpacities);
  assert.ok(captureOpacities.length > 0, 'The tab stream should supply still frames.');
  assert.ok(
    captureOpacities.every((opacity) => opacity.canvas === '0' && opacity.host === '1'),
    'Still frames must hide only the annotation canvas and keep the toolbar visible.',
  );
  await page.waitForFunction(() => {
    const canvas = document
      .querySelector('[data-highlite-root]')
      ?.shadowRoot?.querySelector('canvas');
    return canvas && getComputedStyle(canvas).opacity === '1';
  });

  assert.equal(
    state.wasmRequests.length,
    0,
    'The v2 compiler must never be loaded by the raw-upload embed.',
  );
  assert.equal(
    uploadState.posts.length,
    postsBefore,
    'Recording must not upload anything before Stop & upload.',
  );
  const stop = page.getByRole('button', { name: 'Stop & upload' });
  assert.ok(await stop.isEnabled(), 'The icon-only finish control needs an accessible name.');
  assert.equal(await stop.textContent(), '', 'The finish control should have no visible text.');
  assert.equal(await stop.locator('svg').count(), 1);
}

async function expectUploadCheckmark(page) {
  await page.locator('.launcher[data-feedback="success"]').waitFor({ state: 'visible' });
  assert.match(await page.locator('.launcher-feedback').textContent(), /uploaded and queued/i);
  assert.equal(await page.locator('[data-highlite-embed-upload]').isVisible(), false);
  assert.ok(await page.getByRole('button', { name: 'Open Highlite tools' }).isEnabled());
}

async function assertLoopbackOnly(state) {
  assert.deepEqual(
    state.externalRequests.map((request) => request.url),
    [],
    'The smoke must stay on loopback; an external browser request was observed.',
  );
}

async function assertConfigBlocked(path, label, expectedMessage) {
  const page = await context.newPage();
  const state = instrumentPage(page);
  const postsBefore = uploadState.posts.length;
  try {
    await page.goto(`${portalBase}${path}`, { waitUntil: 'load' });
    const setupError = page.locator('[data-highlite-embed-setup-error]');
    await setupError.waitFor({ state: 'visible', timeout: 10_000 });
    const detail = await setupError.evaluate(
      (host) => host.shadowRoot?.querySelector('.detail')?.textContent?.trim() ?? '',
    );
    assert.match(detail, expectedMessage, `${label}: must explain the setup failure.`);
    assert.equal(
      await page.getByRole('button', { name: 'Open Highlite tools' }).count(),
      0,
      `${label}: broken configuration must block recording before the SDK starts.`,
    );
    assert.equal(
      await page.evaluate(() => window.__v2Smoke?.displayCalls ?? 0),
      0,
      `${label}: broken configuration must not request display capture.`,
    );
    assert.equal(
      uploadState.posts.length,
      postsBefore,
      `${label}: broken configuration must not upload anything.`,
    );
    assert.equal(
      state.uploadRequests.length,
      0,
      `${label}: broken configuration must not call the upload endpoint.`,
    );
    assert.equal(
      state.wasmRequests.length,
      0,
      `${label}: the compiler asset must never be requested.`,
    );
    assert.deepEqual(state.pageErrors, [], `${label}: unexpected page error.`);
    await page.screenshot({ path: join(runDir, `${label}.png`) });
    await assertLoopbackOnly(state);
    log(`  - ${label}: visible setup error and no recording`);
  } finally {
    await page.close();
  }
}

let context;

try {
  log(`Run dir:        ${runDir}`);
  log(`Mock portal:    ${portalBase}`);
  log(`Mock upload:    ${uploadBase}/api/capture-upload`);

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
    const track = stream.getVideoTracks()[0];
    const getSettings = track.getSettings.bind(track);
    track.getSettings = () => ({ ...getSettings(), displaySurface: 'browser' });
    window.__v2Smoke = { displayCalls: 0, microphoneCalls: 0, screenshotCanvasOpacities: [] };
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (source instanceof HTMLVideoElement && source.srcObject === stream) {
        const host = document.querySelector('[data-highlite-root]');
        const canvas = host?.shadowRoot?.querySelector('canvas');
        window.__v2Smoke.screenshotCanvasOpacities.push({
          host: host && getComputedStyle(host).opacity,
          canvas: canvas && getComputedStyle(canvas).opacity,
        });
      }
      return drawImage.call(this, source, ...args);
    };
    const mediaDevices = navigator.mediaDevices;
    const getUserMedia = mediaDevices.getUserMedia.bind(mediaDevices);
    mediaDevices.getUserMedia = (constraints) => {
      window.__v2Smoke.microphoneCalls += 1;
      if (new URLSearchParams(location.search).has('blocked')) {
        return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      }
      return getUserMedia(constraints);
    };
    const getDisplayMedia = async () => {
      window.__v2Smoke.displayCalls += 1;
      const backdrop = document
        .querySelector('[data-highlite-root]')
        ?.shadowRoot?.querySelector('.backdrop');
      window.__v2Smoke.permissionVisibleAtDisplayRequest = backdrop && !backdrop.hidden;
      return stream;
    };
    try {
      Object.defineProperty(mediaDevices, 'getDisplayMedia', {
        configurable: true,
        value: getDisplayMedia,
      });
    } catch {
      const patched = Object.create(mediaDevices ?? {});
      patched.getDisplayMedia = getDisplayMedia;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: patched,
      });
    }
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: async () => {
          const params = new URLSearchParams(location.search);
          return {
            state: params.has('granted') ? 'granted' : params.has('denied') ? 'denied' : 'prompt',
          };
        },
      },
    });

    window.addEventListener('highlite:ready', () => {
      window.highlite?.addVar('env', 'production');
      window.highlite?.addVar('user', 'Zoë ✅');
    });
  });

  const page = await context.newPage();
  const state = instrumentPage(page);

  await page.goto(portalBase, { waitUntil: 'load' });
  await captureUntilStop(page, state);

  const responsePromise = page.waitForResponse(
    (response) => response.url() === uploadEndpoint && response.request().method() === 'POST',
    { timeout: 120_000 },
  );
  const { promise: holdResponse, resolve: releaseResponse } = Promise.withResolvers();
  uploadState.holdResponse = holdResponse;
  try {
    await page.getByRole('button', { name: 'Stop & upload' }).click();
    const busy = page.locator('.launcher[data-feedback="busy"]');
    await busy.waitFor({ state: 'visible' });
    assert.equal(await busy.isEnabled(), false);
    assert.equal(await page.locator('[data-highlite-embed-upload]').isVisible(), false);
    await page.waitForFunction(() => {
      const spinner = document
        .querySelector('[data-highlite-root]')
        ?.shadowRoot?.querySelector('.launcher-spinner');
      return spinner && getComputedStyle(spinner).opacity === '1';
    });
  } finally {
    releaseResponse();
    uploadState.holdResponse = null;
  }
  const response = await responsePromise;
  await expectUploadCheckmark(page);
  await page.waitForFunction(() => {
    const checkmark = document
      .querySelector('[data-highlite-root]')
      ?.shadowRoot?.querySelector('.launcher-check');
    return checkmark && getComputedStyle(checkmark).opacity === '1';
  });
  await page.screenshot({ path: join(runDir, 'stop-and-upload-queued.png') });
  await page.waitForFunction(() => {
    const label = document
      .querySelector('[data-highlite-root]')
      ?.shadowRoot?.querySelector('.launcher-label');
    return label && getComputedStyle(label).opacity === '1';
  });

  assert.ok(
    (await page.evaluate(() => window.__v2Smoke?.displayCalls ?? 0)) >= 1,
    'The production frame provider must request a display stream.',
  );
  assert.equal(
    state.wasmRequests.length,
    0,
    'The compiler asset must never be requested by the raw-upload embed.',
  );
  assert.equal(
    uploadState.posts.length,
    1,
    'Exactly one Stop & upload POST must reach the endpoint.',
  );
  assert.equal(
    uploadState.preflights - preflightBaseline,
    1,
    'The browser must make exactly one CORS preflight for the Stop & upload request.',
  );
  assert.equal(
    await page.getByRole('button', { name: /send capture/i }).count(),
    0,
    'The embed must not expose a separate Send action.',
  );
  assert.equal(
    await page.locator('[data-highlite-embed-review]').count(),
    0,
    'The embed must not open a review step.',
  );

  const uploaded = uploadState.posts[0];
  assert.equal(uploaded.authorization, `Bearer ${uploadToken}`);
  assert.equal(uploaded.workflowDisclosure, '4');
  assert.equal(uploaded.cookie, undefined, 'The browser upload must not carry cookies.');
  assert.equal(uploaded.origin, portalBase);
  assert.match(uploaded.contentType, /application\/zip/i);
  assert.match(uploaded.uploadId, /^[0-9a-f-]{36}$/i);
  assert.ok(uploaded.metadataHeader, 'The upload must carry the session label header.');
  assert.deepEqual(
    JSON.parse(Buffer.from(uploaded.metadataHeader, 'base64url').toString('utf8')),
    { env: 'production', user: 'Zoë ✅' },
    'The upload must carry the UTF-8 host labels from window.highlite.',
  );
  assert.ok(
    uploaded.body.length <= 50 * 1024 * 1024,
    'The raw source ZIP must stay within the 50 MiB cap.',
  );
  await writeFile(join(runDir, 'stop-and-upload.zip'), uploaded.body);

  assert.ok(
    [200, 201].includes(response.status()),
    `Unexpected upload status ${response.status()}.`,
  );
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload).sort(), ['sessionId', 'status']);
  assert.equal(payload.status, 'queued');
  assert.equal(payload.sessionId, sessionId);

  const entries = zipEntries(uploaded.body);
  const names = [...entries.keys()];
  for (const required of [
    'manifest.json',
    'summary.md',
    'video.webm',
    'web/interactions.json',
    'web/targets.json',
    'web/annotations.json',
  ]) {
    assert.ok(names.includes(required), `The uploaded raw ZIP must contain ${required}.`);
  }
  assert.equal(
    names.includes('report.json'),
    false,
    'The raw upload must not include compiled output.',
  );
  assert.equal(names.includes('analysis.json'), false, 'The raw upload must not include analysis.');
  assert.equal(names.includes('comments.txt'), false, 'No review exists to add comments.');

  const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  assert.equal(
    typeof manifest.sessionId,
    'string',
    'The uploaded ZIP manifest must carry the browser capture id.',
  );
  assert.equal(
    Object.hasOwn(manifest, 'metadata'),
    false,
    'Session labels travel only in the request header, not the manifest.',
  );
  assert.equal(
    JSON.stringify(manifest).includes('Zoë'),
    false,
    'Session label values must not leak into the ZIP.',
  );
  assert.equal(manifest.artifacts.video, 'video.webm');
  assert.ok(
    entries.has(manifest.artifacts.video),
    'The manifest video artifact must name the uploaded video entry.',
  );
  assert.equal(typeof manifest.videoOffsetMs, 'number');
  assert.ok(manifest.videoOffsetMs >= 0);
  assert.ok(
    manifest.videoOffsetMs <= manifest.durationMs,
    'The video timeline offset must stay inside the session duration.',
  );
  assert.equal(
    names.some((name) => /^audio\./i.test(name)),
    false,
    'Microphone audio must be absent unless the site opted in.',
  );
  assert.equal(
    manifest.timeline.filter((event) => event.kind === 'click').length,
    2,
    'Only the two host-page clicks should be recorded, not the approval click.',
  );
  assert.ok(manifest.timeline.some((event) => event.kind === 'mark'));
  assert.ok(
    entries.get('video.webm').length > 0,
    'The uploaded ZIP must carry source video bytes.',
  );

  const frames = names.filter((name) => /^frames\/\d+\.png$/i.test(name)).sort();
  assert.ok(frames.length > 0, 'The uploaded ZIP must contain captured still frames.');
  assert.ok(entries.get('summary.md').length > 0, 'The uploaded ZIP must carry the SDK summary.');

  await assertLoopbackOnly(state);
  assert.deepEqual(state.pageErrors, [], `Unexpected page errors:\n${state.pageErrors.join('\n')}`);
  const unexpectedConsole = state.console.filter(
    (message) => !/favicon|Failed to load resource.*(?:401|404)/i.test(message),
  );
  assert.deepEqual(
    unexpectedConsole,
    [],
    `Unexpected browser console output:\n${unexpectedConsole.join('\n')}`,
  );

  log('Raw capture/Stop & upload passed:');
  log('  - compiler asset was never requested');
  log('  - nothing was uploaded during recording; exactly one POST followed Stop & upload');
  log('  - host labels were snapshotted at Stop and reused unchanged on retry');
  log('  - no review, Send, save, or download control exists');
  log('  - the payload carried source video, stills, and interaction timing');
  log('  - no compiled report/analysis was produced or uploaded');

  const retryBaseline = uploadState.posts.length;
  uploadState.failuresRemaining = 1;
  const retryPage = await context.newPage();
  const retryState = instrumentPage(retryPage);
  try {
    await retryPage.goto(`${portalBase}/retry-upload`, { waitUntil: 'load' });
    await captureUntilStop(retryPage, retryState, retryBaseline);

    const firstAttempt = retryPage.waitForResponse(
      (candidate) => candidate.url() === uploadEndpoint && candidate.request().method() === 'POST',
      { timeout: 120_000 },
    );
    await retryPage.getByRole('button', { name: 'Stop & upload' }).click();
    await firstAttempt;
    await retryPage.waitForFunction(() => {
      const shadow = document.querySelector('[data-highlite-embed-upload]')?.shadowRoot;
      return /upload failed|HTTP 503|could not upload/i.test(
        shadow?.querySelector('.status')?.textContent ?? '',
      );
    });
    const failedPanel = await readUploadPanel(retryPage);
    assert.equal(failedPanel.retry, true, 'A failed automatic upload must offer Retry.');
    assert.ok(await retryPage.locator('[data-highlite-embed-upload]').isVisible());
    assert.equal(await retryPage.locator('.launcher[data-feedback]').count(), 0);
    const firstUploadId = uploadState.posts.at(-1)?.uploadId;
    const firstMetadataHeader = uploadState.posts.at(-1)?.metadataHeader;
    assert.ok(firstMetadataHeader, 'The failed attempt must still carry the stop-time labels.');

    // Mutable host state after the stop must not rewrite this capture's retry.
    await retryPage.evaluate(() => window.highlite?.addVar('env', 'changed-after-stop'));

    const secondAttempt = retryPage.waitForResponse(
      (candidate) => candidate.url() === uploadEndpoint && candidate.request().method() === 'POST',
      { timeout: 120_000 },
    );
    await retryPage.getByRole('button', { name: 'Retry' }).click();
    await secondAttempt;
    await expectUploadCheckmark(retryPage);

    const retryPosts = uploadState.posts.slice(retryBaseline);
    assert.equal(
      retryPosts.length,
      2,
      'One failed attempt and one explicit retry must be the only requests.',
    );
    assert.equal(
      retryPosts[1].uploadId,
      firstUploadId,
      'Retry must reuse the same per-capture upload id.',
    );
    assert.equal(
      retryPosts[1].metadataHeader,
      firstMetadataHeader,
      'Retry must reuse the metadata snapshot frozen at Stop & upload.',
    );
    assert.equal(retryState.wasmRequests.length, 0, 'Retry must not load a compiler.');
    assert.deepEqual(
      retryState.pageErrors,
      [],
      `Unexpected retry page errors:\n${retryState.pageErrors.join('\n')}`,
    );
    await retryPage.screenshot({ path: join(runDir, 'stop-and-upload-retry-queued.png') });
    log('  - failed upload stayed visible; explicit Retry reused the same upload id');
  } finally {
    await retryPage.close();
  }

  // Opt-in microphone narration must travel with the source video and a
  // timeline offset, so the ZIP and manifest stay aligned for extraction.
  const micBaseline = uploadState.posts.length;
  const micPage = await context.newPage();
  const micState = instrumentPage(micPage);
  try {
    await micPage.goto(`${portalBase}/microphone-capture`, { waitUntil: 'load' });
    await micPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    const micDialog = micPage.getByRole('dialog', { name: 'Microphone', exact: true });
    const allowMicrophone = micDialog.getByRole('button', { name: 'Allow microphone' });
    await allowMicrophone.waitFor({ state: 'visible', timeout: 30_000 });
    assert.ok(await micDialog.getByText(/Stop & upload sends the recording/).isVisible());
    assert.equal(await micPage.evaluate(() => window.__v2Smoke.microphoneCalls), 0);
    await allowMicrophone.click();
    const micShare = micPage.getByRole('button', { name: 'Share this tab' });
    await micShare.waitFor({ state: 'visible', timeout: 30_000 });
    assert.equal(await micPage.evaluate(() => window.__v2Smoke.microphoneCalls), 1);
    await micShare.click();
    const micMark = micPage.getByRole('button', { name: 'Mark a moment in Highlite' });
    await micMark.waitFor({ state: 'visible', timeout: 30_000 });
    await micMark.click();
    await micPage.waitForTimeout(500);

    const micResponse = micPage.waitForResponse(
      (candidate) => candidate.url() === uploadEndpoint && candidate.request().method() === 'POST',
      { timeout: 120_000 },
    );
    await micPage.getByRole('button', { name: 'Stop & upload' }).click();
    await micResponse;
    await expectUploadCheckmark(micPage);
    assert.equal(await micPage.getByRole('dialog').count(), 0);

    assert.equal(
      uploadState.posts.length,
      micBaseline + 1,
      'Microphone capture must upload exactly once after Stop & upload.',
    );
    const micPost = uploadState.posts.at(-1);
    const micEntries = zipEntries(micPost.body);
    const micManifest = JSON.parse(micEntries.get('manifest.json').toString('utf8'));
    assert.match(micManifest.artifacts.audio, /^audio\./);
    assert.ok(
      micEntries.has(micManifest.artifacts.audio),
      'The manifest audio artifact must name the uploaded audio entry.',
    );
    assert.equal(typeof micManifest.audioOffsetMs, 'number');
    assert.ok(micManifest.audioOffsetMs >= 0);
    assert.ok(micManifest.audioOffsetMs <= micManifest.durationMs);
    assert.equal(micManifest.artifacts.video, 'video.webm');
    assert.ok(micEntries.has(micManifest.artifacts.video));
    assert.equal(micState.wasmRequests.length, 0, 'Microphone capture must not load a compiler.');
    assert.deepEqual(
      micState.pageErrors,
      [],
      `Unexpected microphone capture page errors:\n${micState.pageErrors.join('\n')}`,
    );
    await micPage.screenshot({ path: join(runDir, 'microphone-queued.png') });
    log('  - opt-in microphone audio and both timeline offsets shipped in the ZIP');

    await micPage.goto(`${portalBase}/microphone-capture?blocked`, { waitUntil: 'load' });
    await micPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    await allowMicrophone.click();
    const shareDialog = micPage.getByRole('dialog', { name: 'Current tab', exact: true });
    await shareDialog.getByText(/Microphone unavailable/).waitFor({ state: 'visible' });
    assert.equal(await micPage.evaluate(() => window.__v2Smoke.microphoneCalls), 1);
    await shareDialog.getByRole('button', { name: 'Cancel Highlite and discard' }).click();

    await micPage.goto(`${portalBase}/microphone-capture?denied`, { waitUntil: 'load' });
    await micPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    await micDialog.getByText(/Change Microphone to Ask or Allow/).waitFor({ state: 'visible' });
    assert.equal(await allowMicrophone.isVisible(), false);
    await micDialog.getByRole('button', { name: 'Continue without audio' }).click();
    await shareDialog.waitFor({ state: 'visible' });
    assert.equal(await micPage.evaluate(() => window.__v2Smoke.microphoneCalls), 0);

    await micPage.goto(`${portalBase}/microphone-capture?granted`, { waitUntil: 'load' });
    await micPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    await shareDialog.waitFor({ state: 'visible' });
    assert.equal(await micDialog.isVisible(), false, 'A remembered mic grant needs no prompt.');
    assert.equal(await micPage.evaluate(() => window.__v2Smoke.microphoneCalls), 0);
    await shareDialog.getByRole('button', { name: 'Share this tab' }).click();
    await micPage.waitForFunction(() => window.__v2Smoke.microphoneCalls === 1);
    assert.equal(uploadState.posts.length, micBaseline + 1);
  } finally {
    await micPage.close();
  }

  // An interrupted start or a cancelled recording must never upload. These
  // paths never reach processing, so the upload panel must stay closed.
  const cancelBaseline = uploadState.posts.length;
  const cancelPage = await context.newPage();
  const cancelState = instrumentPage(cancelPage);
  try {
    await cancelPage.goto(`${portalBase}/cancel-capture`, { waitUntil: 'load' });
    await cancelPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    const startDialog = cancelPage.getByRole('dialog', { name: 'Current tab', exact: true });
    await startDialog.waitFor({ state: 'visible' });
    await cancelPage.keyboard.press('Escape');
    await startDialog.waitFor({ state: 'hidden' });
    assert.equal(await cancelPage.evaluate(() => window.__v2Smoke.displayCalls), 0);
    await cancelPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    const cancelButton = cancelPage.getByRole('button', {
      name: 'Cancel Highlite and discard',
    });
    await cancelButton.waitFor({ state: 'visible', timeout: 30_000 });
    await cancelButton.click();
    await cancelPage.waitForTimeout(500);
    assert.equal(
      uploadState.posts.length,
      cancelBaseline,
      'Cancelling during the start permission prompt must not upload.',
    );
    assert.equal(
      await cancelPage
        .locator('[data-highlite-embed-upload]')
        .evaluate((host) => host.hidden === true),
      true,
      'A cancelled start must not open the upload panel.',
    );
    assert.deepEqual(
      cancelState.pageErrors,
      [],
      `Unexpected cancelled-start page errors:\n${cancelState.pageErrors.join('\n')}`,
    );
    log('  - cancelled start uploaded nothing and showed no upload panel');
  } finally {
    await cancelPage.close();
  }

  // A capture with no display surface has no source video. Stop & upload must
  // fail visibly without sending an incomplete archive.
  const noVideoBaseline = uploadState.posts.length;
  const noVideoPage = await context.newPage();
  const noVideoState = instrumentPage(noVideoPage);
  try {
    await noVideoPage.goto(`${portalBase}/no-source-video`, { waitUntil: 'load' });
    await noVideoPage.getByRole('button', { name: 'Open Highlite tools' }).click();
    const skipShare = noVideoPage.getByRole('button', {
      name: 'Continue without source video',
    });
    await skipShare.waitFor({ state: 'visible', timeout: 30_000 });
    await skipShare.click();
    await noVideoPage
      .getByRole('button', { name: 'Mark a moment in Highlite' })
      .waitFor({ state: 'visible', timeout: 30_000 });
    await noVideoPage.getByRole('button', { name: 'Stop & upload' }).click();
    await noVideoPage.waitForFunction(() => {
      const shadow = document.querySelector('[data-highlite-embed-upload]')?.shadowRoot;
      return /no source video/i.test(shadow?.querySelector('.status')?.textContent ?? '');
    });
    const noVideoPanel = await readUploadPanel(noVideoPage);
    assert.match(noVideoPanel.status, /no source video/i);
    assert.equal(
      noVideoPanel.retry,
      false,
      'A capture without source video has no safe retry action.',
    );
    assert.equal(
      uploadState.posts.length,
      noVideoBaseline,
      'A capture without source video must not upload.',
    );
    assert.deepEqual(
      noVideoState.pageErrors,
      [],
      `Unexpected no-source-video page errors:\n${noVideoState.pageErrors.join('\n')}`,
    );
    await noVideoPage.screenshot({ path: join(runDir, 'no-source-video.png') });
    log('  - missing source video failed visibly with no upload and no retry');
  } finally {
    await noVideoPage.close();
  }

  await assertConfigBlocked('/missing-upload-config', 'missing-upload-config', /not configured/i);
  await assertConfigBlocked('/invalid-upload-config', 'invalid-upload-config', /invalid/i);
  await assertConfigBlocked('/legacy-placeholder-config', 'legacy-placeholder-config', /invalid/i);
  await assertConfigBlocked(
    '/legacy-global-token-config',
    'legacy-global-token-config',
    /invalid/i,
  );
  await assertConfigBlocked('/foreign-token-config', 'foreign-token-config', /invalid/i);
  await assertConfigBlocked(
    '/relay-config',
    'relay-config',
    /raw capture upload, not relay delivery/i,
  );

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
  await new Promise((resolveClose) => upload.close(resolveClose));
  await rm(profileBase, { recursive: true, force: true }).catch(() => {});
  await rm(`${profileBase}-1`, { recursive: true, force: true }).catch(() => {});
  await rm(`${profileBase}-2`, { recursive: true, force: true }).catch(() => {});
}
