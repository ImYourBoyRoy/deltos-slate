import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBlockControls } from './markdown-view-block-controls';
import type { SourceMap } from './types';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('block handle positioning', () => {
  const count = 60;
  const sourceMap: SourceMap = {
    version: 1,
    sourceHash: 'sha256:blocks',
    spans: Array.from({ length: count }, (_, index) => ({
      mapId: `p-${index}`,
      kind: 'paragraph',
      sourceByteStart: index * 10,
      sourceByteEnd: index * 10 + 8,
      attrs: {},
    })),
  };

  function mountHost() {
    const host = document.createElement('article');
    host.innerHTML = Array.from({ length: count }, (_, index) => `<p data-map-id="p-${index}" data-map-kind="paragraph">Block ${index}</p>`).join('');
    document.body.append(host);
    return host;
  }

  it('reads every block rectangle before writing any handle position (no per-block layout thrash)', () => {
    const host = mountHost();
    const controls = createBlockControls({
      host,
      sourceMap,
      selectedMapIds: [],
      onBlockMove: () => undefined,
      onBlockDelete: () => undefined,
    });
    expect(controls).toBeDefined();
    const handles = [...controls!.layer.querySelectorAll<HTMLElement>('.block-handle')];
    expect(handles).toHaveLength(count);

    const log: string[] = [];
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
      log.push('read');
      return new DOMRect(0, 0, 100, 20);
    });
    for (const handle of handles) {
      const style = handle.style;
      let top = style.top;
      let left = style.left;
      Object.defineProperty(style, 'top', { configurable: true, get: () => top, set: (value: string) => { log.push('write'); top = value; } });
      Object.defineProperty(style, 'left', { configurable: true, get: () => left, set: (value: string) => { log.push('write'); left = value; } });
    }

    window.dispatchEvent(new Event('resize'));

    const firstWrite = log.indexOf('write');
    const lastRead = log.lastIndexOf('read');
    expect(log.filter((entry) => entry === 'read').length).toBeGreaterThanOrEqual(count);
    expect(log.filter((entry) => entry === 'write')).toHaveLength(count * 2);
    expect(firstWrite).toBeGreaterThan(lastRead);
    controls!.cleanup();
  });
});
