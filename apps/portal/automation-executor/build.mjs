/**
 * Build the reviewed static sandbox artifacts.
 *
 * Two Dynamic Worker bundles are generated:
 *
 * 1. `src/sandbox-bundle.ts` — the model-driven `/run` loop. It is checked in
 *    so a deploy or dry run does not depend on a second package install.
 * 2. `src/codemode-runtime.txt` plus `src/codemode-runtime.meta.json` — the
 *    pinned `@opencode/codemode` interpreter used by `/actions/run`. The
 *    artifact is a Text module, so Wrangler and the local smoke can pass the
 *    same bytes to `WorkerLoader.load()`. Its metadata records the dependency
 *    versions and source/bundle hashes.
 *
 * The source files are authored in TypeScript only so they can import the
 * canonical `convex/lib/automationModel.ts` and the reviewed action catalog.
 * This helper bundles them once and checks that the output has no imports
 * beyond `cloudflare:workers`, no network/dynamic-code escapes, and no
 * unexpected input files.
 *
 * Run directly (`node build.mjs`) or via Wrangler's `build.command`. Pass
 * `--check` to fail when an artifact is stale.
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const checkOnly = process.argv.includes('--check');

const packageJson = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
const CODEMODE_PACKAGE = '@opencode/codemode';
const CODEMODE_VERSION = packageJson.dependencies?.[CODEMODE_PACKAGE];
const EFFECT_VERSION = packageJson.dependencies?.effect;

const sandbox = {
  entry: path.join(directory, 'sandbox', 'entry.ts'),
  output: path.join(directory, 'src', 'sandbox-bundle.ts'),
  moduleName: 'Sandbox',
};

const codemode = {
  entry: path.join(directory, 'sandbox', 'codemode.ts'),
  output: path.join(directory, 'src', 'codemode-runtime.txt'),
  meta: path.join(directory, 'src', 'codemode-runtime.meta.json'),
  moduleName: 'ScriptRunner',
};

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function importsOf(code) {
  const found = [];
  for (const match of code.matchAll(
    /(?:^|\n)\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  )) {
    found.push(match[1]);
  }
  return found;
}

function assertReviewed(code, options = {}) {
  const imports = importsOf(code);
  const unexpected = imports.filter((specifier) => specifier !== 'cloudflare:workers');
  if (unexpected.length > 0) {
    throw new Error(`sandbox bundle has unexpected imports: ${unexpected.join(', ')}`);
  }

  const forbidden = [
    [/\beval\s*\(/, 'eval'],
    [/\bnew\s+Function\b/, 'new Function'],
    [/\bWebAssembly\b/, 'WebAssembly'],
    [/\bimportScripts\b/, 'importScripts'],
    [/\brequire\s*\(/, 'require'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
    [/\bWebSocket\b/, 'WebSocket'],
    [/\bEventSource\b/, 'EventSource'],
    [/\bnavigator\.sendBeacon\b/, 'sendBeacon'],
    [/\bglobalThis\.fetch\b/, 'global fetch alias'],
    [/\bfetch\s*\(/, 'direct fetch'],
    [/\bprocess\.env\b/, 'process.env'],
    [/\bimport\.meta\.env\b/, 'import.meta.env'],
  ];
  for (const [pattern, label] of forbidden) {
    if (pattern.test(code)) {
      throw new Error(`sandbox bundle contains forbidden ${label}`);
    }
  }

  // The Codemode build contains the literal text `import()` in Acorn's parser
  // diagnostics. It is not a dynamic import; esbuild records every real input
  // in the metafile, and `assertCodemodeInputs` checks that closed set.
  if (!options.allowImportDiagnosticText && /\bimport\s*\(/.test(code)) {
    throw new Error('sandbox bundle contains forbidden dynamic import');
  }

  if (
    !new RegExp(`export\\s*\\{[^}]*\\b${options.moduleName}\\b[^}]*\\}`).test(code) &&
    !new RegExp(`export\\s+class\\s+${options.moduleName}\\b`).test(code)
  ) {
    throw new Error(`sandbox bundle does not export the ${options.moduleName} entrypoint`);
  }
}

function assertCodemodeInputs(metafile) {
  const allowedPackage =
    /(?:^|\/)node_modules\/(?:@opencode\/codemode|effect|psychoscript|acorn)\//;
  const unexpected = Object.keys(metafile.inputs).filter(
    (input) => !input.endsWith('sandbox/codemode.ts') && !allowedPackage.test(input),
  );
  if (unexpected.length > 0) {
    throw new Error(`codemode bundle has unexpected inputs: ${unexpected.join(', ')}`);
  }
}

async function bundle(entry, options) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    minify: options.minify === true,
    sourcemap: false,
    external: ['cloudflare:workers'],
    metafile: true,
    logLevel: options.logLevel ?? 'warning',
    ...(options.nodePaths ? { nodePaths: options.nodePaths } : {}),
  });
  const code = result.outputFiles[0].text;
  assertReviewed(code, options);
  if (options.checkInputs) options.checkInputs(result.metafile);
  return { code, hash: sha256(code), metafile: result.metafile };
}

function singleQuoted(value) {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `'${escaped}'`;
}

function sandboxArtifact(code, hash) {
  return `// Generated by build.mjs from sandbox/entry.ts. Do not edit by hand.\n// sha256: ${hash}\nexport const SANDBOX_SHA256 = ${singleQuoted(hash)};\nexport const SANDBOX_BUNDLE =\n  ${singleQuoted(code)};\n`;
}

async function hashFile(file) {
  try {
    return sha256(await readFile(file));
  } catch {
    return null;
  }
}

async function readCodemodeMeta() {
  let meta;
  try {
    meta = JSON.parse(await readFile(codemode.meta, 'utf8'));
  } catch {
    return null;
  }
  const [entryHash, bundleHash] = await Promise.all([
    hashFile(codemode.entry),
    hashFile(codemode.output),
  ]);
  if (
    meta.package !== CODEMODE_PACKAGE ||
    meta.version !== CODEMODE_VERSION ||
    meta.effectVersion !== EFFECT_VERSION ||
    meta.entry !== 'sandbox/codemode.ts' ||
    meta.entrySha256 !== entryHash ||
    meta.bundleSha256 !== bundleHash ||
    entryHash === null ||
    bundleHash === null
  ) {
    return null;
  }
  return meta;
}

function codemodeMetaArtifact(entryHash, bundleHash) {
  return `${JSON.stringify(
    {
      package: CODEMODE_PACKAGE,
      version: CODEMODE_VERSION,
      license: 'MIT',
      source: 'https://www.npmjs.com/package/@opencode/codemode',
      effectVersion: EFFECT_VERSION,
      entry: 'sandbox/codemode.ts',
      entrySha256: entryHash,
      bundleSha256: bundleHash,
    },
    null,
    2,
  )}\n`;
}

const nodePaths = process.env.HIGHLITE_CODEMODE_NODE_PATH
  ? [process.env.HIGHLITE_CODEMODE_NODE_PATH]
  : undefined;

// 1. The unchanged model-driven sandbox.
const sandboxBuild = await bundle(sandbox.entry, { moduleName: sandbox.moduleName });
const sandboxText = sandboxArtifact(sandboxBuild.code, sandboxBuild.hash);

if (checkOnly) {
  let current = '';
  try {
    current = await readFile(sandbox.output, 'utf8');
  } catch {
    throw new Error('sandbox artifact is missing; run node build.mjs');
  }
  if (current !== sandboxText) {
    throw new Error('sandbox artifact is stale; run node build.mjs');
  }
} else {
  await writeFile(sandbox.output, sandboxText);
}

// 2. The pinned CodeMode interpreter. If the package is not installed (for
//    example, a read-only checkout running only `--check`), a previously
//    generated artifact is accepted only when its recorded dependency version
//    and source/bundle hashes match the current files.
const entryHash = await hashFile(codemode.entry);
const offlineMeta = await readCodemodeMeta();

let codemodeBuild = null;
let buildError = null;
try {
  codemodeBuild = await bundle(codemode.entry, {
    moduleName: codemode.moduleName,
    minify: true,
    allowImportDiagnosticText: true,
    checkInputs: assertCodemodeInputs,
    logLevel: 'silent',
    nodePaths,
  });
} catch (error) {
  buildError = error;
}

if (checkOnly) {
  if (codemodeBuild !== null) {
    const [currentBundle, currentMeta] = await Promise.all([
      readFile(codemode.output, 'utf8').catch(() => ''),
      readFile(codemode.meta, 'utf8').catch(() => ''),
    ]);
    if (
      currentBundle !== codemodeBuild.code ||
      currentMeta !== codemodeMetaArtifact(entryHash, codemodeBuild.hash)
    ) {
      throw new Error('codemode artifact is stale; run node build.mjs');
    }
  } else if (offlineMeta === null) {
    throw new Error(
      `codemode artifact is unavailable or stale; install ${CODEMODE_PACKAGE}@${CODEMODE_VERSION} and run node build.mjs. ${buildError?.message ?? ''}`,
    );
  }
  process.stdout.write(
    `sandbox bundle is current (${sandboxBuild.hash})\n` +
      `codemode runtime is current (${codemodeBuild?.hash ?? offlineMeta.bundleSha256})\n`,
  );
} else if (codemodeBuild !== null) {
  await writeFile(codemode.output, codemodeBuild.code);
  await writeFile(codemode.meta, codemodeMetaArtifact(entryHash, codemodeBuild.hash));
  process.stdout.write(
    `wrote ${path.relative(process.cwd(), sandbox.output)} (${sandboxBuild.hash})\n`,
  );
  process.stdout.write(
    `wrote ${path.relative(process.cwd(), codemode.output)} (${codemodeBuild.hash})\n`,
  );
} else if (offlineMeta !== null) {
  process.stdout.write(
    `reused verified ${path.relative(process.cwd(), codemode.output)} (${offlineMeta.bundleSha256}); ` +
      `install ${CODEMODE_PACKAGE}@${CODEMODE_VERSION} to rebuild\n`,
  );
} else {
  throw new Error(
    `cannot build ${CODEMODE_PACKAGE}@${CODEMODE_VERSION}; install dependencies or set ` +
      `HIGHLITE_CODEMODE_NODE_PATH. ${buildError?.message ?? ''}`,
  );
}
