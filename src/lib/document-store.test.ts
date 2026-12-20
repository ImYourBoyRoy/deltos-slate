import { describe, expect, it } from 'vitest';
import { asOpenTab, type Tab } from './app-shell';
import { DocumentStore } from './document-store.svelte';
import type { OpenedDocument } from './types';
import { defined } from '../test-support';

function tab(id: string, source = `# ${id}`): Tab {
  const document = {
    id,
    title: id,
    source,
    html: '',
    revision: 'r',
    headings: [],
    links: [],
    issues: [],
    sourceMap: { version: 1, sourceHash: 'h', spans: [] },
    meta: { path: `/${id}.md`, fileName: `${id}.md`, bytes: source.length, encoding: 'utf-8', lineEnding: 'LF', finalNewline: false, profile: 'github' },
  } as unknown as OpenedDocument;
  return asOpenTab(document);
}

describe('DocumentStore', () => {
  it('derives the active tab and dirty tabs', () => {
    const store = new DocumentStore();
    store.append(tab('a'));
    store.append(tab('b'));
    store.activeId = 'b';
    expect(store.active?.id).toBe('b');
    expect(store.dirtyTabs).toEqual([]);
    store.update('a', (item) => ({ ...item, dirty: true }));
    expect(store.dirtyTabs.map((item) => item.id)).toEqual(['a']);
  });

  it('updates immutably and never mutates the previous tab objects', () => {
    const store = new DocumentStore();
    store.append(tab('a'));
    const before = store.tabs;
    const original = defined(before[0], 'original tab');
    store.update('a', (item) => ({ ...item, source: 'changed', dirty: true }));
    expect(store.tabs).not.toBe(before);
    expect(before[0]).toBe(original);
    expect(original.source).toBe('# a');
    expect(store.get('a')?.source).toBe('changed');
  });

  it('keeps tab payloads out of deep reactive proxies', () => {
    const store = new DocumentStore();
    const original = tab('a');
    store.append(original);
    expect(store.tabs[0]).toBe(original);
    expect(defined(store.tabs[0], 'first tab').sourceMap).toBe(original.sourceMap);
  });

  it('records one history entry per navigation, including re-opening an existing tab', () => {
    const store = new DocumentStore();
    store.append(tab('a'));
    store.append(tab('b'));
    store.activate('a');
    store.activate('b');
    store.activate('a');
    expect(store.history.back).toEqual(['a', 'b']);
    expect(store.canGoBack).toBe(true);
    expect(store.goBack()).toBe('b');
    expect(store.activeId).toBe('b');
    expect(store.canGoForward).toBe(true);
    expect(store.goForward()).toBe('a');
    expect(store.goForward()).toBeUndefined();
  });

  it('removes a tab, falls back to its left neighbour, and scrubs history', () => {
    const store = new DocumentStore();
    ['a', 'b', 'c'].forEach((id) => {
      store.append(tab(id));
    });
    store.activate('a');
    store.activate('b');
    store.activate('c');
    expect(store.remove('c')).toBe('b');
    expect(store.history.back).toEqual(['a', 'b']);
    expect(store.remove('a')).toBe('b');
    expect(store.history.back).toEqual(['b']);
    expect(store.remove('b')).toBeUndefined();
    expect(store.tabs).toEqual([]);
  });

  it('repoints history when Save As changes the native id', () => {
    const store = new DocumentStore();
    ['a', 'b'].forEach((id) => {
      store.append(tab(id));
    });
    store.activate('a');
    store.activate('b');
    store.renameInHistory('a', 'a2');
    expect(store.history.back).toEqual(['a2']);
  });
});
