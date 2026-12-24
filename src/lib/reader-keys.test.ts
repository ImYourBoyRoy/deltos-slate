import { afterEach, describe, expect, it } from 'vitest';
import {
  READER_SHORTCUTS,
  adjacentHeading,
  readerKeyAction,
  scrollDestination,
  targetOwnsKeys,
  type ReaderKeyContext,
} from './reader-keys';

const base: ReaderKeyContext = { enabled: true, readerVisible: true, blocked: false, editing: false, chordPending: false };
const press = (key: string, extra: Partial<KeyboardEvent> = {}, target: EventTarget | null = document.body) => ({
  key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, target, ...extra,
}) as KeyboardEvent;

afterEach(() => { document.body.innerHTML = ''; });

describe('reader keys', () => {
  it('maps the documented keys and every documented action is reachable', () => {
    expect(readerKeyAction(press(' '), base).action).toBe('page-down');
    expect(readerKeyAction(press(' ', { shiftKey: true }), base).action).toBe('page-up');
    expect(readerKeyAction(press('j'), base).action).toBe('line-down');
    expect(readerKeyAction(press('k'), base).action).toBe('line-up');
    expect(readerKeyAction(press('G', { shiftKey: true }), base).action).toBe('bottom');
    expect(readerKeyAction(press('['), base).action).toBe('previous-heading');
    expect(readerKeyAction(press(']'), base).action).toBe('next-heading');
    expect(readerKeyAction(press('/'), base).action).toBe('find');
    expect(readerKeyAction(press('o'), base).action).toBe('outline');
    expect(readerKeyAction(press('?', { shiftKey: true }), base).action).toBe('shortcuts');
    const reachable = new Set(['page-down', 'page-up', 'line-down', 'line-up', 'bottom', 'previous-heading', 'next-heading', 'find', 'outline', 'shortcuts', 'top']);
    expect(READER_SHORTCUTS.every((shortcut) => reachable.has(shortcut.action))).toBe(true);
  });

  it('needs two g presses for "g g" and any other key cancels the chord', () => {
    const first = readerKeyAction(press('g'), base);
    expect(first).toEqual({ action: null, chordPending: true });
    expect(readerKeyAction(press('g'), { ...base, chordPending: true }).action).toBe('top');
    expect(readerKeyAction(press('x'), { ...base, chordPending: true })).toEqual({ action: null, chordPending: false });
  });

  it('is inert when switched off, hidden, blocked, editing, composing or modified', () => {
    for (const context of [{ enabled: false }, { readerVisible: false }, { blocked: true }, { editing: true }]) {
      expect(readerKeyAction(press('j'), { ...base, ...context }).action).toBeNull();
    }
    expect(readerKeyAction(press('j', { isComposing: true }), base).action).toBeNull();
    expect(readerKeyAction(press('j', { ctrlKey: true }), base).action).toBeNull();
    expect(readerKeyAction(press('j', { metaKey: true }), base).action).toBeNull();
    expect(readerKeyAction(press('j', { altKey: true }), base).action).toBeNull();
    expect(readerKeyAction(press('j', { defaultPrevented: true }), base).action).toBeNull();
    expect(readerKeyAction(press('J', { shiftKey: true }), base).action).toBeNull();
  });

  it('never steals keys from typing or from controls that own them', () => {
    document.body.innerHTML = `
      <input id="i"><textarea id="t"></textarea><div contenteditable="true" id="c"><p id="cp">x</p></div>
      <button id="b">go</button><a id="a" href="#x">link</a><div class="cm-editor"><div id="cm">x</div></div>
      <div role="tab" id="tab">tab</div><div role="menuitem" id="mi">m</div><dialog open id="d"><p id="dp">x</p></dialog>
      <div id="panel" tabindex="0"><p id="para">text</p></div><div contenteditable="false" id="cf"><p id="cfp">x</p></div>`;
    for (const id of ['i', 't', 'c', 'cp', 'b', 'a', 'cm', 'tab', 'mi', 'dp']) {
      const target = document.getElementById(id)!;
      expect(targetOwnsKeys(target), id).toBe(true);
      expect(readerKeyAction(press(' ', {}, target), base).action, id).toBeNull();
      expect(readerKeyAction(press('j', {}, target), base).action, id).toBeNull();
    }
    for (const id of ['panel', 'para', 'cf', 'cfp']) {
      expect(targetOwnsKeys(document.getElementById(id)), id).toBe(false);
      expect(readerKeyAction(press('j', {}, document.getElementById(id)), base).action, id).toBe('line-down');
    }
  });

  it('computes clamped scroll destinations', () => {
    const scroller = { scrollTop: 100, scrollHeight: 2000, clientHeight: 500 };
    expect(scrollDestination('page-down', scroller)).toBe(540);
    expect(scrollDestination('page-up', scroller)).toBe(0);
    expect(scrollDestination('line-down', scroller, 60)).toBe(160);
    expect(scrollDestination('top', scroller)).toBe(0);
    expect(scrollDestination('bottom', scroller)).toBe(1500);
    expect(scrollDestination('find', scroller)).toBeNull();
    expect(scrollDestination('page-down', { scrollTop: 1400, scrollHeight: 2000, clientHeight: 500 })).toBe(1500);
  });

  it('finds the next and previous heading around the reading line', () => {
    const tops = [0, 400, 900, 1500];
    expect(adjacentHeading(tops, 0, 1)).toBe(1);
    expect(adjacentHeading(tops, 400, 1)).toBe(2);
    expect(adjacentHeading(tops, 1600, 1)).toBe(-1);
    expect(adjacentHeading(tops, 500, -1)).toBe(1);
    expect(adjacentHeading(tops, 400, -1)).toBe(0);
    expect(adjacentHeading(tops, 0, -1)).toBe(-1);
  });
});
