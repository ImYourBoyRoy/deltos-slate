/* ./src/lib/insert-place.ts
 * Where something new goes when the reader's caret, not a selection, says where.
 *
 * While editing the rendered page, a plain caret selects its whole block for the
 * formatting tools. Inserting must not treat that as "replace this block": blocks
 * go after it and inline Markdown goes at the caret.
 */
import type { EditResult, TextSelection } from './formatting';
import { markdownLineEnding } from './inserts';
import type { SourceMap } from './types';
import { sourceSelectionForSpan } from './source-map';

export interface InsertPlace {
  /** The text the offsets belong to. */
  source: string;
  /** For inline Markdown: the caret, or the end of the block's text. */
  caret: number;
  /** Whether `caret` is exactly where the caret is. */
  exact: boolean;
  /** For blocks: the end of the outermost block around the caret. */
  readonly blockEnd: number;
}

/** A picture the user chose, already copied next to the document. */
export interface PickedImage {
  path: string;
  /** The file's own name, as a first description. */
  name: string;
  /** Keep the copy if the document now uses it, else delete it. */
  settle(): Promise<void>;
}

/** The end of the outermost block that contains `at`, without trailing blank space. */
export function outermostBlockEnd(source: string, sourceMap: SourceMap, at: TextSelection): number {
  let end = at.to;
  for (const span of sourceMap.spans) {
    const range = sourceSelectionForSpan(source, sourceMap, span.mapId, sourceMap.sourceHash);
    if (range && range.from <= at.from && range.to >= at.to && range.to > end) end = range.to;
  }
  while (end > at.from && /\s/.test(source[end - 1] ?? '')) end -= 1;
  return end;
}

/** Move an offset of `before` to the same spot in `after`, which may have been edited since. */
export function carryOffset(before: string, after: string, offset: number): number {
  if (before === after) return offset;
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head += 1;
  if (offset <= head) return offset;
  let tail = 0;
  while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return offset >= before.length - tail ? offset + after.length - before.length : after.length - tail;
}

type Insert = (source: string, selection: TextSelection) => EditResult;

/** Insert inline Markdown at the caret. */
export function insertAtCaret(source: string, place: InsertPlace, insert: Insert): EditResult {
  const at = carryOffset(place.source, source, place.caret);
  return insert(source, { from: at, to: at });
}

/** Insert a block of its own after the current one, with a blank line on each side. */
export function insertAfterBlock(source: string, place: InsertPlace, insert: Insert): EditResult {
  const at = carryOffset(place.source, source, place.blockEnd);
  const newline = markdownLineEnding(source);
  const built = insert('', { from: 0, to: 0 });
  const leading = /^\s*/.exec(built.source)![0].length;
  const block = built.source.trim();
  const head = source.slice(0, at);
  const tail = source.slice(at);
  const breaksIn = (text: string) => (text.match(/\n/g) ?? []).length;
  const before = head.trim() ? newline.repeat(Math.max(0, 2 - breaksIn(/\s*$/.exec(head)![0]))) : '';
  const after = newline.repeat(Math.max(0, (tail.trim() ? 2 : 1) - breaksIn(/^\s*/.exec(tail)![0])));
  const asWritten = (text: string) => text.replace(/\r\n|\n/g, newline);
  const caret = head.length + before.length + asWritten(block.slice(0, Math.max(0, built.selection.from - leading))).length;
  return { source: `${head}${before}${asWritten(block)}${after}${tail}`, selection: { from: caret, to: caret } };
}
