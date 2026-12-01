/**
 * Visible host-page setup failure for the portal v2 embed. The required raw
 * upload configuration is validated before any capture starts, so a missing or
 * malformed pair must be obvious to the page owner instead of a console warning.
 */
export const EMBED_SETUP_ERROR_ATTRIBUTE = 'data-highlite-embed-setup-error';

const SETUP_ERROR_STYLES = `
:host {
  all: initial;
  display: block;
  position: fixed;
  inset: auto 16px 16px 16px;
  z-index: 2147483003;
  color-scheme: light dark;
  font: 15px/1.45 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #30232d;
}
@media (min-width: 720px) {
  :host { inset: auto auto 20px 20px; width: min(440px, calc(100vw - 40px)); }
}
.panel {
  padding: 16px 18px;
  border: 1px solid #b4232d;
  border-radius: 14px;
  background: #fffdf5;
  box-shadow: 0 18px 50px rgba(32, 22, 28, 0.28);
}
:host([hidden]) { display: none !important; }
h2 {
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
}
p { margin: 0; color: #6b5963; font-size: 13px; line-height: 1.5; }
@media (prefers-color-scheme: dark) {
  :host { color: #f7efe8; }
  .panel { background: #1b1519; border-color: #ff7b81; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.62); }
  p { color: #c4b2bc; }
}
`;

export function mountEmbedSetupError(
  message: string,
  doc: Document = document,
): HTMLElement | null {
  const mount = doc.body ?? doc.documentElement;
  if (!mount) return null;

  const existing = doc.querySelector<HTMLElement>(`[${EMBED_SETUP_ERROR_ATTRIBUTE}]`);
  const host =
    existing ??
    (() => {
      const element = doc.createElement('div');
      element.setAttribute(EMBED_SETUP_ERROR_ATTRIBUTE, '');
      const shadow = element.attachShadow({ mode: 'open' });
      const style = doc.createElement('style');
      style.textContent = SETUP_ERROR_STYLES;
      shadow.append(style);
      mount.append(element);
      return element;
    })();

  const shadow = host.shadowRoot;
  if (!shadow) return host;
  let panel = shadow.querySelector<HTMLElement>('.panel');
  if (!panel) {
    panel = doc.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'alert');
    const title = doc.createElement('h2');
    title.textContent = 'Highlite could not start';
    const detail = doc.createElement('p');
    detail.className = 'detail';
    panel.append(title, detail);
    shadow.append(panel);
  }
  const detail = panel.querySelector<HTMLElement>('.detail');
  if (detail) detail.textContent = message;
  host.hidden = false;
  return host;
}
