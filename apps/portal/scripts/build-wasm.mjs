import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptRoot = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptRoot, '..');
const workspaceRoot = resolve(appRoot, '../..');
const target = 'wasm32-unknown-unknown';
const publicWasmPath = resolve(appRoot, 'public/embed/compiler-v2.wasm');
const cargo = process.env.CARGO?.trim() || 'cargo';

function missingTargetHelp() {
  return [
    'The wasm32-unknown-unknown Rust target is not installed for the selected toolchain.',
    'Install it for the current user (no sudo):',
    '  rustup target add wasm32-unknown-unknown',
    'If you use a system or alternative toolchain, set CARGO/RUSTC to one that',
    'provides wasm32 std (the target must be in its sysroot). CARGO, RUSTC, and',
    'RUSTFLAGS are inherited from your environment.',
    'To build only the JS bundles, set HIGHLITE_ALLOW_MISSING_WASM=1 or pass --skip-wasm.',
  ].join('\n');
}

function cargoFailure(error, args) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr : '';
  const stdout = typeof error?.stdout === 'string' ? error.stdout : '';
  const detail = stderr.trim() || stdout.trim() || error?.message || 'Unknown cargo failure.';
  const text = `${stderr}\n${stdout}\n${detail}`;
  const missingTarget =
    /can't find crate for `std`/.test(text) ||
    (/wasm32-unknown-unknown/.test(text) &&
      /(not installed|target may not be installed|E0463|no such file or directory)/i.test(text));
  const tail = detail.length > 2000 ? detail.slice(-2000) : detail;
  const wrapped = new Error(
    missingTarget
      ? `${missingTargetHelp()}\n\ncargo ${args.join(' ')} failed (tail):\n${tail}`
      : `cargo ${args.join(' ')} failed:\n${tail}`,
  );
  wrapped.cause = error;
  wrapped.missingTarget = missingTarget;
  return wrapped;
}

function runCargo(args) {
  try {
    return execFileSync(cargo, args, {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      env: process.env,
    });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(
        `The cargo executable was not found (${cargo}). Set CARGO to a cargo binary, or pass --skip-wasm to build only the JS bundles.`,
      );
    }
    throw cargoFailure(error, args);
  }
}

function findWorkspaceWasmCrate() {
  const requested = process.env.HIGHLITE_WASM_PACKAGE?.trim();
  const metadata = JSON.parse(runCargo(['metadata', '--no-deps', '--format-version', '1']));
  const candidates = [];
  for (const pkg of metadata.packages ?? []) {
    for (const targetSpec of pkg.targets ?? []) {
      const crateTypes = targetSpec.crate_types ?? [];
      if (crateTypes.includes('cdylib')) {
        candidates.push({ pkg, targetSpec });
      }
    }
  }

  if (requested) {
    const match = candidates.find((candidate) => candidate.pkg.name === requested);
    if (!match) {
      throw new Error(
        `HIGHLITE_WASM_PACKAGE=${requested} does not name a workspace crate that builds a cdylib. Available wasm-capable crates: ${
          candidates.map((candidate) => candidate.pkg.name).join(', ') || 'none'
        }`,
      );
    }
    return match;
  }

  if (candidates.length === 0) {
    throw new Error(
      [
        'No workspace crate produces a wasm cdylib for the v2 embed compiler.',
        'The embed compiler crate is expected to expose the highlite_input/highlite_aux/',
        'highlite_run/highlite_output_* C ABI and declare crate-type = ["cdylib"].',
        'Add that crate, or set HIGHLITE_WASM_PACKAGE to its package name.',
      ].join('\n'),
    );
  }

  const preferred =
    candidates.find((candidate) => candidate.pkg.name === 'highlite-compiler-wasm') ??
    candidates.find(
      (candidate) => /wasm/i.test(candidate.pkg.name) && /compiler|embed/i.test(candidate.pkg.name),
    ) ??
    candidates.find((candidate) => /wasm/i.test(candidate.pkg.name));
  if (preferred) return preferred;

  if (candidates.length === 1) return candidates[0];
  throw new Error(
    `Several workspace crates build a cdylib: ${candidates
      .map((candidate) => candidate.pkg.name)
      .join(', ')}. Set HIGHLITE_WASM_PACKAGE to choose the embed compiler.`,
  );
}

function findWasmArtifact(output, selected) {
  let artifact;
  for (const line of output.split('\n')) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      continue;
    }
    if (message?.reason !== 'compiler-artifact') continue;
    if (message.package_id !== selected.pkg.id) continue;
    for (const filename of message.filenames ?? []) {
      if (typeof filename === 'string' && filename.endsWith('.wasm')) artifact = filename;
    }
  }
  if (artifact && existsSync(artifact)) return artifact;

  const guessed = resolve(
    workspaceRoot,
    'target',
    target,
    'release',
    `${selected.targetSpec.name.replaceAll('-', '_')}.wasm`,
  );
  return existsSync(guessed) ? guessed : null;
}

function assertWasmBinary(path) {
  const bytes = readFileSync(path);
  if (bytes.byteLength < 8) {
    throw new Error(`The compiled wasm binary at ${path} is empty or truncated.`);
  }
  if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw new Error(`The compiled artifact at ${path} is not a WebAssembly binary.`);
  }
}

/**
 * Build the canonical Rust compiler as a browser wasm module and copy it to the
 * fixed public path served by Cloudflare/Vite. The caller's CARGO, RUSTC, and
 * RUSTFLAGS environment settings are inherited so a local target can be chosen
 * without sudo.
 */
export async function buildEmbedWasm({ allowMissing = false } = {}) {
  const allow = allowMissing || process.env.HIGHLITE_ALLOW_MISSING_WASM === '1';
  let selected;
  try {
    selected = findWorkspaceWasmCrate();
  } catch (error) {
    if (allow) {
      console.warn(`[embed] Skipping compiler wasm build: ${error.message}`);
      return null;
    }
    throw error;
  }

  let output;
  try {
    output = runCargo([
      'build',
      '--package',
      selected.pkg.name,
      '--release',
      '--target',
      target,
      '--message-format=json-render-diagnostics',
    ]);
  } catch (error) {
    if (allow && error.missingTarget) {
      console.warn(`[embed] Skipping compiler wasm build.\n${missingTargetHelp()}`);
      return null;
    }
    throw error;
  }

  const artifact = findWasmArtifact(output, selected);
  if (!artifact) {
    throw new Error(
      `cargo built ${selected.pkg.name} but no .wasm artifact was found. Check that the crate declares crate-type = ["cdylib"].`,
    );
  }
  assertWasmBinary(artifact);
  mkdirSync(dirname(publicWasmPath), { recursive: true });
  copyFileSync(artifact, publicWasmPath);
  console.log(`[embed] Wrote ${publicWasmPath} from ${selected.pkg.name} (${target}, release).`);
  return publicWasmPath;
}

export { publicWasmPath };
