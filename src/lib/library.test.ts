import { describe, expect, it } from 'vitest';
import {
  buildQuickOpenItems,
  DEFAULT_LIBRARY_PREFS,
  fuzzyMatch,
  groupRecent,
  highlightRuns,
  libraryPathKey,
  normalizeLibraryPrefs,
  rankQuickOpen,
  RECENT_SHOWN,
  sortTree,
  welcomeRecents,
  withDeletedLast,
  workspaceFilePath,
} from './library';
import type { FileNode } from './types';

const file = (name: string, relativePath: string, modified?: number): FileNode => ({
  id: relativePath, name, relativePath, isDirectory: false, children: [], ...(modified === undefined ? {} : { modified, size: 10 }),
});
const folder = (name: string, children: FileNode[]): FileNode => ({
  id: name, name, relativePath: name, isDirectory: true, children,
});

const tree = folder('notes', [
  folder('archive', [file('old.md', 'archive/old.md', 100), file('older.md', 'archive/older.md', 50)]),
  folder('fresh', [file('new.md', 'fresh/new.md', 900)]),
  file('b.md', 'b.md', 300),
  file('a10.md', 'a10.md', 200),
  file('a2.md', 'a2.md'),
]);
const names = (node: FileNode) => node.children.map((child) => child.name);

describe('library preferences', () => {
  it('normalises stored values and picks newest-first for modified', () => {
    expect(normalizeLibraryPrefs(undefined)).toEqual(DEFAULT_LIBRARY_PREFS);
    expect(normalizeLibraryPrefs({ sort: 'modified' })).toEqual({ sort: 'modified', direction: 'desc', foldersFirst: true });
    expect(normalizeLibraryPrefs({ sort: 'modified', direction: 'asc', foldersFirst: false })).toEqual({ sort: 'modified', direction: 'asc', foldersFirst: false });
    expect(normalizeLibraryPrefs({ sort: 'size', direction: 'sideways', foldersFirst: 'no' })).toEqual(DEFAULT_LIBRARY_PREFS);
  });
});

describe('sortTree', () => {
  it('sorts by name naturally, folders first, in either direction', () => {
    expect(names(sortTree(tree, DEFAULT_LIBRARY_PREFS))).toEqual(['archive', 'fresh', 'a2.md', 'a10.md', 'b.md']);
    expect(names(sortTree(tree, { ...DEFAULT_LIBRARY_PREFS, direction: 'desc' }))).toEqual(['fresh', 'archive', 'b.md', 'a10.md', 'a2.md']);
  });

  it('sorts by modified, newest first, with unknown times last in both directions', () => {
    const newestFirst = sortTree(tree, { sort: 'modified', direction: 'desc', foldersFirst: true });
    // Folders rank by their newest file.
    expect(names(newestFirst)).toEqual(['fresh', 'archive', 'b.md', 'a10.md', 'a2.md']);
    expect(names(newestFirst.children[1]!)).toEqual(['old.md', 'older.md']);
    const oldestFirst = sortTree(tree, { sort: 'modified', direction: 'asc', foldersFirst: true });
    expect(names(oldestFirst)).toEqual(['archive', 'fresh', 'a10.md', 'b.md', 'a2.md']);
  });

  it('can mix folders and files, never mutates, and leaves leaves alone', () => {
    const before = JSON.stringify(tree);
    const mixed = sortTree(tree, { sort: 'modified', direction: 'desc', foldersFirst: false });
    expect(names(mixed)).toEqual(['fresh', 'b.md', 'a10.md', 'archive', 'a2.md']);
    expect(JSON.stringify(tree)).toBe(before);
    const leaf = file('x.md', 'x.md');
    expect(sortTree(leaf, DEFAULT_LIBRARY_PREFS)).toBe(leaf);
  });
});

describe('paths', () => {
  it('keys paths the way the platform compares them', () => {
    expect(libraryPathKey('C:\\Docs\\A.md')).toBe('c:/docs/a.md');
    expect(libraryPathKey('/Docs/A.md')).toBe('/Docs/A.md');
    expect(workspaceFilePath('C:\\notes', 'sub/a.md')).toBe('C:\\notes\\sub\\a.md');
    expect(workspaceFilePath('/home/u/notes/', 'sub/a.md')).toBe('/home/u/notes/sub/a.md');
  });
});

describe('fuzzy matching', () => {
  it('needs the characters in order and prefers runs and word starts', () => {
    expect(fuzzyMatch('xyz', 'ridge')).toBeNull();
    expect(fuzzyMatch('rg', 'ridge')?.indices).toEqual([0, 3]);
    const run = fuzzyMatch('rid', 'ridge notes')!;
    const scattered = fuzzyMatch('rid', 'red island dog')!;
    expect(run.score).toBeGreaterThan(scattered.score);
    expect(fuzzyMatch('fn', 'field-notes.md')?.indices).toEqual([0, 6]);
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, indices: [] });
    expect(fuzzyMatch('RIDGE', 'ridge')).not.toBeNull();
  });

  it('splits text into highlighted runs', () => {
    expect(highlightRuns('ridge', [0, 1])).toEqual([{ text: 'ri', hit: true }, { text: 'dge', hit: false }]);
    expect(highlightRuns('ridge', [])).toEqual([{ text: 'ridge', hit: false }]);
    expect(highlightRuns('ab', [1])).toEqual([{ text: 'a', hit: false }, { text: 'b', hit: true }]);
  });
});

describe('quick open', () => {
  const workspace = {
    displayPath: '/home/u/notes',
    root: folder('notes', [folder('trips', [file('ridge.md', 'trips/ridge.md', 5), file('coast.md', 'trips/coast.md', 4)]), file('todo.md', 'todo.md', 3)]),
  };
  const items = buildQuickOpenItems({
    pinned: [{ path: '/home/u/notes/todo.md', exists: true }, { path: '/gone/lost.md', exists: false }],
    recent: ['/home/u/notes/trips/ridge.md', '/home/u/other/diary.md', '/home/u/notes/todo.md'],
    workspace,
  });

  it('lists pinned, then recent, then the rest of the workspace, one entry per file', () => {
    expect(items.map((item) => `${item.kind}:${item.label}`)).toEqual([
      'pinned:todo.md', 'pinned:lost.md', 'recent:ridge.md', 'recent:diary.md', 'workspace:coast.md',
    ]);
    expect(items[0]!.node?.relativePath).toBe('todo.md');
    expect(items[1]!.missing).toBe(true);
    expect(items[2]!.detail).toBe('trips');
    expect(items[3]!.detail).toBe('/home/u/other');
    expect(items[4]!.detail).toBe('trips');
  });

  it('ranks by file name, falls back to the folder path, and highlights the hits', () => {
    const ranked = rankQuickOpen(items, 'rdg');
    expect(ranked[0]!.item.label).toBe('ridge.md');
    expect(ranked[0]!.labelHits).toEqual([0, 2, 3]);
    const byFolder = rankQuickOpen(items, 'trips/co');
    expect(byFolder.map((entry) => entry.item.label)).toContain('coast.md');
    expect(byFolder[0]!.detailHits.length).toBeGreaterThan(0);
    expect(rankQuickOpen(items, 'qqq')).toEqual([]);
    expect(rankQuickOpen(items, '').map((entry) => entry.item.id)).toEqual(items.map((item) => item.id));
    expect(rankQuickOpen(items, '', 2)).toHaveLength(2);
  });

  it('works without a workspace', () => {
    const only = buildQuickOpenItems({ pinned: [], recent: ['C:\\Docs\\a.md', 'c:/docs/A.md'], workspace: null });
    expect(only).toHaveLength(1);
    expect(only[0]!.detail).toBe('C:/Docs');
  });
});

describe('recent grouping', () => {
  it('removes pinned files from the recent group', () => {
    const groups = groupRecent(['/a.md', '/b.md', 'C:\\X\\c.md'], [{ path: '/b.md', exists: true }, { path: 'c:/x/C.md', exists: false }]);
    expect(groups.recent).toEqual(['/a.md']);
    expect(groups.pinned).toHaveLength(2);
  });
});

describe('welcomeRecents', () => {
  it('leads with pins that still exist, skips stale pins and stays within the shown limit', () => {
    const recent = Array.from({ length: 12 }, (_, index) => `/docs/r${index}.md`);
    const list = welcomeRecents(recent, [{ path: '/docs/r5.md', exists: true }, { path: '/docs/gone.md', exists: false }]);
    expect(list).toHaveLength(RECENT_SHOWN);
    expect(list[0]).toBe('/docs/r5.md');
    expect(list).not.toContain('/docs/gone.md');
    expect(list.filter((path) => path === '/docs/r5.md')).toHaveLength(1);
  });
});

describe('withDeletedLast', () => {
  const folder = (name: string) => ({ id: name, name, relativePath: name, isDirectory: true, children: [] }) as unknown as FileNode;
  const root = { ...folder(''), children: [folder('Recently deleted'), folder('Work')] };
  it('moves the phone folder of deleted documents to the end, and leaves other workspaces alone', () => {
    expect(withDeletedLast(root, true).children.map((node) => node.name)).toEqual(['Work', 'Recently deleted']);
    expect(withDeletedLast(root, false)).toBe(root);
  });
});
