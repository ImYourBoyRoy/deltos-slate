/**
 * Test-only fake layout for jsdom, which has no layout engine. Top-level
 * blocks are stacked in a scroller with the given heights; blocks hidden by a
 * reader fold (`data-fold-hidden`) or by `hide()` take no space. Rects are
 * computed on demand from the DOM, relative to the scroller's scrollTop, the
 * way a browser reports them.
 */
export interface FakeLayout {
  scroller: HTMLElement;
  root: HTMLElement;
  blocks: HTMLElement[];
  /** Re-stack with new heights (simulates a re-wrap after resize). */
  restack(heights: number[]): void;
  hide(block: HTMLElement): void;
  show(block: HTMLElement): void;
  scrollTo: ReturnType<typeof import('vitest').vi.fn>;
}

export function fakeLayout(
  markup: string,
  heights: number[],
  viewport = 600,
  vi?: typeof import('vitest').vi,
): FakeLayout {
  const scroller = document.createElement('div');
  const root = document.createElement('article');
  scroller.append(root);
  document.body.append(scroller);
  root.innerHTML = markup;
  const blocks = [...root.children] as HTMLElement[];
  blocks.forEach((block, index) => block.setAttribute('data-map-id', `m${index}`));
  let sizes = [...heights];
  const hidden = new Set<HTMLElement>();
  const isHidden = (block: HTMLElement) => hidden.has(block) || block.hasAttribute('data-fold-hidden');
  const heightOf = (block: HTMLElement) => (isHidden(block) ? 0 : sizes[blocks.indexOf(block)] ?? 0);
  const topOf = (block: HTMLElement) => blocks.slice(0, blocks.indexOf(block)).reduce((sum, other) => sum + heightOf(other), 0);
  const total = () => blocks.reduce((sum, block) => sum + heightOf(block), 0);

  const rect = (top: number, height: number): DOMRect => ({
    top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top,
    toJSON: () => ({}),
  });

  const state = { top: 0 };
  scroller.getBoundingClientRect = () => rect(0, viewport);
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => viewport });
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: total });
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => Math.min(state.top, Math.max(0, total() - viewport)),
    set: (value: number) => { state.top = Math.max(0, Math.min(Math.max(0, total() - viewport), value)); },
  });
  const scrollTo = (vi ? vi.fn() : (() => undefined) as never) as FakeLayout['scrollTo'];
  scroller.scrollTo = ((options?: ScrollToOptions | number) => {
    const top = typeof options === 'number' ? options : options?.top ?? 0;
    scroller.scrollTop = top;
    (scrollTo as unknown as (value: unknown) => void)(options);
  }) as typeof scroller.scrollTo;

  const attach = (element: HTMLElement, owner: HTMLElement) => {
    element.getBoundingClientRect = () => rect(topOf(owner) - scroller.scrollTop, heightOf(owner));
    element.getClientRects = () => (isHidden(owner) ? ([] as unknown as DOMRectList) : ([rect(0, 1)] as unknown as DOMRectList));
  };
  const wire = () => {
    for (const block of blocks) {
      attach(block, block);
      // Nested elements (fold buttons, links) report their block's box.
      block.querySelectorAll<HTMLElement>('*').forEach((child) => attach(child, block));
    }
  };
  wire();
  root.getClientRects = () => ([rect(0, 1)] as unknown as DOMRectList);
  return {
    scroller,
    root,
    blocks,
    restack(next) { sizes = [...next]; },
    hide(block) { hidden.add(block); },
    show(block) { hidden.delete(block); },
    scrollTo,
  };
}
