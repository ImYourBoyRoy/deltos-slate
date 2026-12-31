import { describe, expect, it, vi } from 'vitest';
import {
  HUGE_FRAGMENT_CHARS,
  LARGE_RENDER_FRAGMENT_COUNT,
  MOUNT_CHUNK_ATTRIBUTE,
  compensateChunkMargin,
  mountRenderedHtml,
  mountStateOf,
  shouldChunkRenderedHtml,
  splitTopLevelHtml,
  topLevelBlocks,
  whenFullyMounted,
  type MountProgress,
} from './large-document-mount';
import type { Pace } from './cooperative';

describe('large rendered document mounting', () => {
  it('splits top-level markup without changing its exact HTML', () => {
    const html = '<!--intro--><h1 data-title=">">Heading</h1>\n<p>Body<br><img src="a>b" alt="x"></p>';

    const fragments = splitTopLevelHtml(html);

    expect(fragments).toEqual([
      '<!--intro--><h1 data-title=">">Heading</h1>',
      '\n<p>Body<br><img src="a>b" alt="x"></p>',
    ]);
    expect(fragments?.join('')).toBe(html);
  });

  it('fails closed for malformed or mismatched markup', () => {
    expect(splitTopLevelHtml('<p>unclosed')).toBeNull();
    expect(splitTopLevelHtml('<p>wrong</div>')).toBeNull();
    expect(splitTopLevelHtml('<p data-title="unterminated>text</p>')).toBeNull();
  });

  it('uses document size or native block count to select the chunked path', () => {
    expect(shouldChunkRenderedHtml('x'.repeat(128 * 1024))).toBe(true);
    expect(shouldChunkRenderedHtml('<p>small</p>', Array.from(
      { length: LARGE_RENDER_FRAGMENT_COUNT },
      (_, index) => ({ mapId: `map-${index}`, html: `<p>${index}</p>` }),
    ))).toBe(true);
    expect(shouldChunkRenderedHtml('<p>small</p>', [])).toBe(false);
  });

  it('mounts ordered fragments in bounded batches and maps only after completion', async () => {
    const blocks = Array.from(
      { length: LARGE_RENDER_FRAGMENT_COUNT },
      (_, index) => ({ mapId: `map-${index}`, html: `<p>Block ${index}</p>` }),
    );
    const html = blocks.map((block) => block.html).join('');
    const host = document.createElement('article');
    const attachSourceMapIds = vi.fn();
    const yieldToBrowser = vi.fn(async () => undefined);

    const result = await mountRenderedHtml(host, {
      html,
      renderedBlocks: blocks,
      source: '',
      sourceMap: { version: 1, sourceHash: '', spans: [] },
      isCurrent: () => true,
      attachSourceMapIds,
      yieldToBrowser,
      maxFragmentsPerChunk: 2,
      chunkBudgetMs: 10_000,
      firstRevealBlocks: 2,
    });

    // 80 blocks: a first slice of FIRST_REVEAL_BLOCKS-limited size, then two blocks per slice.
    expect(result?.strategy).toBe('chunked');
    expect(result?.fragmentCount).toBe(LARGE_RENDER_FRAGMENT_COUNT);
    expect(result?.yieldedChunks).toBeGreaterThan(0);
    expect(yieldToBrowser).toHaveBeenCalledTimes(result?.yieldedChunks ?? -1);
    expect(attachSourceMapIds).toHaveBeenCalledTimes(1);
    expect([...host.children].map((element) => element.textContent)).toEqual(
      blocks.map((block) => block.html.replace(/<[^>]+>/g, '')),
    );
    expect(host.innerHTML).toBe(html);
  });

  it('stops before annotating a superseded revision', async () => {
    const blocks = Array.from(
      { length: LARGE_RENDER_FRAGMENT_COUNT },
      (_, index) => ({ mapId: `map-${index}`, html: `<p>Block ${index}</p>` }),
    );
    let current = true;
    const host = document.createElement('article');
    host.innerHTML = '<p>Previous revision</p>';
    const attachSourceMapIds = vi.fn();

    const result = await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: { version: 1, sourceHash: '', spans: [] },
      isCurrent: () => current,
      attachSourceMapIds,
      yieldToBrowser: async () => {
        current = false;
      },
      maxFragmentsPerChunk: 4,
      chunkBudgetMs: 0,
    });

    expect(result).toBeNull();
    expect(attachSourceMapIds).not.toHaveBeenCalled();
    expect(host.innerHTML).toBe('<p>Previous revision</p>');
  });

  it('mounts more top-level blocks than a spread call can pass', async () => {
    // Spreading every top-level node into replaceChildren(...) threw
    // "Maximum call stack size exceeded" for ~5 MiB documents.
    const count = 150_000;
    const host = document.createElement('article');
    const result = await mountRenderedHtml(host, {
      html: '<hr>'.repeat(count),
      source: '',
      sourceMap: { version: 1, sourceHash: 'x', spans: [] },
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
      yieldToBrowser: async () => undefined,
      maxFragmentsPerChunk: 5_000,
      chunkBudgetMs: 1_000,
    });
    expect(result?.strategy).toBe('chunked');
    expect(host.childNodes.length).toBe(count);
  }, 120_000);
});

describe('time-sliced progressive mount', () => {
  const emptyMap = { version: 1, sourceHash: '', spans: [] };
  const blocksOf = (count: number) => Array.from(
    { length: count },
    (_, index) => ({ mapId: `map-${index}`, html: `<p>Block ${index}</p>\n` }),
  );

  /** A scheduler whose clock advances one millisecond per reading and whose yield is observable. */
  function fakeScheduler(onYield: () => void = () => undefined) {
    let time = 0;
    return {
      yields: 0,
      scheduler: {
        now: () => (time += 1),
        yieldToMain: async () => { onYield(); },
        inputPending: () => false,
      },
    };
  }

  it('reveals the first block before the last block is staged', async () => {
    const blocks = blocksOf(400);
    const host = document.createElement('article');
    const seen: { children: number; attached: boolean; state: string | undefined }[] = [];
    const attach = vi.fn();
    const { scheduler } = fakeScheduler(() => {
      seen.push({
        children: host.childElementCount,
        attached: attach.mock.calls.length > 0,
        state: host.dataset.mountState,
      });
    });
    const onReveal = vi.fn(() => {
      // First screenful is in the DOM, readable, and the document is not complete.
      expect(host.firstElementChild?.textContent).toBe('Block 0');
      expect(host.childElementCount).toBeLessThan(blocks.length);
      expect(attach).not.toHaveBeenCalled();
    });

    const result = await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: attach,
      scheduler,
      sliceBudgetMs: 6,
      firstRevealBlocks: 8,
      onReveal,
    });

    expect(onReveal).toHaveBeenCalledOnce();
    expect(result?.revealedEarly).toBe(true);
    expect(seen.length).toBeGreaterThan(5);
    expect(seen[0]?.children).toBeGreaterThan(0);
    expect(seen[0]?.children).toBeLessThan(blocks.length);
    expect(seen.every((entry) => entry.state === 'partial')).toBe(true);
    // Strictly growing prefix: blocks are appended in document order.
    for (let index = 1; index < seen.length; index += 1) {
      expect(seen[index]!.children).toBeGreaterThanOrEqual(seen[index - 1]!.children);
    }
    expect(attach).toHaveBeenCalledOnce();
    expect(host.dataset.mountState).toBe('complete');
    expect([...host.children].map((element) => element.textContent)).toEqual(blocks.map((_, index) => `Block ${index}`));
  });

  it('bounds the work of every slice by the time budget', async () => {
    const blocks = blocksOf(600);
    const host = document.createElement('article');
    const sliceSizes: number[] = [];
    let last = 0;
    const { scheduler } = fakeScheduler(() => {
      sliceSizes.push(host.childElementCount - last);
      last = host.childElementCount;
    });
    const frame = vi.spyOn(window, 'requestAnimationFrame');

    await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
      scheduler,
      sliceBudgetMs: 8,
      firstRevealBlocks: 4,
    });

    // With a fake clock that ticks per reading, a slice of N fragments costs about N
    // readings: no slice may run far past the budget, and the document needs many slices.
    expect(Math.max(...sliceSizes)).toBeLessThanOrEqual(12);
    expect(sliceSizes.length).toBeGreaterThan(40);
    expect(frame).not.toHaveBeenCalled();
    frame.mockRestore();
  });

  it('does not tie slice count to animation frames', async () => {
    // A frame clock stuck at 13 fps must not slow the mount: the mount completes
    // although requestAnimationFrame never fires.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
    const blocks = blocksOf(300);
    const host = document.createElement('article');
    const result = await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
      sliceBudgetMs: 0,
      firstRevealBlocks: 2,
      maxFragmentsPerChunk: 3,
    });
    expect(result?.fragmentCount).toBe(300);
    expect(host.childElementCount).toBe(300);
    frame.mockRestore();
  });

  it('publishes progress and resolves whenFullyMounted at the end', async () => {
    const blocks = blocksOf(200);
    const host = document.createElement('article');
    const events: MountProgress[] = [];
    host.addEventListener('markdown-mount-progress', (event) => events.push((event as CustomEvent<MountProgress>).detail));
    const { scheduler } = fakeScheduler();
    let resolvedEarly = false;

    const mounting = mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
      scheduler,
      sliceBudgetMs: 5,
      firstRevealBlocks: 4,
    });
    // The state flips synchronously with the first slice.
    expect(mountStateOf(host)).toBe('partial');
    const ready = whenFullyMounted(host).then(() => { resolvedEarly = mountStateOf(host) !== 'complete'; });
    await mounting;
    await ready;

    expect(resolvedEarly).toBe(false);
    expect(mountStateOf(host)).toBe('complete');
    expect(events.at(-1)).toMatchObject({ complete: true, mountedBlocks: 200, totalBlocks: 200 });
    expect(events.some((event) => event.phase === 'dom' && event.mountedBlocks < 200 && event.mountedBlocks > 0)).toBe(true);
    expect(events.some((event) => event.phase === 'mapping')).toBe(true);
    await expect(whenFullyMounted(host)).resolves.toBeUndefined();
  });

  it('groups later blocks into content-visibility chunks that topLevelBlocks looks through', async () => {
    const blocks = blocksOf(300);
    const host = document.createElement('article');
    await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
      wrapChunks: true,
      firstRevealBlocks: 10,
    });
    const chunks = host.querySelectorAll(`:scope > [${MOUNT_CHUNK_ATTRIBUTE}]`);
    expect(chunks.length).toBeGreaterThan(3);
    expect(host.childElementCount).toBeLessThan(40);
    expect(chunks[0]?.getAttribute('style')).toContain('contain-intrinsic-size');
    expect(topLevelBlocks(host).map((element) => element.textContent)).toEqual(
      blocks.map((_, index) => `Block ${index}`),
    );
    // The first screenful stays directly under the host.
    expect([...host.children].slice(0, 10).every((element) => !element.hasAttribute(MOUNT_CHUNK_ATTRIBUTE))).toBe(true);
  });

  it('keeps an already-visible revision until a staged replacement completes', async () => {
    const blocks = blocksOf(200);
    const host = document.createElement('article');
    host.innerHTML = '<p>Previous revision</p>';
    const duringMount: string[] = [];
    const { scheduler } = fakeScheduler(() => { duringMount.push(host.innerHTML.slice(0, 24)); });

    await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
      scheduler,
      sliceBudgetMs: 4,
      firstRevealBlocks: 4,
    });

    expect(duringMount.length).toBeGreaterThan(3);
    expect(duringMount.every((snapshot) => snapshot.startsWith('<p>Previous revision'))).toBe(true);
    expect(host.childElementCount).toBe(200);
  });

  it('resumes progressively over a partial host left by a superseded mount', async () => {
    const blocks = blocksOf(200);
    const host = document.createElement('article');
    let current = true;
    const first = await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => current,
      attachSourceMapIds: vi.fn(),
      yieldToBrowser: async () => { current = false; },
      firstRevealBlocks: 4,
    });
    expect(first).toBeNull();
    expect(host.dataset.mountState).toBe('partial');

    const second = await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: vi.fn(),
    });
    expect(second?.revealedEarly).toBeDefined();
    expect(host.childElementCount).toBe(200);
    expect(host.dataset.mountState).toBe('complete');
  });

  it('attaches ids with the sliced driver when one is supplied', async () => {
    const blocks = blocksOf(120);
    const host = document.createElement('article');
    const attachSync = vi.fn();
    const attachAsync = vi.fn(async (_root: ParentNode, _source: string, _map: unknown, pace: Pace) => {
      await pace.yieldToMain();
      return 0;
    });
    const { scheduler } = fakeScheduler();
    await mountRenderedHtml(host, {
      html: blocks.map((block) => block.html).join(''),
      renderedBlocks: blocks,
      source: '',
      sourceMap: emptyMap,
      isCurrent: () => true,
      attachSourceMapIds: attachSync,
      attachSourceMapIdsAsync: attachAsync,
      scheduler,
    });
    expect(attachAsync).toHaveBeenCalledOnce();
    expect(attachSync).not.toHaveBeenCalled();
  });
});

describe('oversized single blocks', () => {
  const emptyMap = { version: 1, sourceHash: '', spans: [] };
  const item = (index: number) => `<li data-sourcepos="${index}:1-${index}:9">Footnote ${index} <a href="#ref-${index}" class="back">↩</a></li>\n`;
  const list = `<ol class="footnotes">\n${Array.from({ length: 6_000 }, (_, index) => item(index)).join('')}</ol>`;
  const row = (index: number) => `<tr><td>${index}</td><td>cell ${index} with some padding text to add weight</td></tr>\n`;
  const table = `<table class="data"><thead><tr><th>n</th><th>text</th></tr></thead><tbody>${Array.from({ length: 2_500 }, (_, index) => row(index)).join('')}</tbody></table>`;
  const html = `<p>Intro</p>\n${list}\n<h2>Middle</h2>\n${table}\n<p>Outro</p>`;

  function recordParses<T>(run: () => Promise<T>): Promise<{ result: T; parses: number[] }> {
    const parses: number[] = [];
    const proto = Element.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'innerHTML')!;
    Object.defineProperty(proto, 'innerHTML', {
      ...descriptor,
      set(this: Element, value: string) {
        parses.push(String(value).length);
        descriptor.set!.call(this, value);
      },
    });
    return run().then((result) => ({ result, parses })).finally(() => {
      Object.defineProperty(proto, 'innerHTML', descriptor);
    });
  }

  const options = (extra: Partial<Parameters<typeof mountRenderedHtml>[1]> = {}) => ({
    html,
    source: '',
    sourceMap: emptyMap,
    isCurrent: () => true,
    attachSourceMapIds: () => undefined,
    scheduler: { now: () => performance.now(), yieldToMain: async () => undefined, inputPending: () => false },
    ...extra,
  });

  it('is at least as large as the budget this test guards', () => {
    expect(list.length).toBeGreaterThan(HUGE_FRAGMENT_CHARS * 4);
    expect(table.length).toBeGreaterThan(HUGE_FRAGMENT_CHARS);
  });

  for (const wrapChunks of [false, true]) {
    it(`mounts the same DOM without parsing a huge block in one call (wrapChunks: ${wrapChunks})`, async () => {
      const reference = document.createElement('article');
      reference.innerHTML = html;
      const host = document.createElement('article');
      const { result, parses } = await recordParses(() => mountRenderedHtml(host, options({ wrapChunks, firstRevealBlocks: 2 })));

      expect(result?.strategy).toBe('chunked');
      expect(Math.max(...parses)).toBeLessThanOrEqual(HUGE_FRAGMENT_CHARS);
      expect(parses.length).toBeGreaterThan(10);
      // The first screenful carries an inline content-visibility override.
      const withoutStyle = (block: Element) => block.outerHTML.replace(/ style="[^"]*"/, '');
      expect(topLevelBlocks(host).map(withoutStyle)).toEqual([...reference.children].map(withoutStyle));
      expect(host.querySelectorAll('ol.footnotes > li')).toHaveLength(6_000);
      expect(host.querySelectorAll('table.data > tbody > tr')).toHaveLength(2_500);
      expect(host.querySelectorAll('table.data > thead > tr')).toHaveLength(1);
    });
  }

  it('yields inside a huge block so no task parses more than a slice', async () => {
    const host = document.createElement('article');
    let yields = 0;
    let time = 0;
    await mountRenderedHtml(host, options({
      wrapChunks: true,
      firstRevealBlocks: 2,
      scheduler: { now: () => (time += 1), yieldToMain: async () => { yields += 1; }, inputPending: () => false },
      sliceBudgetMs: 6,
    }));
    expect(yields).toBeGreaterThan(30);
  });

  it('falls back to a whole parse for containers that cannot be split safely', async () => {
    const pre = `<pre>${'x'.repeat(HUGE_FRAGMENT_CHARS + 10)}</pre>`;
    const host = document.createElement('article');
    await mountRenderedHtml(host, options({ html: `<p>a</p>${pre}<p>b</p>`.repeat(30), wrapChunks: true, firstRevealBlocks: 2 }));
    expect(host.querySelectorAll('pre')).toHaveLength(30);
    expect(host.querySelector('pre')?.textContent).toHaveLength(HUGE_FRAGMENT_CHARS + 10);
  });
});

describe('spacing between mount chunks', () => {
  type Spacing = Record<string, string>;
  type Typed = { value: number; unit: string } | undefined;

  /** Two chunks with one block each; `used` is what getComputedStyle reports, `typed` what the style map holds. */
  function chunks(used: [Spacing, Spacing], typed?: [Record<string, Typed>, Record<string, Typed>]) {
    const host = document.createElement('div');
    host.innerHTML = `<div ${MOUNT_CHUNK_ATTRIBUTE}><p>a</p></div><div ${MOUNT_CHUNK_ATTRIBUTE}><p>b</p></div>`;
    document.body.append(host);
    const blocks = [...host.querySelectorAll('p')];
    const layoutReads: string[] = [];
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => ({
      borderBlockStartWidth: '0px',
      borderBlockEndWidth: '0px',
      display: 'block',
      overflowY: 'visible',
      contain: 'none',
      getPropertyValue: (property: string) => {
        layoutReads.push(property);
        return used[blocks.indexOf(element as HTMLParagraphElement)]?.[property] ?? '0px';
      },
    }) as unknown as CSSStyleDeclaration);
    if (typed) {
      blocks.forEach((block, index) => {
        Object.defineProperty(block, 'computedStyleMap', {
          value: () => ({ get: (property: string) => typed[index]?.[property] ?? { value: 0, unit: 'px' } }),
        });
      });
    }
    return { chunk: host.lastElementChild as HTMLElement, layoutReads, done: () => { vi.restoreAllMocks(); host.remove(); } };
  }

  it('takes off the smaller margin without asking for a layout', () => {
    const { chunk, layoutReads, done } = chunks([{}, {}], [
      { 'margin-block-end': { value: 16, unit: 'px' } },
      { 'margin-block-start': { value: 24, unit: 'px' } },
    ]);
    compensateChunkMargin(chunk);
    expect(chunk.style.marginBlockStart).toBe('-16px');
    expect(layoutReads).toEqual([]);
    done();
  });

  it('asks the layout for a margin given in percent', () => {
    const { chunk, layoutReads, done } = chunks([{ 'margin-block-end': '35px' }, {}], [
      { 'margin-block-end': { value: 5, unit: 'percent' } },
      { 'margin-block-start': { value: 40, unit: 'px' } },
    ]);
    compensateChunkMargin(chunk);
    expect(chunk.style.marginBlockStart).toBe('-35px');
    expect(layoutReads).toEqual(['margin-block-end']);
    done();
  });

  it('works in a webview without the typed style map', () => {
    const { chunk, done } = chunks([{ 'margin-block-end': '12px' }, { 'margin-block-start': '20px' }]);
    compensateChunkMargin(chunk);
    expect(chunk.style.marginBlockStart).toBe('-12px');
    done();
  });
});
