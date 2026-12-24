import { describe, expect, it } from 'vitest';
import { restoreFootnoteAnchors } from './footnotes';

function article(markup: string): HTMLElement {
  const root = document.createElement('article');
  root.innerHTML = markup;
  return root;
}

// What survives sanitization: hrefs and structure, no ids, classes or data attributes.
const SANITIZED = `
  <p>First<sup><a href="#fn-identity">1</a></sup> and again<sup><a href="#fn-identity">1</a></sup>, plus<sup><a href="#fn-2">2</a></sup>.</p>
  <section><ol>
    <li><p>Euler. <a href="#fnref-identity">↩</a> <a href="#fnref-identity-2">↩</a></p></li>
    <li><p>Second. <a href="#fnref-2">↩</a></p></li>
  </ol></section>`;

describe('footnote anchors', () => {
  it('restores definition and reference ids from the markup that survives sanitization', () => {
    const root = article(SANITIZED);
    expect(restoreFootnoteAnchors(root)).toBe(5);
    const items = root.querySelectorAll('li');
    expect(items[0]!.id).toBe('fn-identity');
    expect(items[1]!.id).toBe('fn-2');
    const refs = [...root.querySelectorAll('sup > a')].map((anchor) => anchor.id);
    expect(refs).toEqual(['fnref-identity', 'fnref-identity-2', 'fnref-2']);
    // Every footnote link now resolves to an element.
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[href^="#fn"]')) {
      const target = root.querySelector(`[id="${anchor.getAttribute('href')!.slice(1)}"]`);
      expect(target, anchor.getAttribute('href') ?? '').not.toBeNull();
    }
  });

  it('names the symbol-only links and is idempotent', () => {
    const root = article(SANITIZED);
    restoreFootnoteAnchors(root);
    expect(root.querySelector('li a')?.getAttribute('aria-label')).toBe('Back to the reference in the text');
    expect(root.querySelector('sup a')?.getAttribute('aria-label')).toBe('Footnote 1');
    expect(restoreFootnoteAnchors(root)).toBe(0);
  });

  it('never overwrites existing ids and ignores documents without footnotes', () => {
    const root = article('<p><sup><a id="mine" href="#fn-x">1</a></sup></p><ol><li id="kept"><a href="#fnref-x">↩</a></li></ol>');
    restoreFootnoteAnchors(root);
    expect(root.querySelector('sup a')?.id).toBe('mine');
    expect(root.querySelector('li')?.id).toBe('kept');
    expect(restoreFootnoteAnchors(article('<p>plain <a href="#intro">link</a></p>'))).toBe(0);
  });
});
