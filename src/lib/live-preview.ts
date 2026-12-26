/**
 * The writing page: one CodeMirror document of plain Markdown that looks like the finished page.
 *
 * The document text stays the authored Markdown, so Enter, Select all, undo, input methods and
 * search work the way they do in any text editor. Decorations only change how it looks: markers
 * are hidden unless the caret is in them, and tables, pictures, formulas and diagrams are drawn in
 * place of their source by the same component the reading view uses.
 */
import { syntaxTree } from '@codemirror/language';
import { type EditorState, RangeSet, StateEffect, StateField, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { LiveTable, type LiveTableHost } from './live-table';

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree['topNode'];

/** A piece of the page drawn by the reading view's renderer. */
export interface LiveFragmentHandle {
  setMarkdown(markdown: string): void;
  destroy(): void;
}

export interface LivePreviewHost extends LiveTableHost {
  /** The document's `$…$` is a formula in this profile. */
  mathEnabled(): boolean;
}

export type LiveBlockKind = 'table' | 'diagram' | 'math' | 'html';
export interface LiveBlock { kind: LiveBlockKind; from: number; to: number }

const DIAGRAM_LANGUAGES = /^(?:mermaid|dot|graphviz|math|geojson|topojson|stl)$/i;
const ALERT = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;

/** End of a leading `---` metadata block, or 0. */
export function frontMatterEnd(state: EditorState): number {
  const { doc } = state;
  if (doc.lines < 3 || !/^---\s*$/.test(doc.line(1).text)) return 0;
  for (let number = 2; number <= Math.min(doc.lines, 200); number += 1) {
    if (/^(?:---|\.\.\.)\s*$/.test(doc.line(number).text)) return doc.line(number).to;
  }
  return 0;
}

const countTags = (text: string, tag: string) => (text.match(new RegExp(`<${tag}[\\s>]`, 'gi')) ?? []).length
  - (text.match(new RegExp(`</${tag}>`, 'gi')) ?? []).length;

/** Whether HTML can stand alone: every element it opens is closed in it. */
function isWholeHtml(text: string): boolean {
  const open: string[] = [];
  for (const match of text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-z][\w-]*)[^>]*?(\/?)>/gi)) {
    const name = (match[2] ?? '').toLowerCase();
    if (match[3] || /^(?:img|br|hr|input|source|wbr|col|meta|link)$/.test(name)) continue;
    if (!match[1]) open.push(name);
    else if (open.at(-1) === name) open.pop();
    else if (!/^(?:p|li|td|th|tr)$/.test(name)) return false;
  }
  return open.every((name) => /^(?:p|li|td|th|tr)$/.test(name));
}

/** The top-level blocks that are drawn instead of shown as text. */
export function liveBlocks(state: EditorState, tree: Tree = syntaxTree(state), math = true): LiveBlock[] {
  const blocks: LiveBlock[] = [];
  const skipTo = frontMatterEnd(state);
  const text = (from: number, to: number) => state.doc.sliceString(from, to);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.from < skipTo) continue;
    let { from, to } = node;
    let kind: LiveBlockKind | null = null;
    if (node.name === 'Table') kind = 'table';
    else if (node.name === 'FencedCode') {
      const info = node.getChild('CodeInfo');
      const closed = node.getChildren('CodeMark').length > 1;
      if (info && closed && DIAGRAM_LANGUAGES.test(text(info.from, info.to).split(/\s/)[0] ?? '')) kind = 'diagram';
    } else if (node.name === 'Paragraph') {
      if (math && text(from, from + 2) === '$$' && /^\$\$[\s\S]+\$\$\s*$/.test(text(from, to))) kind = 'math';
    } else if (node.name === 'HTMLBlock') {
      let html = text(from, to);
      if (/^\s*<details[\s>]/i.test(html)) {
        // A folded section goes on over blank lines until its own closing tag.
        let last: SyntaxNode = node;
        while (countTags(html, 'details') > 0 && last.nextSibling) {
          last = last.nextSibling;
          html = text(from, last.to);
        }
        if (countTags(html, 'details') === 0) { to = last.to; node = last; kind = 'html'; }
      } else if (isWholeHtml(html)) kind = 'html';
    }
    if (!kind) continue;
    from = state.doc.lineAt(from).from;
    to = state.doc.lineAt(to).to;
    blocks.push({ kind, from, to });
  }
  return blocks;
}

// ---------------------------------------------------------------- widgets

class MarkWidget extends WidgetType {
  constructor(readonly text: string, readonly className: string) { super(); }
  override eq(other: MarkWidget) { return other.text === this.text && other.className === this.className; }
  toDOM() {
    const mark = document.createElement('span');
    mark.className = this.className;
    mark.textContent = this.text;
    return mark;
  }
  override ignoreEvent() { return false; }
}

class RuleWidget extends WidgetType {
  override eq() { return true; }
  toDOM() {
    const rule = document.createElement('span');
    rule.className = 'cm-live-rule';
    return rule;
  }
  override ignoreEvent() { return false; }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  override eq(other: CheckboxWidget) { return other.checked === this.checked; }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-live-marker cm-live-task';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.checked;
    box.setAttribute('aria-label', 'Done');
    // Ticking must not move the caret or open the phone's keyboard.
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('click', (event) => {
      event.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(wrap));
      const at = line.text.search(/\[[ xX]\]/);
      if (at < 0 || view.state.readOnly) return;
      const from = line.from + at + 1;
      view.dispatch({ changes: { from, to: from + 1, insert: /[xX]/.test(line.text[at + 1] ?? '') ? ' ' : 'x' } });
    });
    wrap.append(box);
    return wrap;
  }
  override ignoreEvent() { return true; }
}

const mounted = new WeakMap<HTMLElement, LiveFragmentHandle>();

/** A picture, formula, diagram or HTML drawn from its Markdown. Touching it opens its text. */
class FragmentWidget extends WidgetType {
  constructor(readonly markdown: string, readonly kind: string, readonly host: LivePreviewHost, readonly block: boolean) { super(); }
  override eq(other: FragmentWidget) { return other.markdown === this.markdown && other.kind === this.kind && other.block === this.block; }
  toDOM(view: EditorView) {
    const wrap = document.createElement(this.block ? 'div' : 'span');
    wrap.className = `cm-live-fragment cm-live-${this.kind}`;
    wrap.contentEditable = 'false';
    const open = () => {
      if (view.state.readOnly) return;
      const at = view.posAtDOM(wrap);
      const block = view.state.field(liveBlockField).blocks.find((entry) => entry.from <= at && entry.to >= at);
      const anchor = block?.kind === 'diagram' ? Math.min(block.to, view.state.doc.lineAt(block.from).to + 1)
        : block?.kind === 'math' ? block.from + 2 : block?.kind === 'html' ? block.from : at + 1;
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(anchor, view.state.doc.length) }, scrollIntoView: true });
    };
    wrap.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('summary, video, audio, iframe, .cm-live-edit')) return;
      event.preventDefault();
      event.stopPropagation();
      open();
    }, true);
    if (this.kind === 'html') {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'cm-live-edit';
      edit.textContent = 'Edit HTML';
      edit.addEventListener('click', open);
      wrap.append(edit);
    }
    const target = document.createElement(this.block ? 'div' : 'span');
    wrap.append(target);
    mounted.set(wrap, this.host.mountFragment(target, this.markdown, () => view.requestMeasure()));
    return wrap;
  }
  override updateDOM(dom: HTMLElement) {
    const handle = mounted.get(dom);
    if (!handle || !dom.classList.contains(`cm-live-${this.kind}`) || (dom.tagName === 'DIV') !== this.block) return false;
    handle.setMarkdown(this.markdown);
    return true;
  }
  override destroy(dom: HTMLElement) { mounted.get(dom)?.destroy(); mounted.delete(dom); }
  override get estimatedHeight() { return this.block ? 160 : -1; }
  override ignoreEvent() { return true; }
}

const tables = new WeakMap<HTMLElement, LiveTable>();

class TableWidget extends WidgetType {
  constructor(readonly markdown: string, readonly host: LivePreviewHost) { super(); }
  override eq(other: TableWidget) { return other.markdown === this.markdown; }
  toDOM(view: EditorView) {
    const table = new LiveTable(view, this.markdown, this.host);
    tables.set(table.dom, table);
    return table.dom;
  }
  override updateDOM(dom: HTMLElement) {
    const table = tables.get(dom);
    if (!table) return false;
    table.setMarkdown(this.markdown);
    return true;
  }
  override destroy(dom: HTMLElement) { tables.get(dom)?.destroy(); tables.delete(dom); }
  override get estimatedHeight() { return 42 * this.markdown.split('\n').length; }
  override ignoreEvent() { return true; }
}

/** The table cell being typed in, if any. */
export function focusedLiveTable(): LiveTable | null {
  const dom = document.activeElement?.closest<HTMLElement>('.cm-live-table');
  return dom ? tables.get(dom) ?? null : null;
}

/** Put the caret in the table cell at `from`, when that is inside a table. */
export function enterLiveTable(view: EditorView, from: number, to: number): boolean {
  for (const dom of view.dom.querySelectorAll<HTMLElement>('.cm-live-table')) if (tables.get(dom)?.enter(from, to)) return true;
  return false;
}

// ---------------------------------------------------------------- blocks (state field)

const setFocused = StateEffect.define<boolean>();
interface LiveBlockState { tree: Tree; focused: boolean; open: string; blocks: LiveBlock[]; deco: DecorationSet }

const touches = (state: EditorState, from: number, to: number) => state.selection.ranges.some((range) => range.from <= to && range.to >= from);

function blockDecorations(state: EditorState, blocks: LiveBlock[], focused: boolean, host: LivePreviewHost): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const block of blocks) {
    const text = state.doc.sliceString(block.from, block.to);
    if (block.kind === 'table') {
      ranges.push(Decoration.replace({ widget: new TableWidget(text, host), block: true }).range(block.from, block.to));
      continue;
    }
    const widget = new FragmentWidget(text, block.kind, host, true);
    // While its text is being edited the result stays in view underneath.
    if (focused && touches(state, block.from, block.to)) ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(block.to));
    else ranges.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
  }
  return Decoration.set(ranges);
}

let blockHost: LivePreviewHost;
const openKey = (state: EditorState, blocks: LiveBlock[], focused: boolean) => (focused
  ? blocks.map((block, index) => (block.kind !== 'table' && touches(state, block.from, block.to) ? index : '')).join(',') : '');

export const liveBlockField = StateField.define<LiveBlockState>({
  create(state) {
    const tree = syntaxTree(state);
    const blocks = liveBlocks(state, tree, blockHost.mathEnabled());
    return { tree, focused: false, open: '', blocks, deco: blockDecorations(state, blocks, false, blockHost) };
  },
  update(value, transaction: Transaction) {
    let { focused } = value;
    for (const effect of transaction.effects) if (effect.is(setFocused)) focused = effect.value;
    const { state } = transaction;
    const tree = syntaxTree(state);
    const reparsed = transaction.docChanged || tree !== value.tree;
    if (!reparsed && focused === value.focused && !transaction.selection) return value;
    const blocks = reparsed ? liveBlocks(state, tree, blockHost.mathEnabled()) : value.blocks;
    const open = openKey(state, blocks, focused);
    if (!reparsed && open === value.open) return { ...value, focused };
    return { tree, focused, open, blocks, deco: blockDecorations(state, blocks, focused, blockHost) };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.deco),
    EditorView.atomicRanges.of((view) => {
      const { blocks } = view.state.field(field);
      return RangeSet.of(blocks.filter((block) => block.kind === 'table').map((block) => Decoration.mark({}).range(block.from, block.to)));
    }),
  ],
});

// ---------------------------------------------------------------- inline (visible ranges only)

const hide = Decoration.replace({});
const mark = (className: string) => Decoration.mark({ class: className });
const line = (className: string, style = '') => Decoration.line({ attributes: style ? { class: className, style } : { class: className } });
const INLINE_MATH = /(?<![\\$\w])\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?![\d$])/g;

interface InlineResult { deco: DecorationSet; atomic: DecorationSet }

function inlineDecorations(view: EditorView, host: LivePreviewHost): InlineResult {
  const { state } = view;
  const { doc } = state;
  const { blocks } = state.field(liveBlockField);
  const ranges: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const lineClasses = new Map<number, string[]>();
  const listDepth = new Map<number, { depth: number; indent: number }>();
  const codeLines = new Set<number>();
  const metaEnd = frontMatterEnd(state);
  const focused = view.hasFocus && !state.readOnly;
  const near = (from: number, to: number) => focused && touches(state, from, to);
  const nearLine = (at: number) => { const at_ = doc.lineAt(at); return near(at_.from, at_.to); };
  const addLine = (from: number, className: string) => { const list = lineClasses.get(from); if (list) list.push(className); else lineClasses.set(from, [className]); };
  const eachLine = (from: number, to: number, visit: (from: number, to: number, text: string) => void) => {
    for (let at = from; at <= to;) { const current = doc.lineAt(at); visit(current.from, current.to, current.text); at = current.to + 1; }
  };
  const conceal = (from: number, to: number) => { if (from < to) ranges.push(hide.range(from, to)); };
  const inBlock = (at: number) => blocks.find((block) => at >= block.from && at < Math.max(block.to, block.from + 1));

  for (const visible of view.visibleRanges) {
    const codeSpans: [number, number][] = [];
    syntaxTree(state).iterate({
      from: visible.from,
      to: visible.to,
      enter(cursor) {
        const { name, from, to } = cursor;
        if (name === 'Document') return true;
        if (to <= metaEnd) return false;
        const block = inBlock(from);
        if (block) {
          // Drawn, or open as text: in both cases its own source needs no page styling.
          eachLine(Math.max(from, block.from), Math.min(to, block.to), (start) => { if (!codeLines.has(start)) { codeLines.add(start); addLine(start, 'cm-live-source'); } });
          return false;
        }
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          eachLine(from, to, (start) => addLine(start, `cm-live-h cm-live-h${heading[1]}`));
          return true;
        }
        switch (name) {
          case 'HeaderMark': {
            const current = doc.lineAt(from);
            if (nearLine(from)) { ranges.push(mark('cm-live-syntax').range(from, to)); return false; }
            if (from === current.from + (/^\s*/.exec(current.text)?.[0].length ?? 0) && current.text[from - current.from] === '#') conceal(current.from, Math.min(current.to, to + (/^\s*/.exec(doc.sliceString(to, current.to))?.[0].length ?? 0)));
            else if (/^[=-]/.test(doc.sliceString(from, to))) { conceal(from, to); addLine(current.from, 'cm-live-underline'); }
            else conceal(from - (/\s*$/.exec(doc.sliceString(current.from, from))?.[0].length ?? 0), to);
            return false;
          }
          case 'EmphasisMark':
          case 'StrikethroughMark':
          case 'SubscriptMark':
          case 'SuperscriptMark': {
            const parent = cursor.node.parent!;
            if (near(parent.from, parent.to)) ranges.push(mark('cm-live-syntax').range(from, to));
            else conceal(from, to);
            return false;
          }
          case 'InlineCode': {
            codeSpans.push([from, to]);
            const open = near(from, to);
            const marks = cursor.node.getChildren('CodeMark');
            const start = marks[0]?.to ?? from;
            const end = marks.at(-1)?.from ?? to;
            if (!open) { conceal(from, start); conceal(end, to); }
            if (open || start < end) ranges.push(mark('cm-live-code').range(open ? from : start, open ? to : end));
            return false;
          }
          case 'Link': {
            const node = cursor.node;
            const text = doc.sliceString(from, to);
            if (/^\[\^[^\]]+\]$/.test(text)) {
              if (!near(from, to)) { conceal(from, from + 2); conceal(to - 1, to); }
              ranges.push(mark('cm-live-footnote').range(from, to));
              return false;
            }
            const marks = node.getChildren('LinkMark');
            const url = node.getChild('URL') ?? node.getChild('LinkLabel');
            if (!url || marks.length < 2) return true;
            if (node.getChild('Image')) {
              if (doc.lineAt(from).to < to) return true;
              ranges.push(near(from, to)
                ? Decoration.widget({ widget: new FragmentWidget(text, 'picture', host, false), side: 1 }).range(to)
                : Decoration.replace({ widget: new FragmentWidget(text, 'picture', host, false) }).range(from, to));
              return false;
            }
            const labelFrom = marks[0]!.to;
            const labelTo = marks[1]!.from;
            ranges.push(mark('cm-live-link').range(near(from, to) ? from : labelFrom, near(from, to) ? to : Math.max(labelFrom + 1, labelTo)));
            if (!near(from, to) && labelFrom < labelTo) { conceal(from, labelFrom); concealLines(labelTo, to); }
            return true;
          }
          case 'URL':
            if (cursor.node.parent?.name !== 'Link' && cursor.node.parent?.name !== 'Image') ranges.push(mark('cm-live-link').range(from, to));
            return false;
          case 'Image': {
            const text = doc.sliceString(from, to);
            if (doc.lineAt(from).to < to || !/\]\(|\]\[|\]$/.test(text)) return false;
            const widget = new FragmentWidget(text, 'picture', host, false);
            if (near(from, to)) {
              ranges.push(mark('cm-live-syntax').range(from, to));
              ranges.push(Decoration.widget({ widget, side: 1 }).range(to));
            } else ranges.push(Decoration.replace({ widget }).range(from, to));
            return false;
          }
          case 'HorizontalRule':
            if (!nearLine(from)) { ranges.push(Decoration.replace({ widget: new RuleWidget() }).range(from, to)); addLine(doc.lineAt(from).from, 'cm-live-rule-line'); }
            return false;
          case 'Blockquote': {
            const first = doc.lineAt(from);
            const alert = ALERT.exec(first.text.slice(from - first.from).replace(/^>\s?/, ''))?.[1]?.toLowerCase();
            const nested = cursor.node.parent?.name === 'Blockquote';
            eachLine(from, to, (start) => addLine(start, alert ? `cm-live-alert cm-live-alert-${alert}` : nested ? 'cm-live-quote cm-live-quote-2' : 'cm-live-quote'));
            if (alert && !near(first.from, first.to)) {
              const at = first.from + first.text.indexOf('[!');
              ranges.push(Decoration.replace({ widget: new MarkWidget(alert[0]!.toUpperCase() + alert.slice(1), 'cm-live-alert-title') }).range(at, first.from + first.text.trimEnd().length));
            }
            return true;
          }
          case 'QuoteMark': {
            const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
            conceal(from, end);
            atomic.push(hide.range(from, end));
            return false;
          }
          case 'ListItem': {
            const node = cursor.node;
            let depth = 0;
            for (let up = node.parent; up; up = up.parent) if (/List$/.test(up.name)) depth += 1;
            const marker = node.getChild('ListMark');
            if (!marker) return true;
            const first = doc.lineAt(from);
            const task = node.getChild('Task')?.getChild('TaskMarker');
            const textFrom = task ? task.to : marker.to;
            const content = Math.min(first.to, textFrom + (/^[ \t]/.test(doc.sliceString(textFrom, textFrom + 1)) ? 1 : 0));
            const indent = marker.to - first.from + 1;
            eachLine(from, to, (start) => listDepth.set(start, { depth, indent }));
            if (task) {
              ranges.push(Decoration.replace({ widget: new CheckboxWidget(/[xX]/.test(doc.sliceString(task.from, task.to))) }).range(marker.from, content));
              atomic.push(hide.range(first.from, content));
              if (/[xX]/.test(doc.sliceString(task.from, task.to))) addLine(first.from, 'cm-live-done');
            } else if (/[-+*]/.test(doc.sliceString(marker.from, marker.to))) {
              if (content > marker.to) {
                ranges.push(Decoration.replace({ widget: new MarkWidget('•', 'cm-live-marker cm-live-bullet') }).range(marker.from, content));
                atomic.push(hide.range(first.from, content));
              }
            } else if (content > marker.to) {
              ranges.push(mark('cm-live-marker cm-live-number').range(marker.from, content));
              atomic.push(hide.range(first.from, content));
            }
            return true;
          }
          case 'FencedCode':
          case 'CodeBlock': {
            const open = near(from, to);
            const marks = cursor.node.getChildren('CodeMark');
            const firstLine = doc.lineAt(from).from;
            const lastLine = doc.lineAt(to).from;
            eachLine(from, to, (start) => {
              codeLines.add(start);
              const fence = name === 'FencedCode' && (start === firstLine || (start === lastLine && marks.length > 1));
              addLine(start, `cm-live-codeline${start === firstLine ? ' cm-live-code-first' : ''}${start === lastLine ? ' cm-live-code-last' : ''}${fence ? ' cm-live-fence' : ''}${fence && !open ? ' cm-live-fence-quiet' : ''}`);
            });
            if (!open) for (const fence of marks) conceal(fence.from, fence.to);
            return false;
          }
          case 'CommentBlock':
          case 'Comment':
          case 'HTMLTag':
          case 'HTMLBlock':
          case 'ProcessingInstruction':
          case 'LinkReference':
            for (let at = from; at < to;) { const current = doc.lineAt(at); if (current.to > at) ranges.push(mark('cm-live-syntax').range(at, Math.min(to, current.to))); at = current.to + 1; }
            return false;
          case 'Escape':
            if (!near(from, to)) conceal(from, from + 1);
            return false;
          default:
            return true;
        }
      },
    });

    eachLine(visible.from, visible.to, (start, end, text) => {
      if (start < metaEnd) { addLine(start, 'cm-live-meta'); return; }
      if (inBlock(start) || codeLines.has(start)) return;
      if (!text.trim()) {
        const before = start > 0 ? doc.lineAt(start - 1).text.trim() : '';
        const after = end < doc.length ? doc.lineAt(end + 1).text.trim() : '';
        // One blank line only separates two blocks, so it is as tall as the page's paragraph gap.
        if (before && after && !nearLine(start)) addLine(start, 'cm-live-gap');
        return;
      }
      const list = listDepth.get(start);
      if (list) {
        const lead = Math.min(/^\s*/.exec(text)?.[0].length ?? 0, list.indent);
        if (lead) conceal(start, start + lead);
      }
      if (!host.mathEnabled() || !text.includes('$')) return;
      for (const match of text.matchAll(INLINE_MATH)) {
        const from = start + match.index;
        const to = from + match[0].length;
        if (codeSpans.some(([a, b]) => from < b && to > a)) continue;
        if (near(from, to)) ranges.push(mark('cm-live-syntax').range(from, to));
        else ranges.push(Decoration.replace({ widget: new FragmentWidget(match[0], 'formula', host, false) }).range(from, to));
      }
    });
  }

  function concealLines(from: number, to: number) {
    for (let at = from; at < to;) { const current = doc.lineAt(at); conceal(at, Math.min(to, current.to)); at = current.to + 1; }
  }

  for (const [from, { depth }] of listDepth) if (!inBlock(from)) ranges.push(line('cm-live-li', `--li:${depth}`).range(from));
  for (const [from, names] of lineClasses) if (!inBlock(from) || names.includes('cm-live-source')) ranges.push(line(names.join(' ')).range(from));
  return { deco: Decoration.set(ranges, true), atomic: Decoration.set(atomic, true) };
}

function inlinePlugin(host: LivePreviewHost) {
  return ViewPlugin.fromClass(class {
    result: InlineResult;
    tree: Tree;
    constructor(view: EditorView) { this.tree = syntaxTree(view.state); this.result = inlineDecorations(view, host); }
    update(update: ViewUpdate) {
      const tree = syntaxTree(update.state);
      // Redrawing around text an input method is still composing would interrupt it.
      if (update.view.composing && !update.docChanged) return;
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || tree !== this.tree) {
        this.tree = tree;
        this.result = inlineDecorations(update.view, host);
      }
    }
  }, {
    decorations: (plugin) => plugin.result.deco,
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.result.atomic ?? Decoration.none),
  });
}

/** Text typed right before or after a drawn block starts a paragraph of its own. */
const typeBesideBlock = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || view.composing) return false;
  const { blocks } = view.state.field(liveBlockField);
  const line = view.state.doc.lineAt(from);
  // Text on the line right under a table would become its next row.
  if (from === to && !line.length && text !== '|' && blocks.some((block) => block.kind === 'table' && block.to === line.from - 1)) {
    view.dispatch({ changes: { from, insert: `\n${text}` }, selection: { anchor: from + 1 + text.length }, scrollIntoView: true, userEvent: 'input.type' });
    return true;
  }
  const table = blocks.find((block) => block.kind === 'table' && (block.to === from || block.from === from));
  if (!table) return false;
  const after = table.to === from;
  const insert = after ? `\n\n${text}` : `${text}\n\n`;
  view.dispatch({ changes: { from, insert }, selection: { anchor: from + (after ? insert.length : text.length) }, userEvent: 'input.type' });
  return true;
});

/** A click below the last block continues the document there. */
const clickBelow = EditorView.domEventHandlers({
  mousedown(event, view) {
    const { state } = view;
    const last = state.field(liveBlockField).blocks.at(-1);
    if (state.readOnly || !last || last.to < state.doc.length - (last.kind === 'table' ? 1 : 0) || (last.to < state.doc.length && state.sliceDoc(last.to) !== '\n')) return false;
    const bottom = view.contentDOM.lastElementChild?.getBoundingClientRect().bottom ?? 0;
    // The empty last line under a table is part of "below": without a blank line the text would join the table.
    const under = last.to < state.doc.length && event.clientY > (view.coordsAtPos(state.doc.length)?.top ?? Infinity) - 4;
    if ((event.clientY <= bottom && !under) || (event.target as HTMLElement).closest('.cm-live-fragment, .cm-live-table')) return false;
    event.preventDefault();
    view.dispatch({ changes: { from: last.to, to: state.doc.length, insert: '\n\n' }, selection: { anchor: last.to + 2 }, scrollIntoView: true });
    view.focus();
    return true;
  },
});

export function livePreview(host: LivePreviewHost): Extension {
  blockHost = host;
  return [
    EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
    liveBlockField,
    inlinePlugin(host),
    typeBesideBlock,
    clickBelow,
  ];
}
