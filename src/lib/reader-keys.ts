/**
 * Read-mode keyboard shortcuts (single keys, like a pager).
 *
 * WCAG 2.1.4: these are character-key shortcuts, so they can be switched off
 * in Settings, are documented in the "Keyboard shortcuts" dialog, and never
 * fire while the user is typing or on a control that already owns the key
 * (Space on a focused button, for example).
 */

export type ReaderAction =
  | 'page-down' | 'page-up'
  | 'line-down' | 'line-up'
  | 'top' | 'bottom'
  | 'previous-heading' | 'next-heading'
  | 'find' | 'outline' | 'shortcuts';

export interface ReaderShortcut {
  action: ReaderAction;
  keys: string[];
  label: string;
}

/** Single source for the handler and the help dialog. */
export const READER_SHORTCUTS: readonly ReaderShortcut[] = [
  { action: 'page-down', keys: ['Space'], label: 'Scroll down a page' },
  { action: 'page-up', keys: ['Shift+Space'], label: 'Scroll up a page' },
  { action: 'line-down', keys: ['j'], label: 'Scroll down a little' },
  { action: 'line-up', keys: ['k'], label: 'Scroll up a little' },
  { action: 'top', keys: ['g g'], label: 'Jump to the top' },
  { action: 'bottom', keys: ['G'], label: 'Jump to the end' },
  { action: 'previous-heading', keys: ['['], label: 'Previous heading' },
  { action: 'next-heading', keys: [']'], label: 'Next heading' },
  { action: 'find', keys: ['/'], label: 'Find in document' },
  { action: 'outline', keys: ['o'], label: 'Show the outline' },
  { action: 'shortcuts', keys: ['?'], label: 'Show keyboard shortcuts' },
];

/** The "g g" chord expires after this long. */
export const CHORD_TIMEOUT_MS = 900;

const INTERACTIVE = [
  'input', 'textarea', 'select', 'button', 'summary', 'a[href]', 'audio[controls]', 'video[controls]',
  '[contenteditable]:not([contenteditable="false"])', '.cm-editor', 'dialog[open]', '[role="dialog"]',
  '[role="alertdialog"]', '[role="menu"]', '[role="menuitem"]', '[role="tab"]', '[role="option"]',
  '[role="listbox"]', '[role="combobox"]', '[role="textbox"]', '[role="checkbox"]', '[role="switch"]',
  '[role="radio"]', '[role="slider"]', '[role="button"]', '[role="link"]', '[role="treeitem"]',
].join(', ');

/** True when the key belongs to whatever is focused (typing, buttons, dialogs, menus). */
export function targetOwnsKeys(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(INTERACTIVE) !== null;
}

export interface ReaderKeyContext {
  /** User preference (Settings → Reading). */
  enabled: boolean;
  /** The rendered reader is visible and a document is open. */
  readerVisible: boolean;
  /** A modal surface (dialog, palette, menu) is open. */
  blocked: boolean;
  /** Visual editing is on: single keys would collide with typing. */
  editing: boolean;
  /** Pending first "g" of the "g g" chord. */
  chordPending: boolean;
}

export interface ReaderKeyResult {
  action: ReaderAction | null;
  /** Whether the next key continues a chord. */
  chordPending: boolean;
}

const NONE: ReaderKeyResult = { action: null, chordPending: false };

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target' | 'defaultPrevented' | 'isComposing'>;

export function readerKeyAction(event: KeyEventLike, context: ReaderKeyContext): ReaderKeyResult {
  if (!context.enabled || !context.readerVisible || context.blocked || context.editing) return NONE;
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return NONE;
  if (targetOwnsKeys(event.target)) return NONE;
  const { key, shiftKey } = event;
  if (key === ' ' || key === 'Spacebar') return { action: shiftKey ? 'page-up' : 'page-down', chordPending: false };
  if (shiftKey && key !== 'G' && key !== '?' && key !== '/') return NONE;
  switch (key) {
    case 'j': return { action: 'line-down', chordPending: false };
    case 'k': return { action: 'line-up', chordPending: false };
    case 'G': return { action: 'bottom', chordPending: false };
    case '[': return { action: 'previous-heading', chordPending: false };
    case ']': return { action: 'next-heading', chordPending: false };
    case '/': return { action: 'find', chordPending: false };
    case 'o': return { action: 'outline', chordPending: false };
    case '?': return { action: 'shortcuts', chordPending: false };
    case 'g': return context.chordPending ? { action: 'top', chordPending: false } : { action: null, chordPending: true };
    default: return NONE;
  }
}

export interface ScrollTarget {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Destination scrollTop for a scrolling action (headings are resolved by the caller). */
export function scrollDestination(action: ReaderAction, scroller: ScrollTarget, lineHeight = 64): number | null {
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const page = Math.max(48, Math.round(scroller.clientHeight * 0.88));
  let next: number;
  switch (action) {
    case 'page-down': next = scroller.scrollTop + page; break;
    case 'page-up': next = scroller.scrollTop - page; break;
    case 'line-down': next = scroller.scrollTop + lineHeight; break;
    case 'line-up': next = scroller.scrollTop - lineHeight; break;
    case 'top': next = 0; break;
    case 'bottom': next = max; break;
    default: return null;
  }
  return Math.min(max, Math.max(0, Math.round(next)));
}

/**
 * Next / previous heading relative to the reading line. `tops` are heading
 * offsets in scroller coordinates (visible headings only), ascending.
 */
export function adjacentHeading(tops: readonly number[], scrollTop: number, direction: 1 | -1, tolerance = 24): number {
  if (direction === 1) return tops.findIndex((top) => top > scrollTop + tolerance);
  for (let index = tops.length - 1; index >= 0; index -= 1) {
    if (tops[index]! < scrollTop - tolerance) return index;
  }
  return -1;
}
