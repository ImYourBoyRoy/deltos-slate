/**
 * View-only heading collapse for the rendered reader.
 *
 * A "section" is a top-level heading plus the top-level blocks that follow it
 * until the next heading of the same or a higher level. Folding only toggles a
 * data attribute on those blocks: the Markdown source, the source map and the
 * document's dirty state are never involved. Nothing here touches text inside
 * headings (the toggle button carries no text of its own), so selection and
 * source-map projection keep working.
 */
import { runSteps, type Steps } from './cooperative';
import { MOUNT_CHUNK_ATTRIBUTE, topLevelBlocks as mountedTopLevelBlocks } from './large-document-mount';

export const FOLD_BUTTON_CLASS = 'heading-fold';
/** Set on blocks hidden by a collapsed ancestor heading. */
export const FOLD_HIDDEN_ATTRIBUTE = 'data-fold-hidden';
/** Set on a heading whose section is collapsed. */
export const FOLD_STATE_ATTRIBUTE = 'data-fold';
/** Set on headings that own at least one block (and so get a toggle). */
export const FOLDABLE_ATTRIBUTE = 'data-foldable';

const HEADING = /^H([1-6])$/;

export function headingLevel(element: Element): number {
  const match = HEADING.exec(element.tagName);
  return match ? Number(match[1]) : 0;
}

/** Blocks in document order, looking through the chunk wrappers of large read-only mounts. */
export function topLevelBlocks(root: HTMLElement): HTMLElement[] {
  return mountedTopLevelBlocks(root).filter((child) => !child.classList.contains('block-handle-layer'));
}

/** The same list as `topLevelBlocks`, produced in steps (a 5 MiB article has tens of thousands). */
export function* topLevelBlocksSteps(root: HTMLElement): Steps<HTMLElement[]> {
  const blocks: HTMLElement[] = [];
  let sinceYield = 0;
  for (const child of root.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.hasAttribute(MOUNT_CHUNK_ATTRIBUTE)) {
      for (const inner of child.children) {
        if (inner instanceof HTMLElement && !inner.classList.contains('block-handle-layer')) blocks.push(inner);
      }
      sinceYield += child.childElementCount;
    } else {
      if (!child.classList.contains('block-handle-layer')) blocks.push(child);
      sinceYield += 1;
    }
    if (sinceYield >= 256) {
      sinceYield = 0;
      yield;
    }
  }
  return blocks;
}

function isBlockParent(parent: Element | null, root: HTMLElement): boolean {
  return parent === root || (parent?.hasAttribute(MOUNT_CHUNK_ATTRIBUTE) === true && parent.parentElement === root);
}

/** Top-level headings that own content, in document order. */
export function foldableHeadings(root: HTMLElement, blocks: readonly HTMLElement[] = topLevelBlocks(root)): HTMLElement[] {
  return blocks.filter((block) => block.getAttribute(FOLDABLE_ATTRIBUTE) === 'true' && block.id);
}

function headingLabel(heading: HTMLElement): string {
  // The fold button has no text of its own (only an accessible name), so the
  // heading's text content is already the label: no clone of every heading.
  return (heading.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Write an attribute only when it differs, so unchanged headings cost no style invalidation. */
function setAttributeIfChanged(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Blocks between two time-slice checks of the cooperative loops. */
const STEP_BLOCKS = 64;

function createToggle(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = FOLD_BUTTON_CLASS;
  button.setAttribute('data-fold-toggle', 'true');
  // Not part of the document's text or its tab order inside editors: the
  // buttons are only created for the read-only reader.
  button.contentEditable = 'false';
  return button;
}

/**
 * Create (or refresh) one toggle per foldable heading and mark which headings
 * own content. Idempotent: safe to call after every mount.
 */
export function* decorateFoldableHeadingsSteps(root: HTMLElement, blocks: readonly HTMLElement[] = topLevelBlocks(root)): Steps<void> {
  for (let index = 0; index < blocks.length; index += 1) {
    if (index % STEP_BLOCKS === STEP_BLOCKS - 1) yield;
    const block = blocks[index]!;
    const level = headingLevel(block);
    if (!level) continue;
    const next = blocks[index + 1];
    const nextLevel = next ? headingLevel(next) : 0;
    const owns = Boolean(next) && !(nextLevel > 0 && nextLevel <= level);
    const existing = block.querySelector<HTMLButtonElement>(`:scope > .${FOLD_BUTTON_CLASS}`);
    if (!owns || !block.id) {
      existing?.remove();
      block.removeAttribute(FOLDABLE_ATTRIBUTE);
      block.removeAttribute(FOLD_STATE_ATTRIBUTE);
      continue;
    }
    setAttributeIfChanged(block, FOLDABLE_ATTRIBUTE, 'true');
    // The toggle is a button inside the heading, which would otherwise leak
    // its label into the heading's accessible name. Name the heading from its
    // own text explicitly; the button keeps its own name and state.
    setAttributeIfChanged(block, 'aria-label', headingLabel(block));
    if (!existing) block.prepend(createToggle());
  }
}

export function decorateFoldableHeadings(root: HTMLElement, blocks?: readonly HTMLElement[]): void {
  runSteps(decorateFoldableHeadingsSteps(root, blocks));
}

/** Remove every fold artifact (edit mode, teardown). */
export function clearFolds(root: HTMLElement): void {
  root.querySelectorAll(`.${FOLD_BUTTON_CLASS}`).forEach((node) => node.remove());
  root.querySelectorAll(`[${FOLD_HIDDEN_ATTRIBUTE}]`).forEach((node) => node.removeAttribute(FOLD_HIDDEN_ATTRIBUTE));
  root.querySelectorAll(`[${FOLD_STATE_ATTRIBUTE}], [${FOLDABLE_ATTRIBUTE}]`).forEach((node) => {
    node.removeAttribute(FOLD_STATE_ATTRIBUTE);
    node.removeAttribute(FOLDABLE_ATTRIBUTE);
    node.removeAttribute('aria-label');
  });
}

/**
 * Apply a folded set (heading ids) to the DOM. Nested folds compose: a block
 * is hidden when any collapsed ancestor section contains it.
 * Returns the number of blocks hidden.
 */
export function* applyFoldsSteps(root: HTMLElement, folded: ReadonlySet<string>, blocks: readonly HTMLElement[] = topLevelBlocks(root)): Steps<number> {
  let hideAtOrBelow = 0;
  let hiddenCount = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    if (index % STEP_BLOCKS === STEP_BLOCKS - 1) yield;
    const block = blocks[index]!;
    const level = headingLevel(block);
    if (level && hideAtOrBelow && level <= hideAtOrBelow) hideAtOrBelow = 0;
    const hidden = hideAtOrBelow !== 0;
    if (hidden) {
      setAttributeIfChanged(block, FOLD_HIDDEN_ATTRIBUTE, 'true');
      hiddenCount += 1;
    } else if (block.hasAttribute(FOLD_HIDDEN_ATTRIBUTE)) block.removeAttribute(FOLD_HIDDEN_ATTRIBUTE);
    if (!level) continue;
    const foldable = block.getAttribute(FOLDABLE_ATTRIBUTE) === 'true';
    const collapsed = foldable && folded.has(block.id);
    const toggle = block.querySelector<HTMLButtonElement>(`:scope > .${FOLD_BUTTON_CLASS}`);
    if (collapsed) setAttributeIfChanged(block, FOLD_STATE_ATTRIBUTE, 'collapsed');
    else if (foldable) setAttributeIfChanged(block, FOLD_STATE_ATTRIBUTE, 'expanded');
    else if (block.hasAttribute(FOLD_STATE_ATTRIBUTE)) block.removeAttribute(FOLD_STATE_ATTRIBUTE);
    if (toggle) {
      setAttributeIfChanged(toggle, 'aria-expanded', String(!collapsed));
      setAttributeIfChanged(toggle, 'aria-label', `${collapsed ? 'Expand' : 'Collapse'} section: ${block.getAttribute('aria-label') ?? ''}`);
      const title = collapsed ? 'Expand section' : 'Collapse section';
      if (toggle.title !== title) toggle.title = title;
    }
    if (collapsed && !hidden) hideAtOrBelow = level;
  }
  return hiddenCount;
}

export function applyFolds(root: HTMLElement, folded: ReadonlySet<string>, blocks?: readonly HTMLElement[]): number {
  return runSteps(applyFoldsSteps(root, folded, blocks));
}

/** Every foldable heading id, optionally limited to levels at or below `maxLevel` (deepest). */
export function allFoldableIds(root: HTMLElement, maxLevel = 6, blocks?: readonly HTMLElement[]): string[] {
  return foldableHeadings(root, blocks).filter((heading) => headingLevel(heading) <= maxLevel).map((heading) => heading.id);
}

/** Toggle one heading id in a folded set; returns a new set. */
export function toggleFold(folded: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(folded);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/**
 * Ids of the collapsed headings whose sections contain `element`, so they can
 * be opened before something inside is revealed (find, anchors, restore).
 */
export function foldingAncestors(root: HTMLElement, element: Element, folded: ReadonlySet<string>): string[] {
  const blocks = topLevelBlocks(root);
  let block: Element | null = element;
  while (block && !isBlockParent(block.parentElement, root)) block = block.parentElement;
  const index = block ? blocks.indexOf(block as HTMLElement) : -1;
  if (index < 0) return [];
  const result: string[] = [];
  // The nearest preceding heading of each lower level encloses the element.
  let ceiling = headingLevel(blocks[index]!) || 7;
  for (let position = index - 1; position >= 0 && ceiling > 1; position -= 1) {
    const candidate = blocks[position]!;
    const level = headingLevel(candidate);
    if (level && level < ceiling) {
      ceiling = level;
      if (folded.has(candidate.id)) result.push(candidate.id);
    }
  }
  return result;
}

/** A folded set with every enclosing section of `element` opened. */
export function revealFolds(root: HTMLElement, element: Element, folded: ReadonlySet<string>): Set<string> {
  const next = new Set(folded);
  // A heading that is itself folded stays folded: only its ancestors open.
  foldingAncestors(root, element, folded).forEach((id) => next.delete(id));
  return next;
}

/** Number of top-level blocks a heading's section owns (for tooltips and tests). */
export function sectionBlockCount(root: HTMLElement, heading: HTMLElement): number {
  const blocks = topLevelBlocks(root);
  const start = blocks.indexOf(heading);
  if (start < 0) return 0;
  const level = headingLevel(heading);
  let count = 0;
  for (let index = start + 1; index < blocks.length; index += 1) {
    const nextLevel = headingLevel(blocks[index]!);
    if (nextLevel && nextLevel <= level) break;
    count += 1;
  }
  return count;
}
