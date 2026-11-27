import { createHighlite } from '@highlite/sdk';
import { mountEmbedDownloadUi } from './lib/embed-download';
import {
  currentEmbedScript,
  fetchEmbedConfig,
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

  // The shared runtime claim suppresses duplicate v1/v2 starts; this promise
  // never rejects, and a failed boot releases the claim for a reinserted script.
  void startEmbedRuntime({
    script,
    deps: {
      fetchConfig: fetchEmbedConfig,
      createCapture: (options) => createHighlite(options),
      warn: warnEmbed,
    },
    onController: (controller) => mountEmbedDownloadUi(controller),
  });
}

start();
