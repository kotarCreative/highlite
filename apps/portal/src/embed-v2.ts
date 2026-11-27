import { createHighlite } from '@highlite/sdk';
import { createEmbedCompilerProcessor } from './lib/embed-compiler';
import { createEmbedCompileStatusStore } from './lib/embed-compile-status';
import { EMBED_COMPILER_WASM_PATH, isSupportedPortalOrigin } from './lib/embed';
import { mountEmbedReviewUi } from './lib/embed-review';
import {
  currentEmbedScript,
  fetchEmbedConfig,
  readEmbedPortalOrigin,
  startEmbedRuntime,
  warnEmbed,
} from './lib/embed-runtime';

function start(): void {
  if (typeof isSecureContext === 'boolean' && !isSecureContext) {
    warnEmbed('Capture requires HTTPS or a loopback development origin.');
    return;
  }

  const script = currentEmbedScript();
  if (!script) {
    warnEmbed('Embed script tag could not be identified.');
    return;
  }

  const portalOrigin = readEmbedPortalOrigin(script);
  if (!portalOrigin || !isSupportedPortalOrigin(portalOrigin)) {
    warnEmbed('Embed script source must use HTTPS or a loopback development origin.');
    return;
  }

  // The compiler status starts idle. The Blob worker and the fixed public wasm
  // asset are not touched until the SDK calls the processor after capture stops.
  const compileStatus = createEmbedCompileStatusStore();
  const processor = createEmbedCompilerProcessor({
    wasmUrl: new URL(EMBED_COMPILER_WASM_PATH, portalOrigin).href,
    report: (status) => compileStatus.set(status),
  });

  // The shared runtime claim suppresses duplicate v1/v2 starts; this promise
  // never rejects, and a failed boot releases the claim for a reinserted script.
  void startEmbedRuntime({
    script,
    deps: {
      fetchConfig: fetchEmbedConfig,
      createCapture: (options) => createHighlite(options),
      processor,
      warn: warnEmbed,
    },
    onController: (controller) => mountEmbedReviewUi(controller, { compileStatus }),
  });
}

start();
