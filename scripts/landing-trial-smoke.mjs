#!/usr/bin/env node
/**
 * Opt-in local smoke for the signed-out portal landing trial.
 *
 * This drives the real, already-running portal with the real, already-running
 * trial compiler endpoint. It does not inject the SDK, start a queue, send a
 * bearer token, or build anything. The only browser changes are synthetic media
 * test facilities: a canvas-backed `getDisplayMedia` stream and a guard that
 * records whether `getUserMedia` is touched.
 *
 * The smoke walks the rendered flow:
 *   Open the floating launcher -> skip narration -> approve the tab -> annotate
 *   the landing -> Stop & process -> review returned frames/transcript in a pop-up
 *   -> Discard review
 *
 * It then asserts the direct ZIP POST (no Authorization header) and the
 * compiler's `{ frames, transcript }` response, including that every returned
 * data URL contains real PNG bytes and actually renders in the review. The
 * microphone stays off, so the transcript must be empty without local ASR.
 *
 * Usage:
 *   node scripts/landing-trial-smoke.mjs \
 *     --portal-url http://127.0.0.1:3000 \
 *     --trial-endpoint http://127.0.0.1:8787/compile
 *
 *   pnpm test:landing-trial
 *
 * Options:
 *   --portal-url <url>       Running signed-out loopback portal. Defaults to
 *                            HIGHLITE_PORTAL_URL.
 *   --trial-endpoint <url>   Exact loopback trial compiler endpoint the portal
 *                            was built/run with as VITE_HIGHLITE_TRIAL_ENDPOINT.
 *                            Defaults to HIGHLITE_TRIAL_ENDPOINT.
 *   --chromium <path>        Chromium binary. Defaults to CHROMIUM_PATH, the
 *                            Playwright cache, /usr/bin/chromium, or Chrome.
 *   --artifacts <dir>        Artifact directory. Default:
 *                            target/tmp/landing-trial-smoke.
 *   --timeout-ms <n>         POST/review timeout. Default: 120000.
 *   --keep                   Keep artifacts on success (always kept on failure).
 *   --help                   Print this help.
 *
 * Prerequisites:
 *   pnpm install
 *   A loopback portal dev/preview server rendered the signed-out landing page
 *     with VITE_HIGHLITE_TRIAL_ENDPOINT pointing at the trial endpoint.
 *   A matching loopback trial compiler service accepting:
 *     POST application/zip -> 200 { "frames": [{ "image": "data:image/png;base64,...",
 *                                                "caption": "..." }], "transcript": "..." }
 *   Chromium available to playwright-core.
 *
 * Nothing here starts, deploys, or configures the portal or the compiler.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));

function log(message) {
  process.stdout.write(`${message}\n`);
}

function usage() {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const header = source.slice(source.indexOf('/**') + 3, source.indexOf('*/'));
  process.stdout.write(
    header
      .split('\n')
      .map((line) => line.replace(/^\s?\* ?/, ''))
      .join('\n')
      .trim() + '\n',
  );
}

function requireValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} needs a value.`);
  }
  return value;
}

function parseArgs(argv) {
  const options = {
    portalUrl: process.env.HIGHLITE_PORTAL_URL || undefined,
    trialEndpoint: process.env.HIGHLITE_TRIAL_ENDPOINT || undefined,
    chromiumPath: process.env.CHROMIUM_PATH || undefined,
    artifacts: process.env.HIGHLITE_SMOKE_ARTIFACTS || undefined,
    timeoutMs: 120_000,
    keep: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case '--portal-url':
        options.portalUrl = requireValue(argv, index, argument);
        index += 1;
        break;
      case '--trial-endpoint':
        options.trialEndpoint = requireValue(argv, index, argument);
        index += 1;
        break;
      case '--chromium':
        options.chromiumPath = requireValue(argv, index, argument);
        index += 1;
        break;
      case '--artifacts':
        options.artifacts = requireValue(argv, index, argument);
        index += 1;
        break;
      case '--timeout-ms': {
        const raw = requireValue(argv, index, argument);
        const value = Number(raw);
        if (!Number.isInteger(value) || value <= 0) {
          throw new Error(`--timeout-ms needs a positive integer, got ${raw}.`);
        }
        options.timeoutMs = value;
        index += 1;
        break;
      }
      case '--keep':
        options.keep = true;
        break;
      case '--help':
      case '-h':
        usage();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown option: ${argument}. Use --help for usage.`);
    }
  }

  if (!options.portalUrl) {
    throw new Error('Pass --portal-url or set HIGHLITE_PORTAL_URL.');
  }
  if (!options.trialEndpoint) {
    throw new Error('Pass --trial-endpoint or set HIGHLITE_TRIAL_ENDPOINT.');
  }
  return options;
}

function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' || host === '::1' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

function parseLoopbackUrl(value, label, { endpoint = false } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL, got ${JSON.stringify(value)}.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must use http or https, got ${url.protocol}.`);
  }
  if (!isLoopbackHostname(url.hostname)) {
    throw new Error(`${label} must point at loopback, got ${url.origin}.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not contain credentials.`);
  }
  if (endpoint && (url.search || url.hash)) {
    throw new Error(`${label} must not contain a query string or fragment.`);
  }
  return url;
}

function findChromium(explicitPath) {
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      throw new Error(`Chromium was not found at ${explicitPath}.`);
    }
    return explicitPath;
  }
  const candidates = [
    join(homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome'),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error('Chromium was not found. Set CHROMIUM_PATH or pass --chromium.');
  }
  return found;
}

/** Minimal ZIP central-directory reader: STORE and DEFLATE, like the SDK. */
function zipEntries(buffer) {
  assert.ok(buffer.length >= 22, 'The trial ZIP is too short to contain a directory.');
  const minimum = Math.max(0, buffer.length - 0xffff - 22);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) continue;
    if (offset + 22 + buffer.readUInt16LE(offset + 20) <= buffer.length) {
      eocd = offset;
      break;
    }
  }
  assert.notEqual(eocd, -1, 'The trial ZIP has no end-of-central-directory record.');

  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let offset = centralOffset;

  for (let index = 0; index < count; index += 1) {
    assert.equal(
      buffer.readUInt32LE(offset),
      0x02014b50,
      'The trial ZIP has an invalid central-directory entry.',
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
      `The trial ZIP has an invalid local header for ${name}.`,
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
          : assert.fail(`The trial ZIP uses unsupported compression method ${method}.`);
    assert.equal(
      bytes.length,
      uncompressedSize,
      `The trial ZIP entry ${name} has an unexpected size.`,
    );
    entries.set(name, bytes);

    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function safeEntryPath(root, name) {
  assert.ok(name.length > 0, 'The trial ZIP contains an empty entry name.');
  assert.equal(name.includes('\\'), false, `The trial ZIP entry ${name} uses a backslash.`);
  assert.equal(name.startsWith('/'), false, `The trial ZIP entry ${name} is absolute.`);
  const destination = resolve(root, name);
  const relativeName = relative(root, destination);
  assert.ok(
    relativeName.length > 0 && !relativeName.startsWith('..') && !isAbsolute(relativeName),
    `The trial ZIP entry ${name} escapes the extraction root.`,
  );
  return destination;
}

async function extractEntries(entries, root) {
  for (const [name, bytes] of entries) {
    if (name.endsWith('/')) continue;
    const destination = safeEntryPath(root, name);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
}

const options = parseArgs(process.argv.slice(2));
const portalUrl = parseLoopbackUrl(options.portalUrl, '--portal-url');
const trialEndpoint = parseLoopbackUrl(options.trialEndpoint, '--trial-endpoint', {
  endpoint: true,
});
const chromiumPath = findChromium(options.chromiumPath);
const artifactRoot = resolve(repoRoot, options.artifacts ?? 'target/tmp/landing-trial-smoke');
const runId = new Date().toISOString().replaceAll(/[:.]/g, '-');
const runDir = join(artifactRoot, `run-${runId}`);

await mkdir(runDir, { recursive: true });

let browser;
let succeeded = false;

try {
  log(`Run dir:        ${runDir}`);
  log(`Portal:         ${portalUrl.href}`);
  log(`Trial endpoint: ${trialEndpoint.href}`);

  browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });

  // Synthetic media only. This is a test facility, not an SDK injection.
  await context.addInitScript(() => {
    const mediaState = { displayCalls: 0, microphoneCalls: 0 };
    window.__landingTrialSmoke = mediaState;

    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 800;
    const drawing = canvas.getContext('2d');
    let tick = 0;
    const draw = () => {
      tick += 1;
      if (!drawing) return;
      drawing.fillStyle = '#f4f6fb';
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      drawing.fillStyle = '#111827';
      drawing.font = '700 34px system-ui, sans-serif';
      drawing.fillText('Record a real moment', 64, 96);
      drawing.fillStyle = '#6b7280';
      drawing.font = '500 20px system-ui, sans-serif';
      drawing.fillText(`Synthetic trial frame ${tick}`, 64, 138);
      drawing.fillStyle = '#efff3d';
      drawing.fillRect(64, 190, 300, 56);
      drawing.fillStyle = '#30232d';
      drawing.font = '700 20px system-ui, sans-serif';
      drawing.fillText('Synthetic media', 88, 226);
      window.requestAnimationFrame(draw);
    };
    window.requestAnimationFrame(draw);

    const stream = canvas.captureStream(8);
    const track = stream.getVideoTracks()[0];
    const getSettings = track.getSettings.bind(track);
    track.getSettings = () => ({ ...getSettings(), displaySurface: 'browser' });
    const mediaDevices = navigator.mediaDevices;
    const getDisplayMedia = async () => {
      mediaState.displayCalls += 1;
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

    const getUserMedia = mediaDevices?.getUserMedia?.bind(mediaDevices);
    try {
      Object.defineProperty(mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async (...args) => {
          mediaState.microphoneCalls += 1;
          if (getUserMedia) return getUserMedia(...args);
          throw new DOMException('Microphone is off for this smoke.', 'NotAllowedError');
        },
      });
    } catch {
      // The recording path does not use getUserMedia when narration is skipped.
    }

    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: async () => ({ state: 'prompt' }),
      },
    });
  });

  const page = await context.newPage();
  page.setDefaultTimeout(30_000);

  const state = {
    pageErrors: [],
    consoleErrors: [],
    posts: [],
  };
  page.on('pageerror', (error) => state.pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') state.consoleErrors.push(message.text());
  });

  // Observe the exact trial POST body without changing the request. The real
  // service still receives and answers the same browser fetch.
  await page.route(trialEndpoint.href, async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.url() === trialEndpoint.href) {
      state.posts.push({
        body: request.postDataBuffer(),
        headers: request.headers(),
        url: request.url(),
      });
    }
    await route.continue();
  });

  await page.goto(portalUrl.href, { waitUntil: 'domcontentloaded' });

  assert.equal(
    await page.locator('.landing-demo-page, .landing-browser').count(),
    0,
    'The landing trial must not render the simulated demo page or example browser chrome.',
  );

  const setupAlert = page.getByRole('alert').filter({ hasText: /Trial compiler/i });
  if ((await setupAlert.count()) > 0 && (await setupAlert.first().isVisible())) {
    throw new Error(
      `The portal's trial endpoint is not usable: ${(await setupAlert.first().innerText()).trim()}`,
    );
  }
  const startButton = page.getByRole('button', { name: 'Open Highlite tools' });
  await startButton.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#landing-trial [data-highlite-root]').count(), 0);
  const launcherBox = await startButton.boundingBox();
  assert.ok(
    launcherBox && launcherBox.x > 1000 && launcherBox.y > 780,
    'The launcher floats bottom-right.',
  );
  await startButton.click();

  const microphonePermission = page.getByRole('dialog', { name: 'Microphone', exact: true });
  await microphonePermission.waitFor({ state: 'visible' });
  assert.ok(
    await microphonePermission.getByText(/Stop & process sends your recording/i).isVisible(),
    'The pre-capture permission dialog must disclose the trial compiler upload.',
  );
  await microphonePermission.getByRole('button', { name: 'Continue without audio' }).click();
  const permission = page.getByRole('dialog', { name: 'Current tab', exact: true });
  assert.equal(
    await page.evaluate(() => window.__landingTrialSmoke.displayCalls),
    0,
    'The page must not request display media before the user approves it.',
  );
  await permission.getByRole('button', { name: 'Share this tab' }).click();
  const stop = page.getByRole('button', { name: 'Stop & process', exact: true });
  await stop.and(page.locator(':enabled')).waitFor({ state: 'visible' });

  // A real share picker returns focus to the page, and the app reads the
  // session again in the background. Hold that read open so a transient
  // loading shell cannot replace the active, signed-out recorder unnoticed.
  const recorder = await page.locator('[data-highlite-root]').elementHandle();
  assert.ok(recorder, 'The floating recorder must be mounted before the focus refresh.');
  const recorderMark = `smoke-${Date.now().toString(36)}`;
  await recorder.evaluate((host, mark) => {
    host.dataset.smokeRecorder = mark;
  }, recorderMark);

  const isSessionRead = (url) =>
    url.origin === portalUrl.origin && url.pathname === '/api/auth/get-session';
  const isSessionResponse = (response) =>
    response.request().method() === 'GET' && isSessionRead(new URL(response.url()));
  const sessionReads = [];
  const sessionHold = { hold: false, held: null, release: null, waiters: [] };
  await page.route(isSessionRead, async (route) => {
    const request = route.request();
    const entry = { method: request.method(), url: request.url(), at: Date.now() };
    sessionReads.push(entry);
    if (sessionHold.hold) {
      sessionHold.hold = false;
      sessionHold.held = entry;
      const gate = new Promise((resolve) => {
        sessionHold.release = resolve;
      });
      for (const wake of sessionHold.waiters.splice(0)) wake(entry);
      await gate;
    }
    await route.continue().catch(() => {});
  });

  function waitForHeldSessionRead(timeoutMs) {
    return new Promise((resolve) => {
      if (sessionHold.held) {
        resolve(sessionHold.held);
        return;
      }
      const timer = setTimeout(() => resolve(null), timeoutMs);
      sessionHold.waiters.push((entry) => {
        clearTimeout(timer);
        resolve(entry);
      });
    });
  }

  const sessionReadsBeforeFocus = sessionReads.length;
  const refreshResponse = page
    .waitForResponse(isSessionResponse, { timeout: 15_000 })
    .catch((error) => error);
  sessionHold.hold = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  let focusedRead = await waitForHeldSessionRead(2_500);
  if (!focusedRead) {
    // The app coalesces focus refreshes for 20 seconds. Wait out that window
    // from the last observed read, then ask once more.
    const lastReadAt = sessionReads.at(-1)?.at ?? Date.now();
    await page.waitForTimeout(Math.max(0, 20_100 - (Date.now() - lastReadAt)));
    if (!sessionHold.held) {
      sessionHold.hold = true;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    }
    focusedRead = await waitForHeldSessionRead(5_000);
  }
  assert.ok(
    focusedRead,
    `The focus refresh must request the session (${sessionReads.length - sessionReadsBeforeFocus} new read(s) observed).`,
  );
  assert.ok(
    sessionReads.length > sessionReadsBeforeFocus,
    'The focus refresh must start a new session read.',
  );
  const focusedUrl = new URL(focusedRead.url);
  assert.equal(focusedRead.method, 'GET', 'The focus refresh must read the session with GET.');
  assert.equal(
    focusedUrl.origin,
    portalUrl.origin,
    'The focus refresh must use the portal origin.',
  );
  assert.equal(
    focusedUrl.pathname,
    '/api/auth/get-session',
    'The focus refresh must request the portal auth session route.',
  );

  // Let the pending session render commit while the read is still held.
  await page.waitForTimeout(300);
  assert.ok(
    await page.evaluate((mark) => {
      const host = document.querySelector(`[data-highlite-root][data-smoke-recorder="${mark}"]`);
      return Boolean(host && host.isConnected);
    }, recorderMark),
    'A background session read replaced the signed-out recorder.',
  );

  sessionHold.release?.();
  const refresh = await refreshResponse;
  assert.ok(
    !(refresh instanceof Error),
    `The held session read did not respond: ${refresh instanceof Error ? refresh.message : refresh}`,
  );
  assert.equal(refresh.status(), 200, `Unexpected session response ${refresh.status()}.`);
  assert.equal(await refresh.json(), null, 'The landing trial must stay signed out.');
  await page.waitForTimeout(150);
  assert.ok(
    await page.evaluate((mark) => {
      const host = document.querySelector(`[data-highlite-root][data-smoke-recorder="${mark}"]`);
      return Boolean(host && host.isConnected);
    }, recorderMark),
    'The recorder was replaced after the session read resolved.',
  );

  assert.equal(
    await page.evaluate(() => window.__landingTrialSmoke.displayCalls),
    1,
    'The trial must request the synthetic display stream exactly once.',
  );
  assert.equal(
    await page.evaluate(() => window.__landingTrialSmoke.microphoneCalls),
    0,
    'Microphone narration is off by default and must not call getUserMedia.',
  );

  const freehand = page.getByRole('button', { name: 'Freehand annotation' });
  await freehand.and(page.locator(':enabled')).waitFor({ state: 'visible' });
  assert.equal(
    await freehand.getAttribute('aria-pressed'),
    'true',
    'Recording must start in annotation mode.',
  );
  const circle = page.getByRole('button', { name: 'Circle annotation' });
  await circle.click();
  assert.equal(await circle.getAttribute('aria-pressed'), 'true');

  const landing = page.locator('.landing-hero');
  const landingBox = await landing.boundingBox();
  assert.ok(
    landingBox && landingBox.width > 0 && landingBox.height > 0,
    'The landing hero must render.',
  );
  await page.mouse.move(
    landingBox.x + landingBox.width * 0.25,
    landingBox.y + landingBox.height * 0.3,
  );
  await page.mouse.down();
  await page.mouse.move(
    landingBox.x + landingBox.width * 0.75,
    landingBox.y + landingBox.height * 0.7,
    {
      steps: 8,
    },
  );
  await page.mouse.up();
  await page.waitForTimeout(100);

  const inkPixels = await page.locator('[data-highlite-root]').evaluate((host) => {
    const canvas = host.shadowRoot?.querySelector('canvas');
    if (!canvas) return 0;
    const context = canvas.getContext('2d');
    if (!context) return 0;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let ink = 0;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] > 0) ink += 1;
    }
    return ink;
  });
  assert.ok(inkPixels > 0, 'The circle annotation must paint on the rendered overlay.');
  await page.keyboard.press('Escape');

  const landingAction = page.getByRole('link', { name: 'See examples' });
  await landingAction.waitFor({ state: 'visible' });
  await landingAction.click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(runDir, 'before-stop.png'), fullPage: true });

  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url() === trialEndpoint.href,
    { timeout: options.timeoutMs },
  );

  await stop.click();
  const response = await responsePromise;

  const posted = state.posts.find((entry) => entry.url === trialEndpoint.href);
  assert.ok(posted, 'The smoke must observe the direct trial POST.');
  assert.equal(
    posted.headers.authorization,
    undefined,
    'The trial POST must not carry a bearer or other Authorization header.',
  );
  assert.match(posted.headers['content-type'] ?? '', /application\/zip/i);
  assert.match(posted.headers.accept ?? '', /application\/json/i);
  assert.ok(posted.body && posted.body.length > 0, 'The trial POST must carry a raw ZIP body.');

  const archive = posted.body;
  assert.ok(
    archive.length <= 12 * 1024 * 1024,
    'The trial ZIP must stay within the SDK 12 MiB source limit.',
  );
  await writeFile(join(runDir, 'trial-source.zip'), archive);

  const entries = zipEntries(archive);
  for (const required of [
    'manifest.json',
    'summary.md',
    'web/interactions.json',
    'web/targets.json',
    'web/annotations.json',
  ]) {
    assert.ok(entries.has(required), `The trial ZIP must contain ${required}.`);
  }
  assert.equal(entries.has('report.json'), false, 'The trial upload must be raw source only.');
  assert.equal(entries.has('analysis.json'), false, 'The trial upload must be raw source only.');

  const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  assert.ok(manifest.annotations.length > 0, 'The trial ZIP must include the drawn annotation.');
  assert.ok(
    manifest.timeline.some((event) => event.kind === 'click'),
    'The trial ZIP must include the rendered landing click.',
  );
  assert.ok(manifest.keyframes.length > 0, 'The trial ZIP must include captured frames.');
  for (const keyframe of manifest.keyframes) {
    assert.ok(
      entries.has(keyframe.imagePath),
      `The manifest keyframe ${keyframe.imagePath} must exist in the trial ZIP.`,
    );
  }
  assert.equal(manifest.artifacts.audio, undefined, 'Microphone narration was off.');

  const extractDir = join(runDir, 'trial-source');
  await mkdir(extractDir, { recursive: true });
  await extractEntries(entries, extractDir);

  assert.equal(response.status(), 200, `Unexpected trial response ${response.status()}.`);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.frames), 'The trial response must include a frames array.');
  assert.ok(payload.frames.length > 0, 'The trial response must include at least one frame.');
  assert.equal(
    typeof payload.transcript,
    'string',
    'The trial response must include a transcript string.',
  );
  assert.equal(
    payload.transcript,
    '',
    'The microphone-off trial must return an empty transcript without invoking ASR.',
  );
  for (const frame of payload.frames) {
    assert.equal(typeof frame.caption, 'string', 'Every frame needs a caption string.');
    assert.match(
      frame.image,
      /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/,
      'Every frame must be a PNG data URL.',
    );
    const bytes = Buffer.from(frame.image.slice('data:image/png;base64,'.length), 'base64');
    assert.deepEqual(
      [...bytes.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      'Every frame must contain real PNG bytes.',
    );
    assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR');
    assert.ok(
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0,
      'PNG dimensions must exist.',
    );
  }
  await writeFile(join(runDir, 'trial-response.json'), `${JSON.stringify(payload, null, 2)}\n`);
  await writeFile(
    join(runDir, 'run.json'),
    `${JSON.stringify(
      {
        portalUrl: portalUrl.href,
        trialEndpoint: trialEndpoint.href,
        sourceBytes: archive.length,
        sourceAnnotations: manifest.annotations.length,
        sourceKeyframes: manifest.keyframes.length,
        responseFrames: payload.frames.length,
        responseTranscriptChars: payload.transcript.length,
      },
      null,
      2,
    )}\n`,
  );

  const review = page.getByRole('dialog', { name: 'Selected frames & transcript' });
  await review.waitFor({ state: 'visible' });
  // The landing page renders at most TRIAL_MAX_FRAMES (24) validated frames.
  const expectedFrames = Math.min(payload.frames.length, 24);
  const images = review.locator('img');
  await page.waitForFunction(
    (count) => {
      const rendered = [...document.querySelectorAll('[data-slot="dialog-content"] img')];
      return (
        rendered.length === count &&
        rendered.every(
          (image) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
        )
      );
    },
    expectedFrames,
    { timeout: options.timeoutMs },
  );
  assert.equal(await images.count(), expectedFrames, 'Every returned frame must render.');
  const reviewText = await review.innerText();
  assert.ok(reviewText.includes('Selected frames & transcript'));
  assert.ok(
    reviewText.includes(payload.transcript.trim() || 'No narration was transcribed.'),
    'The returned transcript must render in the review.',
  );
  assert.ok(
    await review.getByText('Closing this pop-up discards your trial results.').isVisible(),
    'The dialog must explain that closing it discards the review.',
  );
  await page.screenshot({ path: join(runDir, 'review.png'), fullPage: true });

  await page.getByRole('button', { name: 'Discard review', exact: true }).click();
  await review.waitFor({ state: 'detached' });
  assert.ok(
    await page.getByText('Trial review discarded from this page.').isVisible(),
    'Discarding the review must clear it from the page.',
  );
  assert.equal(state.posts.length, 1, 'Discard must not submit another trial recording.');

  await startButton.click();
  await microphonePermission.getByRole('button', { name: 'Allow microphone' }).click();
  await permission.getByRole('button', { name: 'Cancel Highlite and discard' }).click();
  await startButton.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.__landingTrialSmoke.microphoneCalls), 1);
  assert.equal(state.posts.length, 1, 'Cancelling after microphone opt-in must not submit audio.');

  const paper = page.locator('.landing-paper');
  const heading = page.getByRole('heading', { level: 1 });
  await heading.click();
  assert.equal(await paper.getAttribute('data-drawing'), 'false');
  await heading.hover();
  const headingBox = await heading.boundingBox();
  assert.ok(headingBox);
  await page.mouse.down();
  assert.equal(await paper.getAttribute('data-drawing'), 'false');
  await paper.and(page.locator('[data-drawing="true"]')).waitFor();
  assert.match(await heading.evaluate((el) => getComputedStyle(el).cursor), /marker-cursor/);
  await page.mouse.move(headingBox.x + headingBox.width, headingBox.y + 40, { steps: 10 });
  const ink = page.locator('.landing-ink path');
  await ink.waitFor({ state: 'attached' });
  await page.mouse.up();
  assert.equal(
    await paper.getAttribute('data-drawing'),
    'false',
    'Releasing the hold must disable marker mode.',
  );
  assert.equal(await ink.count(), 1, 'The ink must linger after release.');
  await ink.waitFor({ state: 'detached', timeout: 6_000 });

  assert.deepEqual(state.pageErrors, [], `Unexpected page errors:\n${state.pageErrors.join('\n')}`);
  const unexpectedConsole = state.consoleErrors.filter(
    (message) => !/favicon|Failed to load resource/i.test(message),
  );
  assert.deepEqual(
    unexpectedConsole,
    [],
    `Unexpected browser console errors:\n${unexpectedConsole.join('\n')}`,
  );

  succeeded = true;
  log('Landing trial smoke passed:');
  log('  - Start trial recording, permission disclosure, and synthetic display capture');
  log(`  - rendered annotation plus landing click in ${archive.length} source bytes`);
  log(`  - one direct ZIP POST with no Authorization header`);
  log(`  - ${payload.frames.length} actual PNG frame(s) rendered; empty transcript without mic`);
  log('  - Discard review cleared the page without another POST');
} finally {
  if (browser) await browser.close().catch(() => {});
  if (succeeded && !options.keep) {
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
  } else {
    log(`Artifacts:      ${runDir}`);
  }
}
