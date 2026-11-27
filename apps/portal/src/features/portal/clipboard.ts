export interface ClipboardWriter {
  writeText(value: string): Promise<void>;
}

export interface ClipboardEnvironment {
  clipboard?: ClipboardWriter | null;
  document?: Document | null;
}

function copyWithTextarea(value: string, doc: Document): void {
  const textarea = doc.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.tabIndex = -1;
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.opacity = '0';
  (doc.body ?? doc.documentElement).append(textarea);

  try {
    textarea.select();
    textarea.setSelectionRange?.(0, value.length);
    const copied = typeof doc.execCommand === 'function' && doc.execCommand('copy');
    if (!copied) {
      throw new Error('Clipboard write was rejected.');
    }
  } finally {
    textarea.remove();
  }
}

/**
 * Copy text with a selection fallback. `navigator.clipboard.writeText` can
 * reject (permission denial, insecure context, or lost focus), so a rejection
 * must retry the legacy path instead of being reported as a hard failure.
 */
export async function writeClipboardText(
  value: string,
  environment: ClipboardEnvironment = {},
): Promise<void> {
  const clipboard =
    environment.clipboard ?? (typeof navigator === 'undefined' ? undefined : navigator.clipboard);

  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(value);
      return;
    } catch {
      // Fall through to the selection-based copy.
    }
  }

  const doc = environment.document ?? (typeof document === 'undefined' ? undefined : document);
  if (!doc) {
    throw new Error('Clipboard is unavailable.');
  }

  copyWithTextarea(value, doc);
}
