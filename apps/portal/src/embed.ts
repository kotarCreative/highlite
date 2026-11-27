import { createHighlite } from '@highlite/sdk';
import {
  bootstrapEmbed,
  currentEmbedScript,
  fetchEmbedConfig,
  mountEmbedDownloadUi,
  warnEmbed,
} from './lib/embed-runtime';

const RUNTIME_FLAG = '__highliteEmbedRuntimeStarted__';

type EmbedGlobal = typeof globalThis & {
  [RUNTIME_FLAG]?: boolean;
};

async function start(): Promise<void> {
  if (typeof isSecureContext === 'boolean' && !isSecureContext) {
    warnEmbed('Capture requires HTTPS or a loopback development origin.');
    return;
  }

  const script = currentEmbedScript();
  if (!script) {
    warnEmbed('Embed script tag could not be identified.');
    return;
  }

  const controller = await bootstrapEmbed(script, {
    fetchConfig: fetchEmbedConfig,
    createCapture: (options) => createHighlite(options),
    warn: warnEmbed,
  });

  if (controller) mountEmbedDownloadUi(controller);
}

const runtimeGlobal = globalThis as EmbedGlobal;
if (!runtimeGlobal[RUNTIME_FLAG]) {
  runtimeGlobal[RUNTIME_FLAG] = true;
  void start();
}
