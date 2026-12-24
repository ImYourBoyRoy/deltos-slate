import { describe, expect, it, vi } from 'vitest';
import { handleVisualEditingKeydown } from './markdown-view-visual-editing';
import type { SourceMap } from './types';

const sourceMap: SourceMap = {
  version: 1,
  sourceHash: 'sha256:heading',
  spans: [{ mapId: 'h', kind: 'heading', sourceByteStart: 0, sourceByteEnd: 13, attrs: { level: 1 } }],
};

describe('visual editing keydown contract', () => {
  it('keeps focus in the block when Enter cannot be represented', () => {
    const host = document.createElement('article');
    const block = document.createElement('blockquote');
    block.dataset.mapId = 'q';
    block.dataset.mapKind = 'blockquote';
    block.textContent = 'quoted';
    host.append(block);
    const blur = vi.spyOn(block, 'blur');
    const onVisualEditRejected = vi.fn();

    const handled = handleVisualEditingKeydown(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      {
        element: block,
        host,
        source: '> quoted',
        renderedSource: '> quoted',
        sourceMap,
        selection: { from: 0, to: 8 },
        renderedSelection: { from: 0, to: 8 },
        mapId: 'q',
        kind: 'blockquote',
        simpleEditable: false,
        onVisualFormat: () => false,
        onVisualStructureEdit: () => false,
        onVisualEditRejected,
        setPendingVisualCaret: () => undefined,
      },
    );

    expect(handled).toBe(true);
    expect(blur).not.toHaveBeenCalled();
    expect(onVisualEditRejected).toHaveBeenCalledWith(expect.stringContaining('caret stayed in the block'));
  });
});

describe('Enter in a rendered task item', () => {
  // The rendered checkbox is removed for editing, which leaves the space that followed it
  // as the first character of the item's text.
  function pressEnter(source: string, text: string, caret: number) {
    const spans: SourceMap['spans'] = [{ mapId: 't', kind: 'task_item', sourceByteStart: 0, sourceByteEnd: source.length, attrs: {} }];
    const map: SourceMap = { version: 1, sourceHash: 'sha256:task', spans };
    const host = document.createElement('article');
    const item = document.createElement('li');
    item.dataset.mapId = 't';
    item.dataset.mapKind = 'task_item';
    item.dataset.visualEditable = 'true';
    item.append(document.createTextNode(text));
    host.append(item);
    document.body.append(host);
    const range = document.createRange();
    range.setStart(item.firstChild as Text, caret);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const onVisualStructureEdit = vi.fn(() => true);
    const onVisualEditRejected = vi.fn();
    const setPendingVisualCaret = vi.fn();
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    handleVisualEditingKeydown(event, {
      element: item,
      host,
      source,
      renderedSource: source,
      sourceMap: map,
      selection: { from: 0, to: source.length },
      renderedSelection: { from: 0, to: source.length },
      mapId: 't',
      kind: 'task_item',
      simpleEditable: true,
      onVisualFormat: () => false,
      onVisualStructureEdit,
      onVisualEditRejected,
      setPendingVisualCaret,
    });
    host.remove();
    return { event, onVisualStructureEdit, onVisualEditRejected, setPendingVisualCaret };
  }

  it('adds a new unchecked task below when the caret is at the end', () => {
    const source = '- [ ] Rotate the device';
    const { event, onVisualStructureEdit, onVisualEditRejected, setPendingVisualCaret } = pressEnter(source, ' Rotate the device', 18);
    expect(event.defaultPrevented).toBe(true);
    expect(onVisualEditRejected).not.toHaveBeenCalled();
    expect(onVisualStructureEdit).toHaveBeenCalledWith({
      from: 0,
      to: source.length,
      replacement: '- [ ] Rotate the device\n- [ ] ',
      selection: { from: 30, to: 30 },
    });
    expect(setPendingVisualCaret).toHaveBeenCalledWith({ from: 30, to: 30 });
  });

  it('starts the new item unchecked even when the current one is checked', () => {
    const source = '- [x] Done';
    const { onVisualStructureEdit } = pressEnter(source, ' Done', 5);
    expect(onVisualStructureEdit).toHaveBeenCalledWith(expect.objectContaining({ replacement: '- [x] Done\n- [ ] ' }));
  });

  it('splits a task item in the middle of its text', () => {
    const source = '- [ ] Alpha beta';
    const { onVisualStructureEdit } = pressEnter(source, ' Alpha beta', 6);
    expect(onVisualStructureEdit).toHaveBeenCalledWith(expect.objectContaining({ replacement: '- [ ] Alpha\n- [ ] beta' }));
  });

  it('still works when the text has no leading space', () => {
    const source = '- [ ] Plain';
    const { onVisualStructureEdit } = pressEnter(source, 'Plain', 5);
    expect(onVisualStructureEdit).toHaveBeenCalledWith(expect.objectContaining({ replacement: '- [ ] Plain\n- [ ] ' }));
  });
});
