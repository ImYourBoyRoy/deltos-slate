/** Keys on the writing page. Enter starts a new paragraph, the way it does in any word processor. */
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, type EditorState, type StateCommand } from '@codemirror/state';
import { deleteMarkupBackward, insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import type { EditorView, KeyBinding } from '@codemirror/view';
import { completionStatus } from '@codemirror/autocomplete';
import { acceptSuggestion } from './live-suggest';
import { enterLiveTable, liveBlockField } from './live-preview';

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

function around(state: EditorState, at: number, names: RegExp): SyntaxNode | null {
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, side); node; node = node.parent) if (names.test(node.name)) return node;
  }
  return null;
}

const MARKER = /^(\s*)(?:[-+*]|\d{1,9}[.)])(?:\s+\[[ xX]\])?(?:\s+|$)/;
const inCode = (state: EditorState, at: number) => {
  const code = around(state, at, /^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock)$/);
  if (!code) return false;
  // The end of the closing fence is outside the code.
  return !(code.name === 'FencedCode' && at === code.to && code.getChildren('CodeMark').length > 1);
};

/** Enter after "| Item | Price |": that is the top row of a table, so make the table. */
export const liveTableFromRow: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  if (state.readOnly || !range.empty || range.head !== line.to || completionStatus(state) === 'active') return false;
  const cells = /^\|(.+)\|\s*$/.exec(line.text)?.[1]?.split(/(?<!\\)\|/);
  if (!cells || cells.length < 2 || cells.every((cell) => /^[\s:-]*$/.test(cell))) return false;
  if (inCode(state, line.from) || (line.number > 1 && state.doc.line(line.number - 1).text.trim())) return false;
  const lead = `${line.text.trimEnd()}\n|${' --- |'.repeat(cells.length)}\n| `;
  const next = line.number < state.doc.lines && state.doc.line(line.number + 1).text.trim() ? '\n' : '';
  dispatch(state.update({
    changes: { from: line.from, to: line.to, insert: `${lead}${'  |'.repeat(cells.length)}${next}` },
    selection: { anchor: line.from + lead.length }, scrollIntoView: true, userEvent: 'input',
  }));
  return true;
};

/** Enter: a new list item in a list, a new line in code, and otherwise a new paragraph. */
export const liveEnter: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  // An open menu takes Enter: it is choosing, not writing.
  if (state.readOnly || state.selection.ranges.length > 1 || completionStatus(state) === 'active') return false;
  const line = state.doc.lineAt(range.from);
  if (inCode(state, range.from)) return false;
  const item = MARKER.exec(line.text);
  if (item) {
    const content = line.text.slice(item[0].length).trim();
    if (!content && !item[1]) {
      // Enter on an empty item leaves the list. The blank line keeps the next text out of it.
      const before = line.number > 1 && state.doc.line(line.number - 1).text.trim() ? '\n' : '';
      dispatch(state.update({ changes: { from: line.from, to: line.to, insert: before }, selection: { anchor: line.from + before.length }, scrollIntoView: true, userEvent: 'input' }));
      return true;
    }
    return insertNewlineContinueMarkup({ state, dispatch });
  }
  if (/^\s*>/.test(line.text)) return insertNewlineContinueMarkup({ state, dispatch });
  if (!line.text.trim()) return false;
  const lead = around(state, range.from, /^ListItem$/) ? /^\s*/.exec(line.text)![0] : '';
  const before = state.doc.sliceString(line.from, range.from).trim();
  const insert = before ? `\n\n${lead}` : '\n\n';
  // The space at the split belongs to neither paragraph.
  let { from, to } = range;
  while (to < state.doc.lineAt(range.to).to && state.doc.sliceString(to, to + 1) === ' ') to += 1;
  while (before && from > line.from && state.doc.sliceString(from - 1, from) === ' ') from -= 1;
  dispatch(state.update({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** Shift+Enter: a new line in the same paragraph. */
export const liveLineBreak: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  if (state.readOnly || inCode(state, range.from)) return false;
  const line = state.doc.lineAt(range.from);
  const insert = `${line.text.trim() ? '\\' : ''}\n`;
  dispatch(state.update({ changes: { from: range.from, to: range.to, insert }, selection: { anchor: range.from + insert.length }, scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** Backspace at the start of a paragraph joins it to the one above; on a marker it removes the marker. */
export const liveBackspace: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  if (state.readOnly || !range.empty || state.selection.ranges.length > 1 || inCode(state, range.from)) return false;
  const line = state.doc.lineAt(range.from);
  const before = line.text.slice(0, range.from - line.from);
  const heading = /^\s{0,3}#{1,6}\s+$/.exec(before);
  if (heading) {
    dispatch(state.update({ changes: { from: line.from, to: range.from }, scrollIntoView: true, userEvent: 'delete.backward' }));
    return true;
  }
  const item = MARKER.exec(line.text);
  if (item && before.length <= item[0].length && before.trim() && range.from - line.from === item[0].length) {
    const from = line.from + item[1]!.length;
    // A nested item moves out one level; at the outer level the marker goes and the text stays.
    if (item[1]) return liveOutdent({ state, dispatch });
    const gap = line.number > 1 && state.doc.line(line.number - 1).text.trim() ? '\n' : '';
    dispatch(state.update({ changes: { from, to: range.from, insert: gap }, scrollIntoView: true, userEvent: 'delete.backward' }));
    return true;
  }
  if (before.trim() || line.number === 1) return deleteMarkupBackward({ state, dispatch });
  let above = line.number - 1;
  while (above > 1 && !state.doc.line(above).text.trim()) above -= 1;
  if (above === line.number - 1 && state.doc.line(above).text.trim()) return deleteMarkupBackward({ state, dispatch });
  const target = state.doc.line(above);
  const drawn = state.field(liveBlockField, false)?.blocks.some((block) => target.from >= block.from && target.to <= block.to);
  if (drawn && line.text.trim()) return true;
  const joined = target.text.trimEnd();
  const space = joined && line.text.trim() ? ' ' : '';
  dispatch(state.update({
    changes: { from: target.from + joined.length, to: range.from, insert: space },
    selection: { anchor: target.from + joined.length + space.length },
    scrollIntoView: true,
    userEvent: 'delete.backward',
  }));
  return true;
};

function itemLines(state: EditorState): { from: number; to: number; item: SyntaxNode } | null {
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  if (!MARKER.test(line.text)) return null;
  let item: SyntaxNode | null = syntaxTree(state).resolveInner(line.from + /^\s*/.exec(line.text)![0].length, 1);
  while (item && item.name !== 'ListItem') item = item.parent;
  return item ? { from: line.number, to: Math.max(state.doc.lineAt(item.to).number, state.doc.lineAt(range.to).number), item } : null;
}

/** Tab in a list: make the item part of the one above. */
export const liveIndent: StateCommand = ({ state, dispatch }) => {
  const lines = itemLines(state);
  if (!lines || state.readOnly) return false;
  const previous = lines.item.prevSibling;
  if (previous?.name !== 'ListItem') return true;
  const mark = previous.getChild('ListMark')!;
  const spaces = ' '.repeat(mark.to - mark.from + 1);
  const changes = [];
  for (let number = lines.from; number <= lines.to; number += 1) if (state.doc.line(number).text.trim()) changes.push({ from: state.doc.line(number).from, insert: spaces });
  dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input.indent' }));
  return true;
};

export const liveOutdent: StateCommand = ({ state, dispatch }) => {
  const lines = itemLines(state);
  if (!lines || state.readOnly) return false;
  const parent = lines.item.parent?.parent;
  if (parent?.name !== 'ListItem') return true;
  const column = (at: number) => at - state.doc.lineAt(at).from;
  const width = Math.max(1, column(lines.item.from) - column(parent.from));
  const changes = [];
  for (let number = lines.from; number <= lines.to; number += 1) {
    const line = state.doc.line(number);
    const lead = Math.min(width, /^\s*/.exec(line.text)![0].length);
    if (lead) changes.push({ from: line.from, to: line.from + lead });
  }
  dispatch(state.update({ changes, selection: EditorSelection.cursor(state.update({ changes }).changes.mapPos(state.selection.main.head)), scrollIntoView: true, userEvent: 'delete.dedent' }));
  return true;
};

export const liveKeymap: readonly KeyBinding[] = [
  {
    key: 'Enter',
    run: (view: EditorView) => {
      if (!liveTableFromRow(view)) return liveEnter(view);
      const { head } = view.state.selection.main;
      enterLiveTable(view, head, head);
      return true;
    },
    shift: (view: EditorView) => liveLineBreak(view),
  },
  { key: 'Backspace', run: (view: EditorView) => liveBackspace(view) },
  { key: 'Tab', run: (view: EditorView) => completionStatus(view.state) !== 'active' && (acceptSuggestion(view) || liveIndent(view)), shift: (view: EditorView) => liveOutdent(view) },
];
