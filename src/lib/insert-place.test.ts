/* ./src/lib/insert-place.test.ts */
import { describe, expect, it } from 'vitest';
import { carryOffset, insertAfterBlock, insertAtCaret } from './insert-place';
import { insertFence, insertImage, insertLink, insertTable } from './inserts';

const source = '# Title\n\nFirst paragraph.\n\nSecond.\n';
const place = { source, caret: 14, exact: true, blockEnd: 25 };

describe('inserting with only a caret', () => {
  it('puts a picture after the block and keeps the paragraph', () => {
    expect(insertAfterBlock(source, place, (text, at) => insertImage(text, at, 'Cat', 'assets/cat.png')).source)
      .toBe('# Title\n\nFirst paragraph.\n\n![Cat](assets/cat.png)\n\nSecond.\n');
  });
  it('separates a table and keeps Windows line endings', () => {
    const windows = source.replaceAll('\n', '\r\n');
    const result = insertAfterBlock(windows, { source: windows, caret: 0, exact: true, blockEnd: windows.indexOf('graph.') + 6 }, (text, at) => insertTable(text, at, 1, 2)).source;
    expect(result).toContain('First paragraph.\r\n\r\n| Column 1 | Column 2 |\r\n');
    expect(result).toContain('|\r\n\r\nSecond.');
    expect(result.replaceAll('\r\n', '')).not.toContain('\n');
  });
  it('leaves the caret inside a new code block, at the end of a document too', () => {
    const result = insertAfterBlock('Text', { source: 'Text', caret: 4, exact: true, blockEnd: 4 }, (text, at) => insertFence(text, at, 'js'));
    expect(result.source).toBe('Text\n\n```js\n\n```\n');
    expect(result.source.slice(0, result.selection.from)).toBe('Text\n\n```js\n');
  });
  it('puts a link at the caret', () => {
    expect(insertAtCaret(source, place, (text, at) => insertLink(text, at, 'here', 'https://a.test')).source)
      .toBe('# Title\n\nFirst[here](https://a.test) paragraph.\n\nSecond.\n');
  });
  it('follows text typed since the form was opened', () => {
    expect(carryOffset('abc def', 'abc X def', 7)).toBe(9);
    expect(carryOffset('abc def', 'abc X def', 2)).toBe(2);
    expect(carryOffset('abc def', 'abc', 7)).toBe(3);
  });
});
