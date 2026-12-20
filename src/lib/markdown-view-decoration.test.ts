import { describe, expect, it, vi } from 'vitest';
import {
  applyMapTooltips,
  decorateFenceChrome,
  decorateRenderedRoot,
  decorateTaskCheckboxes,
} from './markdown-view-decoration';
import type { SourceMap } from './types';

const sourceMap: SourceMap = {
  version: 1,
  sourceHash: 'sha256:x',
  spans: [
    { mapId: 'p', kind: 'paragraph', sourceByteStart: 0, sourceByteEnd: 5, attrs: {} },
    { mapId: 'f', kind: 'code_block', sourceByteStart: 6, sourceByteEnd: 30, attrs: { language: 'ts' } },
  ],
};
const html = '<p data-map-id="p">hi</p><pre data-map-id="f" data-map-kind="code_block"><code class="language-ts">x</code></pre><ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>';

function mount() {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

describe('decorateRenderedRoot', () => {
  it('matches the three-pass decoration it replaces', () => {
    const sequential = mount();
    const reveal = vi.fn();
    decorateTaskCheckboxes(sequential);
    decorateFenceChrome(sequential, sourceMap, false, reveal);
    applyMapTooltips(sequential, sourceMap);

    const merged = mount();
    decorateRenderedRoot(merged, sourceMap, false, reveal);
    // Attribute order may differ (tooltip is now set before wrapping); the trees must be equal.
    expect(merged.isEqualNode(sequential)).toBe(true);
    expect(merged.querySelector('.fence-source-button')).toBeTruthy();
    expect(merged.querySelector('input')?.getAttribute('aria-label')).toBe('Completed Markdown task');
  });

  it('is idempotent and accepts a root element that itself matches', () => {
    const host = mount();
    decorateRenderedRoot(host, sourceMap, true, vi.fn());
    const once = host.innerHTML;
    decorateRenderedRoot(host, sourceMap, true, vi.fn());
    expect(host.innerHTML).toBe(once);
    const paragraph = host.querySelector<HTMLElement>('p')!;
    delete paragraph.dataset.mapTooltip;
    decorateRenderedRoot(paragraph, sourceMap, true, vi.fn());
    expect(paragraph.dataset.mapTooltip ?? '').toBe(host.querySelector<HTMLElement>('p')!.dataset.mapTooltip ?? '');
  });
});
