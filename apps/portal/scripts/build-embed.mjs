import { build, context } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = resolve(appRoot, '../..');
const outfile = resolve(appRoot, 'public/embed/v1.js');
const watch = process.argv.includes('--watch');

const options = {
  entryPoints: [resolve(appRoot, 'src/embed.ts')],
  outfile,
  bundle: true,
  format: 'iife',
  globalName: 'Highlite',
  platform: 'browser',
  target: 'es2022',
  sourcemap: true,
  logLevel: 'info',
  alias: {
    '@highlite/core': resolve(workspaceRoot, 'packages/core/src/index.ts'),
    '@highlite/sdk': resolve(workspaceRoot, 'packages/sdk/src/index.ts'),
  },
};

await mkdir(dirname(outfile), { recursive: true });

if (watch) {
  const buildContext = await context(options);
  await buildContext.watch();
  console.log('Watching src/embed.ts for the browser embed bundle...');
} else {
  await build(options);
}
