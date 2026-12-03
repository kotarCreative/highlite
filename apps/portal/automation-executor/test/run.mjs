/**
 * Local proof runner.
 *
 * Bundles the TypeScript tests with esbuild so Node can execute the same source
 * the Worker uses, then runs `node --test`. This does not start a Worker or
 * contact the network; broker tests replace `globalThis.fetch`.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const outdir = await mkdtemp(path.join(tmpdir(), 'highlite-automation-executor-'));

try {
  await build({
    entryPoints: [path.join(directory, 'protocol.test.ts'), path.join(directory, 'broker.test.ts')],
    bundle: true,
    write: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outdir,
    outExtension: { '.js': '.mjs' },
    sourcemap: false,
  });

  const child = spawn(
    process.execPath,
    ['--test', path.join(outdir, 'protocol.test.mjs'), path.join(outdir, 'broker.test.mjs')],
    { stdio: 'inherit' },
  );
  const exitCode = await new Promise((resolve) => child.on('exit', resolve));
  process.exitCode = typeof exitCode === 'number' ? exitCode : 1;
} finally {
  await rm(outdir, { recursive: true, force: true });
}
