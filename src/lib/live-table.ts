/** A table on the writing page: drawn by the reading view, typed in cell by cell. */
import type { EditorView } from '@codemirror/view';
import type { FormatAction } from './formatting';
import { editGfmTable, type TableEditAction } from './table-edit';
import type { LiveFragmentHandle } from './live-preview';

export interface LiveTableHost {
  /** Bold, italic and the rest, for the text selected in the open cell. */
  format?(action: FormatAction): void;
  mountFragment(target: HTMLElement, markdown: string, onRendered: () => void): LiveFragmentHandle;
}

export interface CellRange { from: number; to: number; missing: number }

/** Where one cell's text is in a table's Markdown. Row 0 is the header; the `---` line does not count. */
export function cellRange(markdown: string, row: number, column: number): CellRange | null {
  const lines = markdown.split('\n');
  const index = row === 0 ? 0 : row + 1;
  const text = lines[index];
  if (text === undefined) return null;
  const start = lines.slice(0, index).reduce((sum, entry) => sum + entry.length + 1, 0);
  const pipes: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '|') pipes.push(at);
  }
  const lead = /^\s*/.exec(text)![0].length;
  const edges = pipes[0] === lead ? [...pipes] : [lead - 1, ...pipes];
  const closed = pipes.length > 0 && !text.slice(pipes.at(-1)! + 1).trim() && edges.length > 1;
  if (!closed) edges.push(text.length);
  if (column >= edges.length - 1) return { from: start + text.trimEnd().length, to: start + text.trimEnd().length, missing: column - (edges.length - 2) };
  let from = edges[column]! + 1;
  let to = edges[column + 1]!;
  while (from < to && /\s/.test(text[from]!)) from += 1;
  while (to > from && /\s/.test(text[to - 1]!)) to -= 1;
  // An empty cell: write after its first space.
  if (from === to) { from = Math.min(edges[column]! + 2, edges[column + 1]!); to = from; }
  return { from: start + from, to: start + to, missing: 0 };
}

/** Text typed in a cell as Markdown for that cell: one line, and a `|` that does not split it. */
export function cellMarkdown(typed: string): string {
  return typed.replace(/\r\n?|\n/g, ' ').replace(/(\\*)\|/g, (_all, slashes: string) => `${slashes}${slashes.length % 2 ? '' : '\\'}|`);
}

export const FORMAT_KEYS: Readonly<Record<string, FormatAction>> = { b: 'bold', i: 'italic', u: 'underline' };

const TOOLS: readonly { action: TableEditAction | 'text'; label: string }[] = [
  { action: 'add-row', label: 'Add row' },
  { action: 'add-column', label: 'Add column' },
  { action: 'delete-row', label: 'Delete row' },
  { action: 'delete-column', label: 'Delete column' },
];

const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

export class LiveTable {
  readonly dom: HTMLElement;
  readonly #view: EditorView;
  readonly #fragment: LiveFragmentHandle;
  readonly #host: LiveTableHost;
  #markdown: string;
  #drawn: string;
  #cell: { element: HTMLElement; row: number; column: number } | null = null;
  #closing = false;
  #next: { row: number; column: number } | null = null;

  constructor(view: EditorView, markdown: string, host: LiveTableHost) {
    this.#view = view;
    this.#host = host;
    this.#markdown = markdown;
    this.#drawn = markdown;
    this.dom = document.createElement('div');
    this.dom.className = 'cm-live-table';
    this.dom.contentEditable = 'false';
    const target = document.createElement('div');
    const tools = document.createElement('div');
    tools.className = 'cm-live-table-tools';
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'Table');
    for (const { action, label } of TOOLS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => this.#edit(action as TableEditAction));
      tools.append(button);
    }
    this.dom.append(target, tools);
    this.dom.addEventListener('mousedown', this.#press, true);
    this.dom.addEventListener('click', this.#click, true);
    this.dom.addEventListener('input', () => this.#typed());
    this.dom.addEventListener('keydown', this.#key);
    this.dom.addEventListener('focusout', this.#left);
    // Some phone keyboards report Enter only as the line break they are about to make.
    this.dom.addEventListener('beforeinput', (event) => {
      if (!this.#cell || (event.inputType !== 'insertParagraph' && event.inputType !== 'insertLineBreak')) return;
      event.preventDefault();
      this.#enterKey();
    });
    this.dom.addEventListener('paste', (event) => {
      if (!this.#cell) return;
      event.preventDefault();
      event.stopPropagation();
      const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\s*\n\s*/g, ' ');
      document.execCommand('insertText', false, text);
    });
    this.#fragment = host.mountFragment(target, markdown, () => {
      const next = this.#next;
      if (next) { this.#next = null; this.focusCell(next.row, next.column); }
      view.requestMeasure();
    });
  }

  #from(): number { return this.#view.posAtDOM(this.dom); }
  #rows(): HTMLTableRowElement[] { return [...this.dom.querySelectorAll('tr')]; }
  #cellAt(target: EventTarget | null) {
    const element = (target as HTMLElement | null)?.closest?.<HTMLElement>('td, th');
    const row = element ? this.#rows().indexOf(element.parentElement as HTMLTableRowElement) : -1;
    return element && row >= 0 ? { element, row, column: [...element.parentElement!.children].indexOf(element) } : null;
  }

  #press = (event: MouseEvent) => {
    const at = this.#cellAt(event.target);
    if (!at || this.#view.state.readOnly || at.element === this.#cell?.element) return;
    // The cell becomes editable first, so this same press puts the caret in it.
    this.#open(at.element, at.row, at.column);
  };

  #click = (event: MouseEvent) => {
    if (this.#cellAt(event.target)) { event.preventDefault(); event.stopPropagation(); this.#cell?.element.focus({ preventScroll: true }); }
  };

  #open(element: HTMLElement, row: number, column: number) {
    this.#close();
    const range = cellRange(this.#markdown, row, column);
    if (!range) return;
    this.#cell = { element, row, column };
    element.contentEditable = 'true';
    element.enterKeyHint = 'next';
    element.classList.add('is-editing');
    element.textContent = range.missing ? '' : this.#markdown.slice(range.from, range.to);
  }

  #close() {
    const cell = this.#cell;
    if (!cell) return;
    this.#cell = null;
    // Browsers report focus as lost here; the next cell is about to take it.
    this.#closing = true;
    cell.element.removeAttribute('contenteditable');
    this.#closing = false;
    cell.element.classList.remove('is-editing');
  }

  focusCell(row: number, column: number) {
    const element = this.#rows()[row]?.children[column] as HTMLElement | undefined;
    if (!element) return;
    if (element !== this.#cell?.element) this.#open(element, row, column);
    element.focus();
    const selection = window.getSelection();
    selection?.selectAllChildren(element);
    selection?.collapseToEnd();
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  #typed() {
    const cell = this.#cell;
    if (!cell) return;
    const range = cellRange(this.#markdown, cell.row, cell.column);
    if (!range) return;
    const text = cellMarkdown(cell.element.textContent ?? '');
    const insert = range.missing ? `${' |'.repeat(range.missing - 1)} ${text} |` : text;
    if (!range.missing && this.#markdown.slice(range.from, range.to).trim() === text.trim()) return;
    const base = this.#from();
    this.#view.dispatch({ changes: { from: base + range.from, to: base + range.to, insert }, userEvent: 'input.type' });
    this.syncSelection();
  }

  /** Tell the page which text is selected, so the formatting bar acts on this cell. */
  syncSelection() {
    const cell = this.#cell;
    const range = cell && cellRange(this.#markdown, cell.row, cell.column);
    const native = window.getSelection();
    if (!cell || !range || !native?.rangeCount || !cell.element.contains(native.anchorNode)) return;
    const measure = (node: Node | null, offset: number) => {
      const probe = document.createRange();
      probe.selectNodeContents(cell.element);
      if (node) probe.setEnd(node, offset);
      return Math.min(probe.toString().length, range.to - range.from);
    };
    const base = this.#from() + range.from;
    this.#view.dispatch({ selection: { anchor: base + measure(native.anchorNode, native.anchorOffset), head: base + measure(native.focusNode, native.focusOffset) } });
  }

  /** Put the caret in the cell that holds this place in the Markdown, as soon as the table is drawn. */
  enter(from: number, to: number): boolean {
    const at = from - this.#from();
    if (at < 0 || at > this.#markdown.length) return false;
    const rows = this.#markdown.split('\n').length - 1;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; ; column += 1) {
        const range = cellRange(this.#markdown, row, column);
        if (!range || range.missing) break;
        if (at > range.to) continue;
        if (!this.#rows().length) this.#next = { row, column };
        else { this.focusCell(row, column); this.restoreSelection(from, to); }
        return true;
      }
    }
    return false;
  }

  /** Put the caret back in the open cell after the formatting bar changed it. */
  restoreSelection(from: number, to: number): boolean {
    const cell = this.#cell;
    const range = cell && cellRange(this.#markdown, cell.row, cell.column);
    if (!cell || !range) return false;
    const base = this.#from() + range.from;
    const text = cell.element.firstChild ?? cell.element.appendChild(document.createTextNode(''));
    const clamp = (offset: number) => Math.max(0, Math.min((text.textContent ?? '').length, offset - base));
    window.getSelection()?.setBaseAndExtent(text, clamp(from), text, clamp(to));
    return true;
  }

  #edit(action: TableEditAction) {
    const cell = this.#cell;
    const rowIndex = cell && cell.row > 0 ? cell.row - 1 : undefined;
    const result = editGfmTable(this.#markdown, { from: 0, to: this.#markdown.length }, action, { rowIndex, columnIndex: cell?.column });
    if (!result) return;
    this.#next = {
      row: action === 'add-row' ? (cell?.row ?? this.#rows().length - 1) + 1 : Math.max(0, (cell?.row ?? 1) - (action === 'delete-row' ? 1 : 0)),
      column: action === 'add-column' ? (cell?.column ?? 0) + 1 : Math.max(0, (cell?.column ?? 0) - (action === 'delete-column' ? 1 : 0)),
    };
    this.#close();
    const base = this.#from();
    this.#view.dispatch({ changes: { from: base, to: base + this.#markdown.length, insert: result.source } });
  }

  #leave(after: boolean) {
    const base = this.#from();
    const { doc } = this.#view.state;
    const end = base + this.#markdown.length;
    this.#view.focus();
    // A blank line keeps the next text out of the table.
    if (after && doc.length <= end + 1) this.#view.dispatch({ changes: { from: end, to: doc.length, insert: '\n\n' }, selection: { anchor: end + 2 }, scrollIntoView: true });
    else if (after) this.#view.dispatch({ selection: { anchor: Math.min(doc.length, end + 2) }, scrollIntoView: true });
    else this.#view.dispatch({ selection: { anchor: Math.max(0, base - 1) }, scrollIntoView: true });
  }

  #key = (event: KeyboardEvent) => {
    const cell = this.#cell;
    if (!cell || event.isComposing) return;
    const rows = this.#rows();
    const columns = rows[0]?.children.length ?? 1;
    const go = (row: number, column: number) => { event.preventDefault(); event.stopPropagation(); this.focusCell(row, column); };
    const format = event.ctrlKey || event.metaKey ? FORMAT_KEYS[event.key.toLowerCase()] : undefined;
    if (format && !event.shiftKey && !event.altKey) { event.preventDefault(); event.stopPropagation(); this.syncSelection(); this.#host.format?.(format); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') { event.preventDefault(); event.stopPropagation(); window.getSelection()?.selectAllChildren(cell.element); return; }
    if (event.key === 'Tab') {
      const at = cell.row * columns + cell.column + (event.shiftKey ? -1 : 1);
      if (at < 0) { event.preventDefault(); this.#leave(false); return; }
      if (at >= rows.length * columns) { event.preventDefault(); this.#next = { row: cell.row + 1, column: 0 }; this.#addLastRow(); return; }
      go(Math.floor(at / columns), at % columns);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      this.#enterKey();
    } else if (event.key === 'ArrowDown' && cell.row + 1 < rows.length) go(cell.row + 1, cell.column);
    else if (event.key === 'ArrowUp' && cell.row > 0) go(cell.row - 1, cell.column);
    else if (event.key === 'ArrowDown' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.#leave(true); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); this.#leave(false); }
    else if (event.key.length > 1) queueMicrotask(() => this.syncSelection());
  };

  /**
   * A phone keyboard has no Tab: there Enter goes on to the next cell. The end of the table works like the
   * end of a list: Enter adds a row, and Enter in an empty row ends the table.
   */
  #enterKey() {
    const cell = this.#cell;
    if (!cell) return;
    const rows = this.#rows();
    const empty = this.#emptyRow(cell.row);
    if (TOUCH && !empty && cell.column + 1 < (rows[0]?.children.length ?? 1)) { this.focusCell(cell.row, cell.column + 1); return; }
    if (cell.row + 1 < rows.length) { this.focusCell(cell.row + 1, TOUCH ? 0 : cell.column); return; }
    if (!empty) { this.#next = { row: cell.row + 1, column: 0 }; this.#addLastRow(); return; }
    if (rows.length > 2) this.#dropLastRow();
    this.#leave(true);
  }

  #emptyRow(row: number): boolean {
    return [...(this.#rows()[row]?.children ?? [])].every((element) => !element.textContent?.trim() && !element.querySelector('img, svg'));
  }

  #dropLastRow() {
    const result = editGfmTable(this.#markdown, { from: 0, to: this.#markdown.length }, 'delete-row', { rowIndex: this.#rows().length - 2 });
    if (!result) return;
    this.#close();
    const base = this.#from();
    this.#view.dispatch({ changes: { from: base, to: base + this.#markdown.length, insert: result.source } });
  }

  #addLastRow() {
    const next = this.#next;
    const result = editGfmTable(this.#markdown, { from: 0, to: this.#markdown.length }, 'add-row', {});
    if (!result) { this.#next = null; return; }
    this.#close();
    this.#next = next;
    const base = this.#from();
    this.#view.dispatch({ changes: { from: base, to: base + this.#markdown.length, insert: result.source } });
  }

  #left = (event: FocusEvent) => {
    if (this.#closing || this.dom.contains(event.relatedTarget as Node | null)) return;
    this.#close();
    this.#draw(true);
  };

  #draw(force = false) {
    if (this.#cell || (!force && this.#drawn === this.#markdown)) return;
    this.#drawn = this.#markdown;
    this.#fragment.setMarkdown(this.#markdown);
  }

  setMarkdown(markdown: string) {
    if (markdown === this.#markdown) return;
    this.#markdown = markdown;
    const cell = this.#cell;
    if (!cell) { this.#draw(true); return; }
    // Undo or the formatting bar changed the open cell from outside.
    const range = cellRange(markdown, cell.row, cell.column);
    const text = range && !range.missing ? markdown.slice(range.from, range.to) : '';
    if (cellMarkdown(cell.element.textContent ?? '').trim() !== text.trim()) cell.element.textContent = text;
  }

  destroy() { this.#cell = null; this.#fragment.destroy(); }
}
