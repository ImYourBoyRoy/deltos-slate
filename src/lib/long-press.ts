/* ./src/lib/long-press.ts
 * What a right click or a long press means.
 *
 * With a mouse it opens the app's menu. A finger's long press belongs to the
 * system: it selects a word and offers Copy, Paste and Share, which would be lost
 * if the app took the event. Only links and pictures have a menu of their own.
 */
export type PressAction = 'app-menu' | 'target-menu' | 'system' | 'nothing';

const TEXT = '.markdown-view, .cm-content, input, textarea, [contenteditable="true"]';

export function pressActionFor(event: Pick<Event, 'target'>, android: boolean): PressAction {
  // Touch screens on computers keep the app's menu: it replaces the browser's own.
  // Chromium sends contextmenu as a PointerEvent; the DOM types say MouseEvent.
  const pointer = 'pointerType' in event ? event.pointerType : undefined;
  if (!android || pointer === 'mouse') return 'app-menu';
  if (!(event.target instanceof Element)) return 'nothing';
  const editing = event.target.closest('[contenteditable="true"]');
  if (!editing && event.target.closest('.markdown-view :is(a[href], img[src])')) return 'target-menu';
  return event.target.closest(TEXT) ? 'system' : 'nothing';
}
