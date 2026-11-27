import { build, context } from 'esbuild';
import { mkdir } from 'node:fs/promises';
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

const v1 = embedOptions('src/embed.ts', resolve(embedDirectory, 'v1.js'));
const v2 = embedOptions('src/embed-v2.ts', resolve(embedDirectory, 'v2.js'));

await mkdir(embedDirectory, { recursive: true });

if (watch) {
  const v1Context = await context(v1);
  const v2Context = await context(v2);
  await Promise.all([v1Context.watch(), v2Context.watch()]);
  console.log('Watching src/embed.ts and src/embed-v2.ts for the browser embed bundles...');
} else {
  await Promise.all([build(v1), build(v2)]);
}

if (!skipWasm) {
  try {
    await buildEmbedWasm({ allowMissing: dev || watch });
  } catch (error) {
    console.error(`\n[embed] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
