import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ipc', () => ({
  fetchRemoteAsset: vi.fn(),
  fetchRemoteMedia: vi.fn(),
  resolveAsset: vi.fn(),
  resolveMediaAsset: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => undefined) }));

import { ATTACHMENT_SELECTOR, createAttachmentController, type AttachmentDependencies, type AttachmentRender } from './markdown-view-attachments';
import type { RichContentContext } from './markdown-view-rich-content';

function setup(html: string, overrides: Partial<AttachmentDependencies> = {}) {
  const host = document.createElement('article');
  host.innerHTML = html;
  document.body.append(host);
  const deps: AttachmentDependencies = {
    documentId: () => 'doc',
    allowRemoteMedia: () => true,
    onOpenMedia: vi.fn(),
    onOpenLink: vi.fn(),
    onRejected: vi.fn(),
    openExternal: vi.fn(async () => undefined),
    ...overrides,
  };
  const controller = createAttachmentController(deps);
  const render: AttachmentRender = {
    host,
    isCurrent: () => true,
    remoteImagesAllowed: true,
    profile: 'github',
    headingSlugs: ['intro', 'details'],
    richContent: {} as RichContentContext,
  };
  return { host, deps, controller, render };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('markdown view attachments', () => {
  it('assigns heading ids in document order using a single DOM query', () => {
    const { host, controller, render } = setup('<h1>Intro</h1><p>x</p><h2>Details</h2>');
    const spy = vi.spyOn(host, 'querySelectorAll');
    controller.enhance(render);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(ATTACHMENT_SELECTOR);
    expect(host.querySelector('h1')?.id).toBe('intro');
    expect(host.querySelector('h2')?.id).toBe('details');
  });

  it('adds one copy button per code block and is idempotent across passes', () => {
    const { host, controller, render } = setup('<pre><code>a = 1</code></pre>');
    controller.enhance(render);
    controller.enhance(render);
    expect(host.querySelectorAll('.copy-code')).toHaveLength(1);
  });

  it('swaps image sources for a placeholder and keeps the authored target', () => {
    const { host, controller, render } = setup('<img src="pics/a.png" alt="A">');
    controller.enhance(render);
    const image = host.querySelector('img')!;
    expect(image.dataset.source).toBe('pics/a.png');
    expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    controller.enhance(render);
    expect(image.dataset.source).toBe('pics/a.png');
    controller.disconnect();
  });

  it('loads the picture source for the active theme and swaps it when the theme changes', async () => {
    const { resolveAsset } = await import('./ipc');
    vi.mocked(resolveAsset).mockImplementation(async (_id, target) => ({ assetId: target, mime: 'image/png', dataUri: `data:image/png;base64,${btoa(target)}` }));
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: unknown[]) => void) {}
      observe(target: Element) { this.callback([{ target, isIntersecting: true }]); }
      unobserve() {}
      disconnect() {}
    });
    document.documentElement.dataset.theme = 'ink';
    const { host, controller, render } = setup('<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png 1x"><source media="(prefers-color-scheme: light)" srcset="light.png"><img src="plain.png" alt="Logo"></picture>');
    controller.enhance(render);
    const image = host.querySelector('img')!;
    const shown = (name: string) => vi.waitFor(() => expect(image.src).toBe(`data:image/png;base64,${btoa(name)}`));
    await shown('dark.png');
    expect(host.querySelector('source[srcset]')).toBeNull();
    expect(image.dataset.source).toBe('plain.png');
    document.documentElement.dataset.theme = 'paper';
    document.dispatchEvent(new CustomEvent('deltos-slate:themechange'));
    await shown('light.png');
    controller.disconnect();
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.theme;
  });

  it('keeps iframes inert until an allowed provider loads', () => {
    const { host, controller, render } = setup('<iframe src="https://www.youtube.com/embed/abc"></iframe>');
    controller.enhance(render);
    const frame = host.querySelector('iframe')!;
    expect(frame.dataset.source).toBe('https://www.youtube.com/embed/abc');
    expect(frame.hasAttribute('src') ? frame.getAttribute('src') : '').toBe('');
    controller.disconnect();
  });

  describe('delegated link activation', () => {
    it('opens external links with the opener and prevents navigation', () => {
      const { host, deps, controller } = setup('<a href="https://example.com/x"><em>go</em></a>');
      controller.attachLinks(host);
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      host.querySelector('em')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(deps.openExternal).toHaveBeenCalledWith('https://example.com/x');
      expect(deps.onOpenLink).not.toHaveBeenCalled();
    });

    it('lets in-page anchors through and routes relative documents to onOpenLink', () => {
      const { host, deps, controller } = setup('<a id="h" href="#intro">a</a><a id="r" href="notes/other.md">b</a>');
      controller.attachLinks(host);
      const hash = new MouseEvent('click', { bubbles: true, cancelable: true });
      host.querySelector('#h')!.dispatchEvent(hash);
      expect(hash.defaultPrevented).toBe(false);
      const relative = new MouseEvent('click', { bubbles: true, cancelable: true });
      host.querySelector('#r')!.dispatchEvent(relative);
      expect(relative.defaultPrevented).toBe(true);
      expect(deps.onOpenLink).toHaveBeenCalledWith('notes/other.md');
    });

    it('detaches cleanly', () => {
      const { host, deps, controller } = setup('<a href="notes/other.md">b</a>');
      const detach = controller.attachLinks(host);
      detach();
      host.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      expect(deps.onOpenLink).not.toHaveBeenCalled();
    });
  });
});
