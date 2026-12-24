import { afterEach, describe, expect, it } from 'vitest';
import {
  FOLD_BUTTON_CLASS,
  allFoldableIds,
  applyFolds,
  clearFolds,
  decorateFoldableHeadings,
  foldableHeadings,
  foldingAncestors,
  revealFolds,
  sectionBlockCount,
  toggleFold,
} from './heading-collapse';

function article(markup: string): HTMLElement {
  const root = document.createElement('article');
  root.innerHTML = markup;
  document.body.append(root);
  decorateFoldableHeadings(root);
  return root;
}

const DOC = [
  '<h1 id="title">Title</h1>',
  '<p id="lead">Lead</p>',
  '<h2 id="one">One</h2>',
  '<p id="one-a">one a</p>',
  '<h3 id="one-sub">One sub</h3>',
  '<p id="one-sub-a">sub a</p>',
  '<h2 id="two">Two</h2>',
  '<p id="two-a">two a</p>',
  '<h2 id="empty">Empty</h2>',
  '<h2 id="last">Last</h2>',
  '<p id="last-a">last a</p>',
].join('');

const hidden = (root: HTMLElement) => [...root.querySelectorAll('[data-fold-hidden]')].map((element) => element.id);

afterEach(() => { document.body.innerHTML = ''; });

describe('heading collapse', () => {
  it('adds a toggle only to headings that own content and names them without leaking the button label', () => {
    const root = article(DOC);
    expect(foldableHeadings(root).map((heading) => heading.id)).toEqual(['title', 'one', 'one-sub', 'two', 'last']);
    expect(root.querySelector('#empty')?.querySelector(`.${FOLD_BUTTON_CLASS}`)).toBeNull();
    // The heading keeps its own plain name; the button has no text content.
    expect(root.querySelector('#one')?.getAttribute('aria-label')).toBe('One');
    expect(root.querySelector('#one')?.textContent).toBe('One');
    // Idempotent.
    decorateFoldableHeadings(root);
    expect(root.querySelectorAll(`.${FOLD_BUTTON_CLASS}`)).toHaveLength(5);
  });

  it('folds a section until the next heading of the same or higher level', () => {
    const root = article(DOC);
    const count = applyFolds(root, new Set(['one']));
    expect(hidden(root)).toEqual(['one-a', 'one-sub', 'one-sub-a']);
    expect(count).toBe(3);
    const toggle = root.querySelector<HTMLButtonElement>('#one > button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Expand section: One');
    expect(root.querySelector('#one')?.getAttribute('data-fold')).toBe('collapsed');
    expect(root.querySelector<HTMLButtonElement>('#two > button')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('composes nested folds and keeps inner state when the outer one opens', () => {
    const root = article(DOC);
    applyFolds(root, new Set(['one', 'one-sub']));
    expect(hidden(root)).toEqual(['one-a', 'one-sub', 'one-sub-a']);
    applyFolds(root, new Set(['one-sub']));
    expect(hidden(root)).toEqual(['one-sub-a']);
    // Folding the document title hides everything after it, including headings.
    applyFolds(root, new Set(['title']));
    expect(hidden(root)).toHaveLength(10);
    applyFolds(root, new Set());
    expect(hidden(root)).toEqual([]);
  });

  it('ignores ids that are not foldable and toggles sets immutably', () => {
    const root = article(DOC);
    applyFolds(root, new Set(['empty', 'does-not-exist']));
    expect(hidden(root)).toEqual([]);
    const base = new Set(['a']);
    expect(toggleFold(base, 'b')).toEqual(new Set(['a', 'b']));
    expect(toggleFold(base, 'a')).toEqual(new Set());
    expect(base).toEqual(new Set(['a']));
  });

  it('finds the collapsed sections that enclose an element so they can be opened', () => {
    const root = article(DOC);
    const folded = new Set(['title', 'one', 'one-sub', 'last']);
    const target = root.querySelector('#one-sub-a')!;
    expect(foldingAncestors(root, target, folded).sort()).toEqual(['one', 'one-sub', 'title']);
    expect([...revealFolds(root, target, folded)]).toEqual(['last']);
    // A heading that is itself collapsed only opens its ancestors.
    expect([...revealFolds(root, root.querySelector('#one')!, folded)].sort()).toEqual(['last', 'one', 'one-sub']);
  });

  it('lists foldable ids by depth and counts section blocks', () => {
    const root = article(DOC);
    expect(allFoldableIds(root, 2)).toEqual(['title', 'one', 'two', 'last']);
    expect(sectionBlockCount(root, root.querySelector<HTMLElement>('#one')!)).toBe(3);
    expect(sectionBlockCount(root, root.querySelector<HTMLElement>('#empty')!)).toBe(0);
  });

  it('removes every artifact when folding is switched off', () => {
    const root = article(DOC);
    applyFolds(root, new Set(['one']));
    clearFolds(root);
    expect(root.querySelector(`.${FOLD_BUTTON_CLASS}`)).toBeNull();
    expect(root.querySelector('[data-fold-hidden], [data-fold], [data-foldable], [aria-label]')).toBeNull();
  });
});
