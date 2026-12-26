/**
 * Finishes the word being typed on the writing page, in grey after the caret. Tab takes it; typing
 * on, Enter or anything else ignores it, so it never gets in the way. Words come from the document
 * itself: names and terms used before are the ones worth not typing again.
 */
import { StateField, Transaction, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';

const WORD_BEFORE = /[\p{L}][\p{L}\p{N}’'-]{2,}$/u;
const MIN_EXTRA = 3;

/** The rest of the best word in `text` that starts with `typed`: the most used, then the nearest before. */
export function wordEnding(text: string, typed: string): string | null {
  const start = typed.toLocaleLowerCase();
  const seen = new Map<string, { word: string; count: number; last: number }>();
  for (const match of text.matchAll(/[\p{L}][\p{L}\p{N}’'-]{4,}/gu)) {
    const word = match[0].replace(/['’-]+$/u, '');
    const key = word.toLocaleLowerCase();
    if (!key.startsWith(start) || key.length < start.length + MIN_EXTRA) continue;
    const entry = seen.get(key);
    if (entry) { entry.count += 1; entry.last = match.index; } else seen.set(key, { word, count: 1, last: match.index });
  }
  const best = [...seen.values()].sort((a, b) => b.count - a.count || b.last - a.last)[0];
  return best ? best.word.slice(typed.length) : null;
}

const NEARBY = 60_000;
function suggestion(doc: Text, at: number): string | null {
  const line = doc.lineAt(at);
  const typed = WORD_BEFORE.exec(line.text.slice(0, at - line.from))?.[0];
  if (!typed || /^[\p{L}\p{N}]/u.test(line.text.slice(at - line.from))) return null;
  // A long document is searched around the caret only, so typing stays instant.
  const from = Math.max(0, at - NEARBY);
  return wordEnding(`${doc.sliceString(from, at - typed.length)} ${doc.sliceString(at, Math.min(doc.length, at + NEARBY))}`, typed);
}

class GhostWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  override eq(other: GhostWidget) { return other.text === this.text; }
  toDOM() {
    const ghost = document.createElement('span');
    ghost.className = 'cm-live-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.textContent = this.text;
    return ghost;
  }
}

const field = StateField.define<{ at: number; text: string } | null>({
  create: () => null,
  update(value, transaction) {
    if (!transaction.docChanged) return transaction.selection ? null : value;
    if (!transaction.isUserEvent('input.type') || transaction.annotation(Transaction.remote)) return null;
    const range = transaction.state.selection.main;
    const text = range.empty ? suggestion(transaction.state.doc, range.head) : null;
    return text ? { at: range.head, text } : null;
  },
  provide: (self) => EditorView.decorations.from(self, (value) => (value
    ? Decoration.set(Decoration.widget({ widget: new GhostWidget(value.text), side: 1 }).range(value.at)) : Decoration.none)),
});

export function acceptSuggestion(view: EditorView): boolean {
  const value = view.state.field(field, false);
  if (!value) return false;
  const anchor = value.at + value.text.length;
  view.dispatch({ changes: { from: value.at, insert: value.text }, selection: { anchor }, userEvent: 'input.complete' });
  return true;
}

/** Off on touch screens: the phone's keyboard already suggests words. */
export const liveSuggest = (enabled: boolean): Extension => (enabled ? field : []);
