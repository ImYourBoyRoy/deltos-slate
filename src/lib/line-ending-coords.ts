// ./src/lib/line-ending-coords.ts
/**
 * Convert UTF-16 offsets between authored Markdown source and CodeMirror's
 * internal document when a non-LF line separator is configured.
 *
 * CodeMirror stores `\n` internally. With `lineSeparator: '\r\n'`, each CRLF
 * pair is one editor position, so source-map / visual-selection offsets into
 * the authored string must be remapped before EditorView selection/changes.
 */
import type { TextSelection } from './formatting';

export type EditorLineEnding = 'LF' | 'CRLF' | 'CR' | string;

function isCrlf(lineEnding: EditorLineEnding): boolean {
  return lineEnding === 'CRLF' || lineEnding === '\r\n';
}

/**
 * Positions of every CR that belongs to a CRLF pair, ascending. Cached for the
 * most recent source string so batches of conversions (find highlights, hover,
 * completions) cost one scan plus a binary search per offset instead of an
 * O(document) walk each.
 */
let indexedSource: string | undefined;
let indexedCrlfPositions: number[] = [];

function crlfPositions(source: string): number[] {
  if (indexedSource === source) return indexedCrlfPositions;
  const positions: number[] = [];
  let index = source.indexOf('\r\n');
  while (index >= 0) {
    positions.push(index);
    index = source.indexOf('\r\n', index + 2);
  }
  indexedSource = source;
  indexedCrlfPositions = positions;
  return positions;
}

/** Number of entries in the ascending `values` that are strictly below `limit`. */
function countBelow(values: readonly number[], limit: (index: number) => number, bound: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (limit(middle) < bound) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Count how many authored UTF-16 units collapse when mapped into the editor. */
export function sourceOffsetToEditorOffset(
  source: string,
  sourceOffset: number,
  lineEnding: EditorLineEnding,
): number {
  const target = clampOffset(source.length, sourceOffset);
  if (!isCrlf(lineEnding)) return target;
  // Every CRLF contributes one editor slot (its LF). A caret between CR and LF
  // lands on that editor newline, which is what discounting the CR yields.
  const positions = crlfPositions(source);
  return target - countBelow(positions, (index) => positions[index] ?? 0, target);
}

/** Expand an editor UTF-16 offset back into authored source coordinates. */
export function editorOffsetToSourceOffset(
  source: string,
  editorOffset: number,
  lineEnding: EditorLineEnding,
): number {
  if (!isCrlf(lineEnding)) {
    return clampOffset(source.length, editorOffset);
  }
  if (Number.isNaN(editorOffset) || editorOffset <= 0) return 0;
  if (!Number.isFinite(editorOffset)) return source.length;
  const target = Math.ceil(editorOffset);
  // A CRLF pair is consumed once its editor position (source position minus
  // the pairs before it) lies below the target; each consumed pair adds one
  // authored unit.
  const positions = crlfPositions(source);
  const consumed = countBelow(positions, (index) => (positions[index] ?? 0) - index, target);
  return Math.min(source.length, target + consumed);
}

export function sourceSelectionToEditorSelection(
  source: string,
  selection: TextSelection,
  lineEnding: EditorLineEnding,
): TextSelection {
  return {
    from: sourceOffsetToEditorOffset(source, selection.from, lineEnding),
    to: sourceOffsetToEditorOffset(source, selection.to, lineEnding),
  };
}

export function editorSelectionToSourceSelection(
  source: string,
  selection: TextSelection,
  lineEnding: EditorLineEnding,
): TextSelection {
  return {
    from: editorOffsetToSourceOffset(source, selection.from, lineEnding),
    to: editorOffsetToSourceOffset(source, selection.to, lineEnding),
  };
}

/** Convert editor insert text (LF newlines) into authored line endings. */
export function editorInsertToSource(insert: string, lineEnding: EditorLineEnding): string {
  if (lineEnding === 'CRLF' || lineEnding === '\r\n') {
    return insert.replace(/\n/g, '\r\n');
  }
  if (lineEnding === 'CR' || lineEnding === '\r') {
    return insert.replace(/\n/g, '\r');
  }
  return insert;
}

/** Convert authored insert text into CodeMirror's internal LF newlines. */
export function sourceInsertToEditor(insert: string, lineEnding: EditorLineEnding): string {
  if (lineEnding === 'CRLF' || lineEnding === '\r\n') {
    return insert.replace(/\r\n/g, '\n');
  }
  if (lineEnding === 'CR' || lineEnding === '\r') {
    return insert.replace(/\r/g, '\n');
  }
  return insert;
}

function clampOffset(length: number, offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  if (offset <= 0) return 0;
  if (offset >= length) return length;
  return Math.floor(offset);
}
