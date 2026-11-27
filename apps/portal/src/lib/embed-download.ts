import type { HighliteController } from '@highlite/sdk';

export interface EmbedDownloadUi {
  show(): void;
  destroy(): void;
}

/**
 * The legacy v1 runtime has no compiler and no review step: it exports the raw
 * SDK ZIP. The SDK intentionally does not ship a ZIP button in its floating
 * toolbar, so mount a small, isolated download control that appears once a
 * bundle is ready and calls the SDK's own `export()` (which includes `embed`
 * context).
 */
export function mountEmbedDownloadUi(
  controller: Pick<HighliteController, 'export' | 'on' | 'off'>,
  doc: Document = document,
): EmbedDownloadUi {
  const host = doc.createElement('div');
  host.setAttribute('data-highlite-embed-download', '');
  host.style.position = 'fixed';
  host.style.left = '20px';
  host.style.bottom = '20px';
  host.style.zIndex = '2147483001';
  host.style.pointerEvents = 'none';
  host.hidden = true;

  const shadow = host.attachShadow({ mode: 'open' });
  const panel = doc.createElement('div');
  panel.style.display = 'grid';
  panel.style.gap = '6px';
  panel.style.justifyItems = 'start';
  panel.style.pointerEvents = 'none';
  panel.style.fontFamily =
    'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.style.maxWidth = '280px';
  status.style.borderRadius = '8px';
  status.style.background = 'rgba(48, 35, 45, 0.94)';
  status.style.color = '#fffdf5';
  status.style.padding = '8px 10px';
  status.style.fontSize = '12px';
  status.style.lineHeight = '1.4';
  status.style.boxShadow = '0 8px 24px rgba(20, 10, 16, 0.25)';
  status.style.pointerEvents = 'auto';
  status.hidden = true;

  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Download capture';
  button.setAttribute('aria-label', 'Download Highlite capture as a ZIP file');
  button.style.border = '0';
  button.style.borderRadius = '8px';
  button.style.background = '#a92261';
  button.style.color = '#fffdf5';
  button.style.padding = '10px 14px';
  button.style.fontSize = '13px';
  button.style.fontWeight = '650';
  button.style.cursor = 'pointer';
  button.style.boxShadow = '0 8px 24px rgba(20, 10, 16, 0.3)';
  button.style.pointerEvents = 'auto';

  // The SDK's `export()` triggers a download from an async callback, which some
  // browsers block because the original click's user activation has expired.
  // Preparing the Blob and exposing a real link keeps the save action a direct
  // user gesture and avoids claiming a download that may never happen.
  const saveLink = doc.createElement('a');
  saveLink.textContent = 'Save ZIP';
  saveLink.download = 'highlite-session.zip';
  saveLink.hidden = true;
  saveLink.style.display = 'none';
  saveLink.style.borderRadius = '8px';
  saveLink.style.background = '#a92261';
  saveLink.style.color = '#fffdf5';
  saveLink.style.padding = '10px 14px';
  saveLink.style.fontSize = '13px';
  saveLink.style.fontWeight = '650';
  saveLink.style.textDecoration = 'none';
  saveLink.style.boxShadow = '0 8px 24px rgba(20, 10, 16, 0.3)';
  saveLink.style.pointerEvents = 'auto';

  let downloadUrl: string | null = null;
  let prepareGeneration = 0;

  const clearSaveLink = (): void => {
    if (downloadUrl !== null) {
      URL.revokeObjectURL(downloadUrl);
      downloadUrl = null;
    }
    saveLink.removeAttribute('href');
    saveLink.hidden = true;
    saveLink.style.display = 'none';
  };

  /** Invalidate any in-flight ZIP build so it cannot surface a stale save link. */
  const invalidatePreparedSave = (): void => {
    prepareGeneration += 1;
    clearSaveLink();
  };

  const setStatus = (text: string): void => {
    status.textContent = text;
    status.hidden = !text;
  };

  const setButton = (label: string, ariaLabel: string): void => {
    button.textContent = label;
    button.setAttribute('aria-label', ariaLabel);
  };

  const onClick = (): void => {
    if (button.disabled) return;
    const generation = (prepareGeneration += 1);
    clearSaveLink();
    button.disabled = true;
    setButton('Preparing download…', 'Prepare the Highlite ZIP for saving');
    setStatus('Building the ZIP on this device. Nothing is uploaded.');

    void controller
      .export({ download: false })
      .then((blob) => {
        if (generation !== prepareGeneration) return;
        downloadUrl = URL.createObjectURL(blob);
        saveLink.href = downloadUrl;
        saveLink.hidden = false;
        saveLink.style.display = 'inline-block';
        setButton('Prepare again', 'Prepare the Highlite ZIP again');
        setStatus('ZIP ready. Save it to keep the capture on this device.');
      })
      .catch(() => {
        if (generation !== prepareGeneration) return;
        setButton('Try again', 'Try preparing the Highlite ZIP again');
        setStatus('The ZIP could not be prepared. Try again.');
      })
      .finally(() => {
        if (generation === prepareGeneration) button.disabled = false;
      });
  };

  const onComplete = (): void => {
    invalidatePreparedSave();
    host.hidden = false;
    button.disabled = false;
    setButton('Download capture', 'Download Highlite capture as a ZIP file');
    setStatus('Capture ready. Download the ZIP to keep it.');
  };

  const onRecordingStarted = (): void => {
    // Do not offer a previous session's ZIP while a new capture is running.
    invalidatePreparedSave();
    host.hidden = true;
    button.disabled = false;
    setButton('Download capture', 'Download Highlite capture as a ZIP file');
    setStatus('');
  };

  button.addEventListener('click', onClick);
  controller.on('recording-started', onRecordingStarted);
  controller.on('processing-complete', onComplete);
  panel.append(status, button, saveLink);
  shadow.append(panel);
  (doc.body ?? doc.documentElement).append(host);

  return {
    show: onComplete,
    destroy: () => {
      invalidatePreparedSave();
      button.removeEventListener('click', onClick);
      controller.off('recording-started', onRecordingStarted);
      controller.off('processing-complete', onComplete);
      host.remove();
    },
  };
}
