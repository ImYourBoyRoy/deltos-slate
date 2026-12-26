/* ./src/lib/caret-reveal.ts
 * Keeping the line being edited above the on-screen keyboard.
 *
 * The keyboard covers the page instead of resizing it (layout-policy.ts), so the
 * browser believes a caret low on the page is still visible and leaves it hidden.
 */

/** Room kept between the caret and the edge of the area that shows it, in CSS px. */
const MARGIN = 28;

function isTextEntry(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element.closest('[contenteditable="true"]')) return true;
  return element instanceof HTMLTextAreaElement
    || (element instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'range'].includes(element.type));
}

function caretBox(field: HTMLElement): DOMRect {
  const selection = field.ownerDocument.getSelection();
  if (selection?.rangeCount && selection.focusNode && field.contains(selection.focusNode)) {
    const range = field.ownerDocument.createRange();
    range.setStart(selection.focusNode, selection.focusOffset);
    range.collapse(true);
    const box = range.getClientRects()[0];
    if (box && box.height > 0) return box;
    // An empty line has no caret box: use the element that holds it.
    const holder = selection.focusNode instanceof Element ? selection.focusNode : selection.focusNode.parentElement;
    if (holder && field.contains(holder)) return holder.getBoundingClientRect();
  }
  return field.getBoundingClientRect();
}

function scrollerOf(element: Element): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/** How far a scroller has to move so `caret` sits inside `area`; 0 when it already does. */
export function revealOffset(
  caret: { top: number; bottom: number },
  area: { top: number; bottom: number },
  margin = MARGIN,
): number {
  if (caret.bottom > area.bottom - margin) {
    // Never push the top of a tall line out of view to show its end.
    return Math.max(0, Math.min(caret.bottom - (area.bottom - margin), caret.top - area.top));
  }
  if (caret.top < area.top) return caret.top - area.top - margin;
  return 0;
}

/** Scroll the focused field's caret into the part of the page that is still visible. */
export function revealCaret(doc: Document = document): void {
  const field = doc.activeElement;
  if (!isTextEntry(field)) return;
  const scroller = field.scrollHeight > field.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(field).overflowY)
    ? field
    : scrollerOf(field);
  if (!scroller) return;
  const offset = revealOffset(caretBox(field), scroller.getBoundingClientRect());
  if (offset) scroller.scrollBy({ top: offset, behavior: 'instant' });
}
