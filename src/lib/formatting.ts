export type FormatAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'subscript'
  | 'superscript'
  | 'quote'
  | 'bullet'
  | 'numbered'
  | 'task'
  | 'clear'
  | 'link'
  | 'image'
  | 'heading';

export interface TextSelection {
  from: number;
  to: number;
}

export interface EditResult {
  source: string;
  selection: TextSelection;
}

function lineStartAt(source: string, position: number): number {
  let index = Math.min(Math.max(0, position), source.length);
  while (index > 0) {
    const previous = source[index - 1];
    if (previous === '\n' || previous === '\r') return index;
    index -= 1;
  }
  return 0;
}

function lineEndAt(source: string, position: number): number {
  let index = Math.min(Math.max(0, position), source.length);
  while (index < source.length) {
    const current = source[index];
    if (current === '\n' || current === '\r') return index;
    index += 1;
  }
  return source.length;
}

/** The markers of the formats that wrap text. */
export const INLINE_MARKERS: Partial<Record<FormatAction, readonly [string, string]>> = {
  bold: ['**', '**'],
  italic: ['*', '*'],
  strike: ['~~', '~~'],
  code: ['`', '`'],
  underline: ['<ins>', '</ins>'],
  subscript: ['<sub>', '</sub>'],
  superscript: ['<sup>', '</sup>'],
};

/** `***x***` is bold and italic, `**x**` only bold: read the whole run of stars. */
function starsMatch(marker: string, run: number): boolean {
  return marker === '*' ? run % 2 === 1 : run >= 2;
}

/**
 * Whether one pair of markers wraps the selection: just inside it, or just around it.
 * `**a** and **b**` starts and ends with markers but is not one bold run.
 */
export function inlineWrapping(source: string, selection: TextSelection, before: string, after = before): 'inside' | 'around' | null {
  const selected = source.slice(selection.from, selection.to);
  const stars = before === '*' || before === '**';
  if (selected.length > before.length + after.length && selected.startsWith(before) && selected.endsWith(after)) {
    const inner = selected.slice(before.length, selected.length - after.length);
    const run = Math.min(/^\**/.exec(selected)![0].length, /\**$/.exec(selected)![0].length);
    if (!stars ? !inner.includes(after) : starsMatch(before, run)
      && !(before === '*' ? inner.replaceAll('**', '') : inner).includes(before)) return 'inside';
  }
  if (source.slice(Math.max(0, selection.from - before.length), selection.from) !== before
    || source.slice(selection.to, selection.to + after.length) !== after) return null;
  if (!stars) return 'around';
  const run = Math.min(/\**$/.exec(source.slice(0, selection.from))![0].length, /^\**/.exec(source.slice(selection.to))![0].length);
  return starsMatch(before, run) ? 'around' : null;
}

const RUNS: Record<string, RegExp> = {
  '**': /(?<![\\*])\*\*(?=[^\s*])(.+?)(?<=\S)\*\*(?!\*)/g,
  '*': /(?<![\\*])\*(?=[^\s*])((?:[^*]|\*\*)+?)(?<=\S)\*(?!\*)/g,
  '~~': /(?<!\\)~~(?=\S)(.+?)~~/g,
  '`': /(?<![\\`])`(?!`)([^`]+)`(?!`)/g,
  '<ins>': /<ins>(.+?)<\/ins>/g,
  '<sub>': /<sub>(.+?)<\/sub>/g,
  '<sup>': /<sup>(.+?)<\/sup>/g,
};

/**
 * What an inline format applies to when there is a caret and no selected text: the
 * formatted run the caret is in, else the code span or word it touches, else nothing.
 */
export function inlineTargetAt(source: string, caret: number, action: FormatAction): TextSelection {
  const from = lineStartAt(source, caret);
  const line = source.slice(from, lineEndAt(source, caret));
  const at = caret - from;
  const markers = INLINE_MARKERS[action];
  if (markers) {
    for (const match of line.matchAll(RUNS[markers[0]]!)) {
      if (at < match.index || at > match.index + match[0].length) continue;
      const start = from + match.index + markers[0].length;
      return { from: start, to: start + match[1]!.length };
    }
  }
  for (const pattern of [RUNS['`']!, /[\p{L}\p{N}_]+(?:['’-][\p{L}\p{N}_]+)*/gu]) {
    for (const match of line.matchAll(pattern)) {
      if (at >= match.index && at <= match.index + match[0].length) return { from: from + match.index, to: from + match.index + match[0].length };
    }
  }
  return { from: caret, to: caret };
}

/** Apply or remove a format where the caret is. Nothing changes beside a space. */
export function applyFormattingAt(source: string, caret: number, action: FormatAction): EditResult {
  if (action === 'clear') {
    let next: EditResult = { source, selection: { from: caret, to: caret } };
    for (const [kind, markers] of Object.entries(INLINE_MARKERS)) {
      const target = inlineTargetAt(next.source, next.selection.from, kind as FormatAction);
      if (inlineWrapping(next.source, target, ...markers)) next = applyFormattingAt(next.source, next.selection.from, kind as FormatAction);
    }
    return next;
  }
  const target = inlineTargetAt(source, caret, action);
  if (target.from === target.to) return { source, selection: target };
  const result = applyFormatting(source, target, action);
  // Leave the caret in the same letter, not the word selected.
  const at = result.selection.from + Math.min(Math.max(0, caret - target.from), result.selection.to - result.selection.from);
  return { source: result.source, selection: { from: at, to: at } };
}

function toggleInline(source: string, selection: TextSelection, before: string, after = before): EditResult {
  const selected = source.slice(selection.from, selection.to);
  const wrapping = inlineWrapping(source, selection, before, after);
  if (wrapping === 'inside') {
    const content = selected.slice(before.length, selected.length - after.length);
    return {
      source: `${source.slice(0, selection.from)}${content}${source.slice(selection.to)}`,
      selection: { from: selection.from, to: selection.from + content.length },
    };
  }

  if (wrapping === 'around') {
    const contentStart = selection.from - before.length;
    return {
      source: `${source.slice(0, contentStart)}${selected}${source.slice(selection.to + after.length)}`,
      selection: { from: contentStart, to: contentStart + selected.length },
    };
  }

  const content = selected || 'text';
  return {
    source: `${source.slice(0, selection.from)}${before}${content}${after}${source.slice(selection.to)}`,
    selection: {
      from: selection.from + before.length,
      to: selection.from + before.length + content.length,
    },
  };
}

function clearInline(source: string, selection: TextSelection): EditResult {
  const wrappers: Array<[string, string]> = [
    ['**', '**'], ['__', '__'], ['~~', '~~'], ['*', '*'], ['_', '_'], ['`', '`'],
    ['<ins>', '</ins>'], ['<sub>', '</sub>'], ['<sup>', '</sup>'], ['<mark>', '</mark>'],
  ];
  let nextSource = source;
  let from = selection.from;
  let to = selection.to;
  for (const [before, after] of wrappers) {
    const selected = nextSource.slice(from, to);
    const wrapping = inlineWrapping(nextSource, { from, to }, before, after);
    if (wrapping === 'inside') {
      nextSource = `${nextSource.slice(0, from)}${selected.slice(before.length, -after.length)}${nextSource.slice(to)}`;
      to -= before.length + after.length;
      continue;
    }
    if (wrapping === 'around') {
      nextSource = `${nextSource.slice(0, from - before.length)}${selected}${nextSource.slice(to + after.length)}`;
      from -= before.length;
      to = from + selected.length;
    }
  }
  return { source: nextSource, selection: { from, to } };
}

export function applyFormatting(source: string, selection: TextSelection, action: FormatAction): EditResult {
  const selected = source.slice(selection.from, selection.to);
  const lineStart = lineStartAt(source, selection.from);
  const prefix = source.slice(lineStart, selection.from);
  const replace = (before: string, after = before): EditResult => ({
    source: `${source.slice(0, selection.from)}${before}${selected || 'text'}${after}${source.slice(selection.to)}`,
    selection: {
      from: selection.from + before.length,
      to: selection.from + before.length + (selected || 'text').length,
    },
  });

  switch (action) {
    case 'bold':
      return toggleInline(source, selection, '**');
    case 'italic':
      return toggleInline(source, selection, '*');
    case 'underline':
      return toggleInline(source, selection, '<ins>', '</ins>');
    case 'strike':
      return toggleInline(source, selection, '~~');
    case 'code':
      return toggleInline(source, selection, '`');
    case 'subscript':
      return toggleInline(source, selection, '<sub>', '</sub>');
    case 'superscript':
      return toggleInline(source, selection, '<sup>', '</sup>');
    case 'clear':
      return clearInline(source, selection);
    case 'quote':
      return {
        source: `${source.slice(0, lineStart)}> ${source.slice(lineStart)}`,
        selection: { from: selection.from + 2, to: selection.to + 2 },
      };
    case 'bullet':
      return {
        source: `${source.slice(0, lineStart)}- ${source.slice(lineStart)}`,
        selection: { from: selection.from + 2, to: selection.to + 2 },
      };
    case 'numbered':
      return {
        source: `${source.slice(0, lineStart)}1. ${source.slice(lineStart)}`,
        selection: { from: selection.from + 3, to: selection.to + 3 },
      };
    case 'task':
      return {
        source: `${source.slice(0, lineStart)}- [ ] ${source.slice(lineStart)}`,
        selection: { from: selection.from + 6, to: selection.to + 6 },
      };
    case 'heading': {
      const hashes = prefix.match(/^#{0,5}/)?.[0].length ?? 0;
      const marker = '#'.repeat(hashes >= 3 ? 1 : hashes + 1);
      const lineEnd = lineEndAt(source, selection.from);
      const rest = source.slice(lineStart, lineEnd).replace(/^#{0,6}\s*/, '');
      return {
        source: `${source.slice(0, lineStart)}${marker} ${rest}${source.slice(lineEnd)}`,
        selection: { from: lineStart + marker.length + 1, to: lineStart + marker.length + 1 + rest.trimEnd().length },
      };
    }
    case 'link':
      return replace('[', '](https://example.com)');
    case 'image':
      return replace('![', '](assets/image.png)');
  }
}

export function applyInlineFormat(source: string, from: number, to: number, action: FormatAction) {
  return applyFormatting(source, { from, to }, action);
}
