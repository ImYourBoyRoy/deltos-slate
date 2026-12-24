/**
 * Footnote anchors for the rendered reader.
 *
 * The sanitizer keeps footnote `href`s (`#fn-x`, `#fnref-x`) but drops the
 * `id`s they point at, so the links would go nowhere. This restores the ids
 * from the markup that survives - every definition carries a back-reference
 * link and every reference is a `<sup>` link - and gives the symbol-only
 * links an accessible name. Existing ids are never overwritten, and nothing
 * outside the rendered article is touched.
 */

import { runSteps, type Steps } from './cooperative';

const REFERENCE = /^#fn-(.+)$/;
const BACKREF = /^#fnref-(.+)$/;

/** Top-level blocks between two time-slice checks. */
const STEP_BLOCKS = 32;
/** Anchors between two time-slice checks (one block may hold thousands of footnotes). */
const STEP_ANCHORS = 96;

/**
 * Cooperative form: the same two document-order passes, run block by block so a
 * large article never becomes one multi-hundred-millisecond query. `blocks` are
 * the article's top-level blocks (every anchor sits inside one); without them the
 * whole `root` is one unit. Returns the number of anchors it created.
 */
export function* restoreFootnoteAnchorsSteps(root: ParentNode, blocks?: readonly ParentNode[]): Steps<number> {
  const units: readonly ParentNode[] = blocks ?? [root];
  let created = 0;
  let any = false;
  let visited = 0;
  for (let index = 0; index < units.length; index += 1) {
    if (index % STEP_BLOCKS === STEP_BLOCKS - 1) yield;
    for (const anchor of units[index]!.querySelectorAll<HTMLAnchorElement>('a[href^="#fnref-"]')) {
      if (++visited % STEP_ANCHORS === 0) yield;
      any = true;
      const definition = anchor.closest('li');
      const href = anchor.getAttribute('href') ?? '';
      const label = BACKREF.exec(href)?.[1];
      if (!definition || !label) continue;
      // The first back-reference of a definition names it; later ones are `label-2`...
      if (!definition.id && !definition.hasAttribute('data-footnote-seen')) {
        definition.id = `fn-${label}`;
        definition.setAttribute('data-footnote-seen', 'true');
        created += 1;
      }
      anchor.setAttribute('aria-label', 'Back to the reference in the text');
    }
  }
  // A document without definitions has nothing to anchor (and no references worth naming).
  if (!any) return 0;
  // References: the n-th link to a definition is `fnref-label` (n = 1) or `fnref-label-n`.
  const seen = new Map<string, number>();
  for (let index = 0; index < units.length; index += 1) {
    if (index % STEP_BLOCKS === STEP_BLOCKS - 1) yield;
    for (const anchor of units[index]!.querySelectorAll<HTMLAnchorElement>('sup > a[href^="#fn-"]')) {
      if (++visited % STEP_ANCHORS === 0) yield;
      const label = REFERENCE.exec(anchor.getAttribute('href') ?? '')?.[1];
      if (!label) continue;
      const count = (seen.get(label) ?? 0) + 1;
      seen.set(label, count);
      if (!anchor.id) {
        anchor.id = count === 1 ? `fnref-${label}` : `fnref-${label}-${count}`;
        created += 1;
      }
      if (!anchor.hasAttribute('aria-label')) anchor.setAttribute('aria-label', `Footnote ${anchor.textContent?.trim() ?? label}`);
    }
  }
  return created;
}

/** Returns the number of anchors it created (0 when the document has no footnotes). */
export function restoreFootnoteAnchors(root: ParentNode): number {
  return runSteps(restoreFootnoteAnchorsSteps(root));
}
