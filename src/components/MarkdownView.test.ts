import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownView from './MarkdownView.svelte';
import type { SourceMap } from '../lib/types';
import { defined } from '../test-support';

describe('MarkdownView visual editing', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function paragraphFixture() {
    const source = 'Read **this**';
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:test',
      spans: [{
        mapId: 'paragraph',
        kind: 'paragraph',
        sourceByteStart: 0,
        sourceByteEnd: new TextEncoder().encode(source).byteLength,
        attrs: {},
      }],
    };
    return {
      source,
      sourceMap,
      html: '<p data-sourcepos="1:1-1:13">Read <strong>this</strong></p>',
    };
  }

  it('mounts a large mapped revision in order before announcing readiness', async () => {
    const blocks = Array.from(
      { length: 80 },
      (_, index) => ({ mapId: `large-${index}`, html: `<p>Large block ${index}</p>` }),
    );
    const onMapReady = vi.fn();
    const { container } = render(MarkdownView, {
      props: {
        html: blocks.map((block) => block.html).join(''),
        source: 'large document',
        sourceMap: { version: 1, sourceHash: 'sha256:large', spans: [] },
        renderedBlocks: blocks,
        onMapReady,
      },
    });

    await waitFor(() => {
      expect(container.querySelectorAll('.markdown-view p')).toHaveLength(blocks.length);
      expect(onMapReady).toHaveBeenCalledTimes(1);
      // Blocks after the first screenful sit in content-visibility chunk wrappers.
      expect(container.querySelectorAll('.markdown-view > [data-mount-chunk]').length).toBeGreaterThan(0);
    }, { timeout: 5_000 });

    expect([...container.querySelectorAll<HTMLElement>('.markdown-view p')]
      .map((element) => element.textContent)).toEqual(
      blocks.map((block) => block.html.replace(/<[^>]+>/g, '')),
    );
  });

  it('keeps a cross-block text drag mapped to the exact source range', async () => {
    const source = 'First block\n\nSecond block';
    const onMapSelect = vi.fn();
    const { container } = render(MarkdownView, {
      props: {
        source,
        sourceMap: {
          version: 1,
          sourceHash: 'sha256:cross-block-drag',
          spans: [
            {
              mapId: 'first',
              kind: 'paragraph',
              sourceByteStart: 0,
              sourceByteEnd: 11,
              attrs: {},
            },
            {
              mapId: 'second',
              kind: 'paragraph',
              sourceByteStart: 13,
              sourceByteEnd: source.length,
              attrs: {},
            },
          ],
        },
        html: '<p data-sourcepos="1:1-1:11">First block</p><p data-sourcepos="3:1-3:12">Second block</p>',
        onMapSelect,
      },
    });
    const paragraphs = await waitFor(() => {
      const elements = [...container.querySelectorAll<HTMLElement>('[data-map-id]')]
        .filter((element) => element.dataset.mapKind === 'paragraph');
      if (elements.length !== 2) throw new Error('mapped paragraphs not mounted');
      return elements;
    });
    const firstText = paragraphs[0]?.firstChild;
    const secondText = paragraphs[1]?.firstChild;
    if (!(firstText instanceof Text) || !(secondText instanceof Text)) {
      throw new Error('paragraph text nodes not mounted');
    }

    await fireEvent.pointerDown(firstText, {
      button: 0,
      pointerId: 7,
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.pointerMove(document, {
      pointerId: 7,
      clientX: 32,
      clientY: 40,
    });
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(firstText, 2);
    range.setEnd(secondText, 4);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await fireEvent.pointerUp(document, {
      pointerId: 7,
      clientX: 32,
      clientY: 40,
    });
    // The browser emits this click after the drag. It must not replace the
    // projected cross-block range with the second paragraph's full span.
    await fireEvent.click(secondText);

    await waitFor(() => {
      expect(onMapSelect).toHaveBeenCalled();
      expect(onMapSelect.mock.lastCall).toEqual(['first', { from: 2, to: 17 }]);
    });
  });

  it('projects a source selection into the rendered pane without mutating authored markup', async () => {
    const fixture = paragraphFixture();
    const { container } = render(MarkdownView, {
      props: {
        html: fixture.html,
        source: fixture.source,
        sourceMap: fixture.sourceMap,
        externalSourceSelection: { from: 7, to: 11 },
      },
    });

    await waitFor(() => {
      const paragraph = container.querySelector<HTMLElement>('[data-map-id="paragraph"]');
      if (!paragraph) throw new Error('mapped paragraph not mounted');
      if (!paragraph.classList.contains('map-source-selected')) throw new Error('source selection not projected');
      return paragraph;
    });

    const paragraph = container.querySelector<HTMLElement>('[data-map-id="paragraph"]');
    expect(paragraph?.querySelector('strong')?.textContent).toBe('this');
    expect(container.querySelector('.source-selection-range')?.textContent).toBe('this');
  });

  it('mirrors keyboard-driven rendered selections through selectionchange', async () => {
    const source = 'Read this text';
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:selectionchange',
      spans: [{
        mapId: 'paragraph',
        kind: 'paragraph',
        sourceByteStart: 0,
        sourceByteEnd: new TextEncoder().encode(source).byteLength,
        attrs: {},
      }],
    };
    const onMapSelect = vi.fn();
    const { container } = render(MarkdownView, {
      props: {
        html: '<p data-sourcepos="1:1-1:14">Read this text</p>',
        source,
        sourceMap,
        onMapSelect,
      },
    });
    const paragraph = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('[data-map-id="paragraph"]');
      if (!element) throw new Error('mapped paragraph not mounted');
      return element;
    });
    const text = paragraph.firstChild;
    if (!text) throw new Error('paragraph text not mounted');
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(text, 5);
    range.setEnd(text, 9);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    document.dispatchEvent(new Event('selectionchange'));

    await waitFor(() => {
      expect(onMapSelect).toHaveBeenCalledTimes(1);
      expect(onMapSelect).toHaveBeenCalledWith('paragraph', { from: 5, to: 9 });
    });

    const outside = document.createElement('p');
    outside.textContent = 'outside';
    document.body.append(outside);
    const outsideRange = document.createRange();
    outsideRange.selectNodeContents(outside);
    selection?.removeAllRanges();
    selection?.addRange(outsideRange);
    document.dispatchEvent(new Event('selectionchange'));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onMapSelect).toHaveBeenCalledTimes(1);
    outside.remove();
  });

  it('mirrors a rendered selection that crosses multiple mapped blocks', async () => {
    const source = 'First paragraph\n\nSecond paragraph';
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:cross-block-selection',
      spans: [
        {
          mapId: 'first',
          kind: 'paragraph',
          sourceByteStart: 0,
          sourceByteEnd: 15,
          attrs: {},
        },
        {
          mapId: 'first-text',
          kind: 'text',
          sourceByteStart: 6,
          sourceByteEnd: 15,
          attrs: {},
        },
        {
          mapId: 'second',
          kind: 'paragraph',
          sourceByteStart: 17,
          sourceByteEnd: source.length,
          attrs: {},
        },
      ],
    };
    const onMapSelect = vi.fn();
    const { container } = render(MarkdownView, {
      props: {
        html: '<p data-sourcepos="1:1-1:15">First paragraph</p><p data-sourcepos="3:1-3:16">Second paragraph</p>',
        source,
        sourceMap,
        onMapSelect,
      },
    });
    const paragraphs = await waitFor(() => {
      const elements = [...container.querySelectorAll<HTMLElement>('[data-map-kind="paragraph"]')];
      if (elements.length !== 2) throw new Error('mapped paragraphs not mounted');
      return elements;
    });
    const firstText = defined(paragraphs[0], 'first paragraph').firstChild;
    const secondText = defined(paragraphs[1], 'second paragraph').firstChild;
    if (!(firstText instanceof Text) || !(secondText instanceof Text)) throw new Error('paragraph text not mounted');
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(firstText, 6);
    range.setEnd(secondText, 6);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));

    await waitFor(() => {
      expect(onMapSelect).toHaveBeenCalledWith('first', { from: 6, to: 23 });
    });
  });

  it('maps a rendered raw HTML image click to the complete image source span', async () => {
    const source = '<p align="center"><a href="guide.md"><img src="PACKAGED_BADGE_PROBE.png" alt="Badge" /></a></p>';
    const imageStart = source.indexOf('<img');
    const imageEnd = source.indexOf('>', imageStart) + 1;
    const linkStart = source.indexOf('<a');
    const linkEnd = source.indexOf('</a>', linkStart) + '</a>'.length;
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:raw-image-click',
      spans: [
        {
          mapId: 'html-block',
          kind: 'html_block',
          sourceByteStart: 0,
          sourceByteEnd: source.length,
          attrs: {},
        },
        {
          mapId: 'html-link',
          kind: 'html_link',
          sourceByteStart: linkStart,
          sourceByteEnd: linkEnd,
          attrs: { href: 'guide.md' },
        },
        {
          mapId: 'html-image',
          kind: 'html_image',
          sourceByteStart: imageStart,
          sourceByteEnd: imageEnd,
          attrs: { src: 'PACKAGED_BADGE_PROBE.png' },
        },
      ],
    };
    const onMapSelect = vi.fn();
    const { container } = render(MarkdownView, {
      props: {
        html: '<p align="center"><a href="guide.md"><img src="PACKAGED_BADGE_PROBE.png" alt="Badge" /></a></p>',
        source,
        sourceMap,
        onMapSelect,
      },
    });

    const image = await waitFor(() => {
      const element = container.querySelector<HTMLImageElement>('img[data-map-id]');
      if (!element) throw new Error('raw HTML image was not mapped');
      return element;
    });
    image.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    await waitFor(() => {
      expect(onMapSelect).toHaveBeenCalledWith('html-block#html-image-0', { from: imageStart, to: imageEnd });
    });
  });

  it('projects source selections onto mapped links and images and their visual owners', async () => {
    const source = 'Read [docs](guide.md)\n\n![Diagram](assets/diagram.png)';
    const linkStart = source.indexOf('[docs]');
    const imageStart = source.indexOf('![Diagram]');
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:object-selection',
      spans: [
        {
          mapId: 'link',
          kind: 'link',
          sourceByteStart: linkStart,
          sourceByteEnd: linkStart + '[docs](guide.md)'.length,
          attrs: { target: 'guide.md' },
        },
        {
          mapId: 'image',
          kind: 'image',
          sourceByteStart: imageStart,
          sourceByteEnd: source.length,
          attrs: { src: 'assets/diagram.png', alt: 'Diagram' },
        },
      ],
    };
    const { container, rerender } = render(MarkdownView, {
      props: {
        html: '<p>Read <a href="guide.md">docs</a></p><p><img alt="Diagram" src="assets/diagram.png" /></p>',
        source,
        sourceMap,
        externalSourceSelection: { from: linkStart, to: linkStart + '[docs](guide.md)'.length },
      },
    });

    const link = await waitFor(() => {
      const element = container.querySelector<HTMLAnchorElement>('a[data-map-id="link"]');
      if (!element?.classList.contains('map-source-selected')) {
        throw new Error('mapped link selection not projected');
      }
      return element;
    });
    expect(link.parentElement?.classList.contains('map-source-selected')).toBe(true);

    await rerender({
      externalSourceSelection: { from: imageStart, to: source.length },
    });
    const image = await waitFor(() => {
      const element = container.querySelector<HTMLImageElement>('img[data-map-id="image"]');
      if (!element?.classList.contains('map-source-selected')) {
        throw new Error('mapped image selection not projected');
      }
      return element;
    });
    expect(image.parentElement?.classList.contains('map-source-selected')).toBe(true);
  });

  it('labels read-only task checkboxes without making them interactive', async () => {
    const source = '- [x] already done';
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:readonly-task',
      spans: [{
        mapId: 'task',
        kind: 'task_item',
        sourceByteStart: 0,
        sourceByteEnd: new TextEncoder().encode(source).byteLength,
        attrs: { checked: true },
      }],
    };
    const { container } = render(MarkdownView, {
      props: {
        html: '<ul><li class="task-list-item" data-sourcepos="1:1-1:18"><input type="checkbox" checked disabled />already done</li></ul>',
        source,
        sourceMap,
      },
    });

    const checkbox = await waitFor(() => {
      const element = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (!element) throw new Error('task checkbox not mounted');
      return element;
    });
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.getAttribute('aria-label')).toBe('Completed Markdown task');
    expect(checkbox.title).toBe('Completed Markdown task');
  });

  it('shows honest language chrome for fenced code, including plain fences', async () => {
    const { container } = render(MarkdownView, {
      props: {
        html: '<pre><code class="language-ts">const answer = 42;</code></pre><pre><code class="language-bash">echo ready</code></pre><pre><code>plain text</code></pre>',
        source: '',
        sourceMap: { version: 1, sourceHash: 'sha256:fences', spans: [] },
      },
    });

    await waitFor(() => {
      const labels = [...container.querySelectorAll<HTMLElement>('.fence-language')]
        .map((element) => element.textContent);
      if (labels.length !== 3) throw new Error('fence chrome not mounted');
      return labels;
    });

    expect([...container.querySelectorAll<HTMLElement>('.fence-language')]
      .map((element) => element.textContent)).toEqual(['ts', 'bash', 'plain']);
  });

  it('delays pointer tooltips, dismisses them on leave, and shows them on focus', async () => {
    const source = '```ts\nconst answer = 42;\n```';
    const sourceMap: SourceMap = {
      version: 1,
      sourceHash: 'sha256:tooltip',
      spans: [{
        mapId: 'fence',
        kind: 'code_block',
        sourceByteStart: 0,
        sourceByteEnd: new TextEncoder().encode(source).byteLength,
        attrs: { language: 'ts', fenced: true },
      }],
    };
    const { container } = render(MarkdownView, {
      props: {
        html: '<pre data-sourcepos="1:1-3:3"><code class="language-ts">const answer = 42;</code></pre>',
        source,
        sourceMap,
      },
    });

    const fence = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('[data-map-id="fence"]');
      if (!element) throw new Error('mapped fence not mounted');
      return element;
    });

    vi.useFakeTimers();
    await fireEvent.pointerOver(fence);
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(359);
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(container.querySelector('[role="tooltip"]')?.textContent)
      .toBe('Code block · Language: ts');

    await fireEvent.pointerOut(fence, { relatedTarget: document.body });
    expect(container.querySelector('[role="tooltip"]')).toBeNull();

    await fireEvent.focusIn(fence);
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('[role="tooltip"]')?.textContent)
      .toBe('Code block · Language: ts');
  });
});

describe('MarkdownView busy state and delegated listeners', () => {
  const source = 'Read **this**';
  const sourceMap: SourceMap = {
    version: 1,
    sourceHash: 'sha256:busy',
    spans: [{ mapId: 'paragraph', kind: 'paragraph', sourceByteStart: 0, sourceByteEnd: source.length, attrs: {} }],
  };
  const html = '<p data-sourcepos="1:1-1:13">Read <strong>this</strong></p>';

  it('does not announce or block the preview during a routine re-render', async () => {
    const { container, rerender } = render(MarkdownView, { props: { html, source, sourceMap } });
    const view = container.querySelector<HTMLElement>('.markdown-view')!;
    await waitFor(() => expect(view.querySelector('p')).toBeTruthy());
    await rerender({ rendering: true });
    expect(view.hasAttribute('inert')).toBe(false);
    expect(view.getAttribute('aria-busy')).toBe('false');
    expect(container.querySelector('.rendered-mount-status')).toBeNull();
    await rerender({ rendering: false });
    expect(container.querySelector('.rendered-mount-status')).toBeNull();
  });

  it('announces and blocks the preview only once a render is genuinely slow', async () => {
    const { container, rerender } = render(MarkdownView, { props: { html, source, sourceMap } });
    const view = container.querySelector<HTMLElement>('.markdown-view')!;
    await waitFor(() => expect(view.querySelector('p')).toBeTruthy());
    await rerender({ rendering: true });
    await waitFor(() => expect(container.querySelector('.rendered-mount-status')).toBeTruthy(), { timeout: 3000 });
    expect(view.hasAttribute('inert') || (view as HTMLElement & { inert?: boolean }).inert === true).toBe(true);
    expect(view.getAttribute('aria-busy')).toBe('true');
    await rerender({ rendering: false });
    await waitFor(() => expect(container.querySelector('.rendered-mount-status')).toBeNull());
    expect(view.hasAttribute('inert') || (view as HTMLElement & { inert?: boolean }).inert === true).toBe(false);
  });
});
