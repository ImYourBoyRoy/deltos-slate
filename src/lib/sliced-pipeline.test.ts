import { describe, expect, it } from 'vitest';
import { createPace } from './cooperative';
import { mountRenderedHtml, topLevelBlocks } from './large-document-mount';
import { buildMappedElementIndex, buildMappedElementIndexAsync } from './mapped-element-index';
import { decorateRenderedRoot, decorateRenderedRootAsync } from './markdown-view-decoration';
import { attachSourceMapIds, attachSourceMapIdsAsync } from './source-map';
import { buildSourceSelectionIndex, buildSourceSelectionIndexAsync } from './source-selection-index';
import type { MappedSpan, SourceMap } from './types';
import type { SliceScheduler } from './task-scheduler';

/** A document of `count` paragraphs with a strong and an emphasis each, plus a fence every tenth block. */
function syntheticDocument(count: number) {
  const encoder = new TextEncoder();
  const spans: MappedSpan[] = [];
  const blocks: string[] = [];
  let source = '';
  let line = 1;
  const push = (text: string) => { source += text; };
  for (let index = 0; index < count; index += 1) {
    if (index % 10 === 9) {
      const fence = `\`\`\`js\nlet v${index} = ${index};\n\`\`\`\n\n`;
      const start = encoder.encode(source).byteLength;
      push(fence);
      spans.push({ mapId: `code-${index}`, kind: 'code_block', sourceByteStart: start, sourceByteEnd: start + encoder.encode(fence).byteLength - 2, attrs: { language: 'js' } });
      blocks.push(`<pre data-sourcepos="${line}:1-${line + 2}:3"><code class="language-js">let v${index} = ${index};\n</code></pre>\n`);
      line += 4;
      continue;
    }
    const text = `P${index} **b${index}** and *e${index}*`;
    const start = encoder.encode(source).byteLength;
    push(`${text}\n\n`);
    const strongAt = start + encoder.encode(`P${index} `).byteLength;
    const strongLength = encoder.encode(`**b${index}**`).byteLength;
    const emphasisAt = strongAt + strongLength + encoder.encode(' and ').byteLength;
    spans.push(
      { mapId: `p-${index}`, kind: 'paragraph', sourceByteStart: start, sourceByteEnd: start + encoder.encode(text).byteLength, attrs: {} },
      { mapId: `s-${index}`, kind: 'strong', sourceByteStart: strongAt, sourceByteEnd: strongAt + strongLength, attrs: {} },
      { mapId: `e-${index}`, kind: 'emphasis', sourceByteStart: emphasisAt, sourceByteEnd: emphasisAt + encoder.encode(`*e${index}*`).byteLength, attrs: {} },
    );
    blocks.push(`<p data-sourcepos="${line}:1-${line}:${encoder.encode(text).byteLength}">P${index} <strong>b${index}</strong> and <em>e${index}</em></p>\n`);
    line += 2;
  }
  const sourceMap: SourceMap = { version: 1, sourceHash: 'sha256:synthetic', spans };
  return { source, sourceMap, blocks, html: blocks.join('') };
}

function bindings(root: ParentNode): string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-map-id]')].map((element) => `${element.tagName}:${element.dataset.mapId}:${element.dataset.mapKind}`);
}

function yieldingPace() {
  let ticks = 0;
  let yields = 0;
  const scheduler: SliceScheduler = {
    now: () => (ticks += 1),
    yieldToMain: async () => { yields += 1; },
    inputPending: () => false,
  };
  return { pace: createPace(scheduler, 6), yields: () => yields };
}

describe('time-sliced stages produce the synchronous result', () => {
  const { source, sourceMap, html, blocks } = syntheticDocument(200);

  it('attaches source-map ids identically in slices', async () => {
    const sync = document.createElement('article');
    sync.innerHTML = html;
    const sliced = document.createElement('article');
    sliced.innerHTML = html;
    const driver = yieldingPace();

    const expected = attachSourceMapIds(sync, source, sourceMap);
    const attached = await attachSourceMapIdsAsync(sliced, source, sourceMap, driver.pace);

    expect(attached).toBe(expected);
    expect(expected).toBeGreaterThan(500);
    expect(bindings(sliced)).toEqual(bindings(sync));
    expect(driver.yields()).toBeGreaterThan(10);
  });

  it('decorates identically in slices', async () => {
    const make = () => {
      const host = document.createElement('article');
      host.innerHTML = html;
      attachSourceMapIds(host, source, sourceMap);
      return host;
    };
    const sync = make();
    const sliced = make();
    const driver = yieldingPace();
    decorateRenderedRoot(sync, sourceMap, () => undefined);
    await decorateRenderedRootAsync(sliced, sourceMap, () => undefined, driver.pace);
    expect(sliced.innerHTML).toBe(sync.innerHTML);
    expect(sliced.querySelectorAll('.fence-shell')).toHaveLength(20);
    expect(driver.yields()).toBeGreaterThan(5);
  });

  it('builds the selection index identically in slices', async () => {
    const driver = yieldingPace();
    // Past the per-yield span count so the build really is sliced.
    const { source, sourceMap } = syntheticDocument(2_500);
    const expected = buildSourceSelectionIndex(source, sourceMap, sourceMap.sourceHash);
    // A separate map object: an index already built for the same one would be reused.
    const sliced = await buildSourceSelectionIndexAsync(source, { ...sourceMap }, sourceMap.sourceHash, driver.pace);
    expect(sliced).toBeDefined();
    expect([...sliced!.byMapId]).toEqual([...expected.byMapId]);
    expect(sliced!.entries).toEqual(expected.entries);
    expect(sliced!.visualEntries).toEqual(expected.visualEntries);
    expect(sliced!.visualIntervalIndex).toEqual(expected.visualIntervalIndex);
    expect(driver.yields()).toBeGreaterThan(0);
  });

  it('builds the mapped element index identically in slices, over a chunk-wrapped mount', async () => {
    const flat = document.createElement('article');
    flat.innerHTML = html;
    attachSourceMapIds(flat, source, sourceMap);
    const flatBindings = bindings(flat);
    decorateRenderedRoot(flat, sourceMap, () => undefined);

    const wrapped = document.createElement('article');
    const driver = yieldingPace();
    await mountRenderedHtml(wrapped, {
      html,
      renderedBlocks: blocks.map((block, index) => ({ mapId: `block-${index}`, html: block })),
      source,
      sourceMap,
      isCurrent: () => true,
      attachSourceMapIds,
      attachSourceMapIdsAsync,
      wrapChunks: true,
      firstRevealBlocks: 12,
      scheduler: { now: () => performance.now(), yieldToMain: async () => undefined, inputPending: () => false },
    });
    expect(wrapped.querySelectorAll(':scope > [data-mount-chunk]').length).toBeGreaterThan(2);
    // Same ids on the same blocks whether or not the mount grouped them.
    expect(bindings(wrapped)).toEqual(flatBindings);
    expect(topLevelBlocks(wrapped)).toHaveLength(blocks.length);
    decorateRenderedRoot(wrapped, sourceMap, () => undefined);

    const expected = buildMappedElementIndex(flat, source, sourceMap);
    const sliced = await buildMappedElementIndexAsync(wrapped, source, sourceMap, driver.pace);
    expect(sliced).toBeDefined();
    expect([...sliced!.elements.keys()]).toEqual([...expected.elements.keys()]);
    expect(sliced!.entries.map((entry) => [entry.mapId, entry.kind, entry.spanLength]))
      .toEqual(expected.entries.map((entry) => [entry.mapId, entry.kind, entry.spanLength]));
    expect(sliced!.interval.prefixMaxTo).toEqual(expected.interval.prefixMaxTo);
    expect(sliced!.entries.length).toBeGreaterThan(400);
    expect(driver.yields()).toBeGreaterThan(0);
  });
});
