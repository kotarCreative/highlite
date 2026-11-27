import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HighliteController } from '@highlite/sdk';
import { mountEmbedDownloadUi } from './embed-download';

type Handler = (payload?: unknown) => void;

interface FakeShadowRoot {
  children: FakeElement[];
  append(...nodes: FakeElement[]): void;
}

interface FakeElement {
  tagName: string;
  attributes: Map<string, string>;
  children: FakeElement[];
  style: Record<string, string>;
  hidden: boolean;
  disabled: boolean;
  textContent: string;
  href: string;
  download: string;
  clicks: number;
  parent: FakeElement | null;
  shadowRoot: FakeShadowRoot | null;
  listeners: Map<string, Set<Handler>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: FakeElement[]): void;
  remove(): void;
  addEventListener(type: string, handler: Handler): void;
  removeEventListener(type: string, handler: Handler): void;
  attachShadow(init: { mode: 'open' | 'closed' }): FakeShadowRoot;
  click(): void;
  fire(type: string): void;
}

function createFakeElement(tagName: string): FakeElement {
  const element: FakeElement = {
    tagName,
    attributes: new Map(),
    children: [],
    style: {},
    hidden: false,
    disabled: false,
    textContent: '',
    href: '',
    download: '',
    clicks: 0,
    parent: null,
    shadowRoot: null,
    listeners: new Map(),
    setAttribute(name, value) {
      element.attributes.set(name, value);
      if (name === 'href') element.href = value;
    },
    getAttribute(name) {
      return element.attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      element.attributes.delete(name);
      if (name === 'href') element.href = '';
    },
    append(...nodes) {
      for (const node of nodes) {
        node.parent = element;
        element.children.push(node);
      }
    },
    remove() {
      if (element.parent) {
        element.parent.children = element.parent.children.filter((child) => child !== element);
        element.parent = null;
      }
    },
    addEventListener(type, handler) {
      const handlers = element.listeners.get(type) ?? new Set<Handler>();
      handlers.add(handler);
      element.listeners.set(type, handlers);
    },
    removeEventListener(type, handler) {
      element.listeners.get(type)?.delete(handler);
    },
    attachShadow() {
      const shadow: FakeShadowRoot = {
        children: [],
        append(...nodes) {
          for (const node of nodes) {
            node.parent = null;
            shadow.children.push(node);
          }
        },
      };
      element.shadowRoot = shadow;
      return shadow;
    },
    click() {
      element.clicks += 1;
    },
    fire(type) {
      for (const handler of element.listeners.get(type) ?? []) handler();
    },
  };

  return element;
}

function createFakeDocument(): { doc: Document; body: FakeElement } {
  const body = createFakeElement('body');
  const doc = {
    body,
    documentElement: body,
    createElement(tag: string) {
      return createFakeElement(tag);
    },
  } as unknown as Document;

  return { doc, body };
}

function elementsUnder(root: FakeShadowRoot | null): FakeElement[] {
  const elements: FakeElement[] = [];
  const visit = (element: FakeElement): void => {
    elements.push(element);
    for (const child of element.children) visit(child);
    if (element.shadowRoot) {
      for (const child of element.shadowRoot.children) visit(child);
    }
  };

  for (const child of root?.children ?? []) visit(child);
  return elements;
}

function findElement(
  root: FakeShadowRoot | null,
  tagName: string,
  predicate: (element: FakeElement) => boolean = () => true,
): FakeElement {
  const element = elementsUnder(root).find(
    (candidate) => candidate.tagName === tagName && predicate(candidate),
  );
  if (!element) throw new Error(`Expected a <${tagName}> in the download UI.`);
  return element;
}

function stubObjectUrls() {
  let next = 0;
  const created: Array<{ url: string; blob: Blob }> = [];
  const revoked: string[] = [];
  const createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:download-${(next += 1)}`;
    created.push({ url, blob });
    return url;
  });
  const revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });

  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  return { created, revoked };
}

function createFakeController() {
  const listeners = new Map<string, Set<Handler>>();
  const pendingExports: Array<{
    options?: { download?: boolean };
    resolve: (blob: Blob) => void;
    reject: (error: unknown) => void;
  }> = [];

  const controller = {
    export: vi.fn(
      (options?: { download?: boolean }) =>
        new Promise<Blob>((resolve, reject) => {
          pendingExports.push({ options, resolve, reject });
        }),
    ),
    on(event: string, handler: Handler) {
      const handlers = listeners.get(event) ?? new Set<Handler>();
      handlers.add(handler);
      listeners.set(event, handlers);
      return controller;
    },
    off(event: string, handler: Handler) {
      listeners.get(event)?.delete(handler);
      return controller;
    },
  };

  return {
    controller: controller as unknown as Pick<HighliteController, 'export' | 'on' | 'off'>,
    exportMock: controller.export,
    pendingExports,
    emit(event: string) {
      for (const handler of listeners.get(event) ?? []) handler();
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('mountEmbedDownloadUi', () => {
  it('keeps the legacy raw filename and waits for the user before exposing the link', async () => {
    const urls = stubObjectUrls();
    const fake = createFakeController();
    const { doc, body } = createFakeDocument();
    const ui = mountEmbedDownloadUi(fake.controller, doc);
    const host = body.children[0]!;

    expect(host.hidden).toBe(true);
    expect(fake.exportMock).not.toHaveBeenCalled();

    fake.emit('processing-complete');
    const button = findElement(host.shadowRoot, 'button');
    const status = findElement(
      host.shadowRoot,
      'div',
      (element) => element.getAttribute('role') === 'status',
    );
    const saveLink = findElement(host.shadowRoot, 'a');

    expect(host.hidden).toBe(false);
    expect(status.textContent).toBe('Capture ready. Download the ZIP to keep it.');
    expect(status.textContent).not.toMatch(/compiled/i);
    expect(button.textContent).toBe('Download capture');
    expect(saveLink.download).toBe('highlite-session.zip');
    expect(saveLink.hidden).toBe(true);
    expect(saveLink.href).toBe('');
    expect(saveLink.clicks).toBe(0);

    button.fire('click');
    expect(fake.exportMock).toHaveBeenCalledWith({ download: false });
    expect(button.disabled).toBe(true);
    expect(saveLink.hidden).toBe(true);

    fake.pendingExports[0]!.resolve(new Blob(['raw zip']));
    await flushPromises();

    expect(urls.created).toHaveLength(1);
    expect(saveLink.href).toBe(urls.created[0]!.url);
    expect(saveLink.hidden).toBe(false);
    expect(saveLink.download).toBe('highlite-session.zip');
    expect(saveLink.clicks).toBe(0);
    expect(button.textContent).toBe('Prepare again');
    expect(status.textContent).toContain('ZIP ready');
    expect(status.textContent).not.toMatch(/compiled/i);

    ui.destroy();
    expect(urls.revoked).toEqual([urls.created[0]!.url]);
    expect(host.parent).toBeNull();
  });

  it('clears a prepared save link when a new capture starts', async () => {
    const urls = stubObjectUrls();
    const fake = createFakeController();
    const { doc, body } = createFakeDocument();
    mountEmbedDownloadUi(fake.controller, doc);

    fake.emit('processing-complete');
    const host = body.children[0]!;
    const button = findElement(host.shadowRoot, 'button');
    const status = findElement(
      host.shadowRoot,
      'div',
      (element) => element.getAttribute('role') === 'status',
    );
    const saveLink = findElement(host.shadowRoot, 'a');

    button.fire('click');
    fake.pendingExports[0]!.resolve(new Blob(['raw zip']));
    await flushPromises();
    expect(saveLink.hidden).toBe(false);

    fake.emit('recording-started');

    expect(host.hidden).toBe(true);
    expect(status.textContent).toBe('');
    expect(button.textContent).toBe('Download capture');
    expect(button.disabled).toBe(false);
    expect(saveLink.hidden).toBe(true);
    expect(saveLink.href).toBe('');
    expect(urls.revoked).toEqual([urls.created[0]!.url]);
  });

  it('ignores a stale ZIP build that resolves after a new capture starts', async () => {
    const urls = stubObjectUrls();
    const fake = createFakeController();
    const { doc, body } = createFakeDocument();
    mountEmbedDownloadUi(fake.controller, doc);

    fake.emit('processing-complete');
    const host = body.children[0]!;
    const button = findElement(host.shadowRoot, 'button');
    const status = findElement(
      host.shadowRoot,
      'div',
      (element) => element.getAttribute('role') === 'status',
    );
    const saveLink = findElement(host.shadowRoot, 'a');

    button.fire('click');
    expect(button.disabled).toBe(true);

    fake.emit('recording-started');
    fake.pendingExports[0]!.resolve(new Blob(['stale raw zip']));
    await flushPromises();

    expect(urls.created).toHaveLength(0);
    expect(host.hidden).toBe(true);
    expect(status.textContent).toBe('');
    expect(button.textContent).toBe('Download capture');
    expect(button.disabled).toBe(false);
    expect(saveLink.hidden).toBe(true);
    expect(saveLink.href).toBe('');
    expect(saveLink.clicks).toBe(0);
  });
});
