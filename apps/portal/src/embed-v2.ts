import { createHighlite } from '@highlite/sdk';
import { WORKFLOW_DISCLOSURE_HEADER_VALUE } from '../convex/automations/workflowDisclosure';
import { isSupportedPortalOrigin } from './lib/embed';
import { mountEmbedSetupError } from './lib/embed-setup-error';
import { readRequiredEmbedUploadConfig } from './lib/embed-upload';
import { mountEmbedUploadUi } from './lib/embed-upload-status';
import {
  currentEmbedScript,
  fetchEmbedConfig,
  readEmbedPortalOrigin,
  startEmbedRuntime,
  warnEmbed,
} from './lib/embed-runtime';
import { installHostVars } from './lib/host-vars';

const MISSING_UPLOAD_MESSAGE =
  'Capture upload is not configured. The install snippet must include data-highlite-upload-endpoint and its site upload token.';

const INVALID_UPLOAD_MESSAGE =
  'Capture upload settings are invalid. Copy the current install snippet from the portal without editing its upload endpoint or token.';

const RELAY_NOT_SUPPORTED_MESSAGE =
  'This embed uses raw capture upload, not relay delivery. Remove the relay attributes and configure data-highlite-upload-endpoint and data-highlite-upload-token.';

const FINISH_LABEL = 'Stop & upload';
const UPLOAD_DISCLOSURE =
  "Stop & upload sends the recording to this site's private storage, where your team can review it. If automation is on, what you did and selected screenshots may be shared with AI and connected tools, which can create issues and keep that content. Raw audio and video aren't shared with them. Discard sends nothing.";

function failSetup(message: string): void {
  warnEmbed(message);
  mountEmbedSetupError(message);
}

function start(): void {
  if (typeof isSecureContext === 'boolean' && !isSecureContext) {
    failSetup('Capture requires HTTPS or a loopback development origin.');
    return;
  }

  const script = currentEmbedScript();
  if (!script) {
    failSetup('Embed script tag could not be identified.');
    return;
  }

  const portalOrigin = readEmbedPortalOrigin(script);
  if (!portalOrigin || !isSupportedPortalOrigin(portalOrigin)) {
    failSetup('Embed script source must use HTTPS or a loopback development origin.');
    return;
  }

  // Raw source upload is the only recording path for the portal-served v2 embed.
  // Validate the complete pair before fetching config or starting a capture. Any
  // relay attributes are rejected rather than treated as an alternative path.
  const uploadConfig = readRequiredEmbedUploadConfig(script);
  if (uploadConfig.status === 'relay-configured') {
    failSetup(RELAY_NOT_SUPPORTED_MESSAGE);
    return;
  }
  if (uploadConfig.status === 'missing') {
    failSetup(MISSING_UPLOAD_MESSAGE);
    return;
  }
  if (uploadConfig.status === 'invalid') {
    failSetup(INVALID_UPLOAD_MESSAGE);
    return;
  }
  const uploadSetup = uploadConfig.upload;

  // Install the label API synchronously, before any recording UI exists. A
  // host that already owns window.highlite keeps it; the embed still captures,
  // but session labels are simply unavailable.
  const hostVars = installHostVars();
  if (hostVars.status === 'conflict') {
    warnEmbed(
      'window.highlite is already defined by the host page, so session labels are unavailable.',
    );
  }
  const sessionMetadata = hostVars.status === 'conflict' ? () => ({}) : hostVars.snapshot;

  void startEmbedRuntime({
    script,
    deps: {
      fetchConfig: fetchEmbedConfig,
      createCapture: (options) =>
        createHighlite({
          ...options,
          startOnLaunch: true,
          uiCopy: {
            stopLabel: FINISH_LABEL,
            disclosure: `Highlite records this tab${
              options.capture?.microphone ? ' and microphone audio' : ''
            }. ${UPLOAD_DISCLOSURE}`,
          },
        }),
      warn: warnEmbed,
    },
    onController: (controller) => {
      mountEmbedUploadUi(controller, {
        endpoint: uploadSetup.endpoint,
        token: uploadSetup.token,
        workflowDisclosureHeader: WORKFLOW_DISCLOSURE_HEADER_VALUE,
        getSessionMetadata: sessionMetadata,
      });
    },
  });
}

start();
