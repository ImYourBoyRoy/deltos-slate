import { describe, expect, it } from 'vitest';
import { EditorState, type StateCommand } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { liveBlocks, frontMatterEnd } from './live-preview';
import { liveBackspace, liveEnter, liveIndent, liveLineBreak, liveOutdent, liveTableFromRow } from './live-keys';
import { cellMarkdown, cellRange } from './live-table';
import { wordEnding } from './live-suggest';

/** `|` marks the caret, or the two ends of the selection. */
function state(marked: string): EditorState {
  const anchor = marked.indexOf('|');
  const head = marked.indexOf('|', anchor + 1);
  const doc = marked.replaceAll('|', '');
  const made = EditorState.create({ doc, selection: { anchor, head: head < 0 ? anchor : head - 1 }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(made, doc.length, 5000);
  return made;
}

function press(command: StateCommand, marked: string): string | false {
  let after = state(marked);
  const handled = command({ state: after, dispatch: (transaction) => { after = transaction.state; } });
  if (!handled) return false;
  const { head } = after.selection.main;
  const text = after.doc.toString();
  return `${text.slice(0, head)}|${text.slice(head)}`;
}

describe('Enter on the writing page', () => {
  it.each([
    ['ends a paragraph', 'One.|\n\nTwo.', 'One.\n\n|\n\nTwo.'],
    ['splits a paragraph without a stray space', 'One. |Two.', 'One.\n\n|Two.'],
    ['ends a heading', '# Title|', '# Title\n\n|'],
    ['replaces the selection', 'One |two| three', 'One\n\n|three'],
    ['goes on with a list', '- one|', '- one\n- |'],
    ['goes on counting', '1. one|', '1. one\n2. |'],
    ['goes on with an unticked box', '- [x] one|', '- [x] one\n- [ ] |'],
    ['leaves a list with room for text that is not in it', '- one\n- |', '- one\n\n|'],
    ['goes on with a quote', '> one|', '> one\n> |'],
  ])('%s', (_name, before, after) => { expect(press(liveEnter, before)).toBe(after); });

  it('leaves code and empty lines to the plain new line', () => {
    expect(press(liveEnter, '```js\nlet a|\n```')).toBe(false);
    expect(press(liveEnter, 'One.\n\n|')).toBe(false);
  });

  it('starts a paragraph after the end of a code block', () => {
    expect(press(liveEnter, '```js\nlet a\n```|')).toBe('```js\nlet a\n```\n\n|');
  });

  it('breaks the line inside a paragraph with Shift', () => {
    expect(press(liveLineBreak, 'One|')).toBe('One\\\n|');
  });
});

describe('Backspace and Tab on the writing page', () => {
  it.each([
    ['joins a paragraph to the one above', 'One.\n\n|Two.', 'One. |Two.'],
    ['removes an empty paragraph', 'One.\n\n|', 'One.|'],
    ['turns a heading into text', '## |Title', '|Title'],
    ['takes an item out of its list', '- one\n- |two', '- one\n\n|two'],
    ['moves a nested item out first', '- one\n  - |two', '- one\n- |two'],
  ])('%s', (_name, before, after) => { expect(press(liveBackspace, before)).toBe(after); });

  it('nests an item under the one above, with what it holds', () => {
    expect(press(liveIndent, '1. one\n2. two|\n   - deep')).toBe('1. one\n   2. two|\n      - deep');
    expect(press(liveIndent, '- one|')).toBe('- one|');
    expect(press(liveIndent, 'Text|')).toBe(false);
  });

  it('brings it back', () => {
    expect(press(liveOutdent, '- one\n  - two|')).toBe('- one\n- two|');
  });
});

describe('drawn blocks', () => {
  const kinds = (source: string) => liveBlocks(state(`|${source}`)).map((block) => `${block.kind} ${block.from}-${block.to}`);
  it('finds tables, diagrams, formulas and whole HTML', () => {
    expect(kinds('| a |\n| - |')).toHaveLength(0); // the fixture's caret mark is a pipe
    const table = EditorState.create({ doc: 'Hi\n\n| a |\n| - |\n| b |\n\nEnd', extensions: [markdown({ base: markdownLanguage })] });
    expect(liveBlocks(table)).toEqual([{ kind: 'table', from: 4, to: 21 }]);
    expect(kinds('```mermaid\ngraph TD\n```')).toEqual(['diagram 0-23']);
    expect(kinds('```js\nx\n```')).toEqual([]);
    expect(kinds('$$\nx\n$$')).toEqual(['math 0-7']);
    expect(kinds('<div>x</div>')).toEqual(['html 0-12']);
  });

  it('keeps a folded section together over blank lines', () => {
    const source = '<details>\n<summary>A</summary>\n\nText\n\n</details>';
    expect(kinds(source)).toEqual([`html 0-${source.length}`]);
  });

  it('shows an unfinished fence or unclosed HTML as text', () => {
    expect(kinds('```mermaid\ngraph TD')).toEqual([]);
    expect(kinds('<div>\n\nx')).toEqual([]);
  });

  it('knows where the metadata block ends', () => {
    expect(frontMatterEnd(state('|---\na: 1\n---\nText'))).toBe(12);
    expect(frontMatterEnd(state('|---\n\nText'))).toBe(0);
  });
});

describe('typing in table cells', () => {
  const table = '| City | Nights |\n| --- | ---: |\n| Oslo | |\n| A \\| B |';
  const text = (row: number, column: number) => {
    const range = cellRange(table, row, column)!;
    return [table.slice(range.from, range.to), range.missing];
  };
  it('finds each cell, empty and missing ones too', () => {
    expect(text(0, 1)).toEqual(['Nights', 0]);
    expect(text(1, 0)).toEqual(['Oslo', 0]);
    expect(text(1, 1)).toEqual(['', 0]);
    expect(text(2, 0)).toEqual(['A \\| B', 0]);
    expect(text(2, 1)).toEqual(['', 1]);
    expect(cellRange(table, 9, 0)).toBeNull();
  });
  it('works without outer pipes', () => {
    const bare = 'a | b\n--- | ---\nc | d';
    const range = cellRange(bare, 1, 1)!;
    expect(bare.slice(range.from, range.to)).toBe('d');
  });
  it('keeps typed text inside its cell', () => {
    expect(cellMarkdown('a | b\nc \\| d')).toBe('a \\| b c \\| d');
  });
});

describe('word suggestions', () => {
  it('offers the most used longer word and nothing shorter', () => {
    expect(wordEnding('Photosynthesis, photography, Photosynthesis', 'phot')).toBe('osynthesis');
    expect(wordEnding('cats', 'cat')).toBeNull();
    expect(wordEnding('nothing here', 'zeb')).toBeNull();
  });
});

describe('typing a table by hand', () => {
  const enter = (doc: string) => {
    let after = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage })] });
    return liveTableFromRow({ state: after, dispatch: (transaction) => { after = transaction.state; } }) ? after.doc.toString() : null;
  };
  it('makes the table from its top row, and leaves other text with bars alone', () => {
    expect(enter('Text\n\n| Item | Price |')).toBe('Text\n\n| Item | Price |\n| --- | --- |\n|   |  |');
    expect(enter('| one |')).toBeNull();
    expect(enter('a | b')).toBeNull();
    expect(enter('| a | b |\n| --- | --- |')).toBeNull();
    expect(enter('```\n| a | b |')).toBeNull();
  });
});
