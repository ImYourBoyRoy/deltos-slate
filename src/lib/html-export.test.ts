import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchRemoteAsset, resolveAsset } from './ipc';
import { buildStandaloneHtml } from './html-export';
import { showPrintPage } from './print-page';

vi.mock('./ipc', () => ({ fetchRemoteAsset: vi.fn(), resolveAsset: vi.fn() }));

const png = { assetId: 'a', mime: 'image/png', dataUri: 'data:image/png;base64,AAAA' };
const base = { documentId: 'd', title: 'A & <b>', headingSlugs: ['one'], profile: 'github' as const, includeRemote: false };

describe('standalone HTML export', () => {
  beforeEach(() => {
    vi.mocked(resolveAsset).mockReset().mockResolvedValue(png);
    vi.mocked(fetchRemoteAsset).mockReset().mockResolvedValue(png);
  });

  it('embeds images, colours code, anchors headings and drops app-only markup', async () => {
    const { html, report } = await buildStandaloneHtml({
      ...base,
      html: '<h1 data-map-id="1">One</h1><p><img src="a.png" alt="A"><img src="a.png"></p><pre data-map-id="2"><code class="language-json">{"a": 1}</code></pre>',
    });
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.title).toBe('A & <b>');
    expect(page.querySelector('h1')?.id).toBe('one');
    expect([...page.images].map((image) => image.getAttribute('src'))).toEqual([png.dataUri, png.dataUri]);
    expect(resolveAsset).toHaveBeenCalledTimes(1);
    expect(page.querySelector('pre')?.textContent).toBe('{"a": 1}');
    expect(page.querySelector('pre span')).not.toBeNull();
    expect(html).not.toContain('data-map-id');
    expect(report).toEqual({ embedded: 2, skipped: [] });
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('leaves online images as links unless asked, and reports missing files', async () => {
    vi.mocked(resolveAsset).mockRejectedValue(new Error('gone'));
    const markup = '<p><img src="https://example.com/x.png" alt="X"><img src="gone.png" alt="G"></p>';
    const linked = await buildStandaloneHtml({ ...base, html: markup });
    expect(fetchRemoteAsset).not.toHaveBeenCalled();
    expect(linked.html).toContain('<a href="https://example.com/x.png">X</a>');
    expect(linked.report.skipped).toHaveLength(2);
    const embedded = await buildStandaloneHtml({ ...base, html: markup, includeRemote: true });
    expect(embedded.report.embedded).toBe(1);
  });

  it('makes a page for paper that prints on its own and is gone afterwards', async () => {
    const { html } = await buildStandaloneHtml({ ...base, html: '<h1>One</h1><p>Text</p>', paper: true });
    expect(html).toContain('--panel:#fff');
    for (let turn = 0; turn < 2; turn += 1) showPrintPage(html);
    const pages = document.querySelectorAll('#print-page');
    expect(pages).toHaveLength(1);
    expect(pages[0]!.shadowRoot?.querySelector('.page h1')?.textContent).toBe('One');
    window.dispatchEvent(new Event('afterprint'));
    expect(document.querySelector('#print-page')).toBeNull();
  });

  it('keeps media players as links so the page loads nothing', async () => {
    const { html } = await buildStandaloneHtml({ ...base, html: '<iframe src="https://www.youtube.com/embed/x" title="Clip"></iframe>' });
    expect(html).toContain('<a href="https://www.youtube.com/embed/x">Clip</a>');
    expect(html).not.toContain('<iframe');
  });
});
