import { build, context } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEmbedWasm } from './build-wasm.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = resolve(appRoot, '../..');
const embedDirectory = resolve(appRoot, 'public/embed');
const watch = process.argv.includes('--watch');
const dev = process.argv.includes('--dev');
const skipWasm = process.argv.includes('--skip-wasm');

const alias = {
  '@highlite/core': resolve(workspaceRoot, 'packages/core/src/index.ts'),
  '@highlite/sdk': resolve(workspaceRoot, 'packages/sdk/src/index.ts'),
};

function embedOptions(entry, outfile) {
  return {
    entryPoints: [resolve(appRoot, entry)],
    outfile,
    bundle: true,
    format: 'iife',
    globalName: 'Highlite',
    platform: 'browser',
    target: 'es2022',
    sourcemap: true,
    logLevel: 'info',
    alias,
  };
}

const v2 = embedOptions('src/embed-v2.ts', resolve(embedDirectory, 'v2.js'));

await mkdir(embedDirectory, { recursive: true });

// The v1 runtime no longer exists. Remove only its exact ignored build outputs
// so a dirty local checkout cannot keep serving stale assets after this change.
await Promise.all(
  [
    resolve(embedDirectory, 'v1.js'),
    resolve(embedDirectory, 'v1.js.map'),
    resolve(appRoot, 'dist/client/embed/v1.js'),
    resolve(appRoot, 'dist/client/embed/v1.js.map'),
  ].map((path) => rm(path, { force: true })),
);

if (watch) {
  const v2Context = await context(v2);
  await v2Context.watch();
  console.log('Watching src/embed-v2.ts for the browser embed bundle...');
} else {
  await build(v2);
}

if (!skipWasm) {
  try {
    await buildEmbedWasm({
      allowMissing: dev || watch || process.env.HIGHLITE_ALLOW_MISSING_WASM === '1',
    });
  } catch (error) {
    console.error(`\n[embed] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
