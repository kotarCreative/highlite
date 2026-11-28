import { createHighlite } from '@highlite/sdk';
import { createEmbedCompilerProcessor } from './lib/embed-compiler';
import { createEmbedCompileStatusStore } from './lib/embed-compile-status';
import { EMBED_COMPILER_WASM_PATH, isSupportedPortalOrigin } from './lib/embed';
import { createRelayDelivery, readEmbedRelayConfig } from './lib/embed-relay';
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

  // Relay delivery is opt-in for v2 only. No attributes keeps the default local
  // download path; a malformed pair stops initialization before any config
  // fetch or capture so a broken relay can never silently fall back or expose
  // the configured values in a warning.
  const relayConfig = readEmbedRelayConfig(script);
  if (relayConfig.status === 'invalid') {
    warnEmbed('Embed relay configuration is invalid; capture was not started.');
    return;
  }
  const relaySetup = relayConfig.status === 'configured' ? relayConfig : undefined;

  // The compiler status starts idle. The Blob worker and the fixed public wasm
  // asset are not touched until the SDK calls the processor after capture stops.
  const compileStatus = createEmbedCompileStatusStore();
  const processor = createEmbedCompilerProcessor({
    wasmUrl: new URL(EMBED_COMPILER_WASM_PATH, portalOrigin).href,
    report: (status) => compileStatus.set(status),
  });

  // The shared runtime claim suppresses duplicate starts; this promise never
  // rejects, and a failed boot releases the claim for a reinserted script.
  void startEmbedRuntime({
    script,
    deps: {
      fetchConfig: fetchEmbedConfig,
      createCapture: (options) => createHighlite(options),
      processor,
      ...(relaySetup ? { relay: relaySetup.relay } : {}),
      warn: warnEmbed,
    },
    onController: (controller) => {
      // Review may only request a capture upload; relay read links and
      // credentials stay inside this runtime and are never handed to the UI.
      const delivery = relaySetup ? createRelayDelivery(controller) : undefined;
      const reviewOptions = delivery ? { compileStatus, delivery } : { compileStatus };
      mountEmbedReviewUi(controller, reviewOptions);
    },
  });
}

start();
