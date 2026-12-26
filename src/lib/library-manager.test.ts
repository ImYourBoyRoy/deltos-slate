import { describe, expect, it } from 'vitest';
import { dateHeading, folderRows, inPlace, rowsOf, searchFiles, selectionAfter, sortFiles, tagCounts, type LibraryFile , rowExcerpt } from './library-manager';

const file = (relativePath: string, extra: Partial<LibraryFile> = {}): LibraryFile => ({ relativePath, title: '', excerpt: '', tags: [], modified: 0, size: 0, ...extra });
const paths = (files: readonly LibraryFile[]) => files.map((entry) => entry.relativePath);

const files = [
  file('Trips/oslo.md', { title: 'Oslo in winter', tags: ['travel', 'work/plans'], modified: 300, size: 5 }),
  file('Trips/Old/rome.slate', { tags: ['Travel'], modified: 100, size: 900 }),
  file('note 10.md', { modified: 200 }),
  file('note 9.md', { modified: 200 }),
  file('Recently deleted/gone.md', { tags: ['travel'], modified: 400 }),
];

describe('library places', () => {
  it('keeps deleted documents out of everything but their own folder', () => {
    expect(paths(inPlace(files, { kind: 'all' }, [], new Set(), true))).not.toContain('Recently deleted/gone.md');
    expect(paths(inPlace(files, { kind: 'folder', path: 'Recently deleted' }, [], new Set(), true))).toEqual(['Recently deleted/gone.md']);
    // On a computer that is an ordinary folder name.
    expect(inPlace(files, { kind: 'all' }, [], new Set(), false)).toHaveLength(5);
  });

  it('finds documents by folder, group and tag', () => {
    const groups = [{ id: 'g', name: 'G', files: ['note 9.md', 'missing.md'] }];
    expect(paths(inPlace(files, { kind: 'folder', path: 'Trips' }, groups, new Set(), true))).toEqual(['Trips/oslo.md', 'Trips/Old/rome.slate']);
    expect(paths(inPlace(files, { kind: 'group', id: 'g' }, groups, new Set(), true))).toEqual(['note 9.md']);
    expect(paths(inPlace(files, { kind: 'ungrouped' }, groups, new Set(), true))).not.toContain('note 9.md');
    expect(inPlace(files, { kind: 'tag', tag: 'travel' }, groups, new Set(), true)).toHaveLength(2);
    expect(paths(inPlace(files, { kind: 'tag', tag: 'work' }, groups, new Set(), true))).toEqual(['Trips/oslo.md']);
  });

  it('searches names, folders, tags and the text the index matched', () => {
    expect(paths(searchFiles(files, 'winter OSLO', new Set()))).toEqual(['Trips/oslo.md']);
    expect(paths(searchFiles(files, '#travel trips', new Set()))).toHaveLength(2);
    expect(paths(searchFiles(files, 'fjord', new Set(['note 9.md'])))).toEqual(['note 9.md']);
  });

  it('sorts by the name people see, numbers in order', () => {
    expect(paths(sortFiles(files.slice(0, 4), 'name', true))).toEqual(['note 9.md', 'note 10.md', 'Trips/oslo.md', 'Trips/Old/rome.slate']);
    expect(paths(sortFiles(files.slice(0, 4), 'modified', false))[0]).toBe('Trips/oslo.md');
  });

  it('counts documents below each folder and hides what is inside a closed one', () => {
    const folders = ['Empty', 'Recently deleted', 'Trips', 'Trips/Old'];
    const closed = folderRows(folders, files, new Set());
    expect(closed.map((row) => [row.name, row.count])).toEqual([['Empty', 0], ['Trips', 2], ['Recently deleted', 1]]);
    expect(folderRows(folders, files, new Set(['Trips'])).map((row) => `${row.depth}${row.name}`)).toEqual(['0Empty', '0Trips', '1Old', '0Recently deleted']);
  });

  it('counts tags once whatever their case', () => {
    expect(tagCounts(files)).toEqual([{ tag: 'travel', count: 2 }, { tag: 'work/plans', count: 1 }]);
  });
});

describe('library rows', () => {
  const now = new Date(2026, 11, 25, 12);
  const at = (...parts: [number, number, number, number]) => new Date(...parts).getTime() / 1000;

  it('names dates the way people do', () => {
    expect(dateHeading(at(2026, 11, 25, 0), now)).toBe('Today');
    expect(dateHeading(at(2026, 11, 24, 23), now)).toBe('Yesterday');
    expect(dateHeading(at(2026, 11, 19, 1), now)).toBe('Last 7 days');
    expect(dateHeading(at(2026, 11, 1, 1), now)).toBe('Last 30 days');
    expect(dateHeading(at(2025, 2, 1, 1), now)).toContain('2025');
    expect(dateHeading(0, now)).toBe('Unknown date');
  });

  it('puts one heading before each run', () => {
    const rows = rowsOf([file('a.md', { modified: at(2026, 11, 25, 9) }), file('b.md', { modified: at(2026, 11, 25, 8) }), file('c.md', { modified: at(2026, 11, 24, 8) })], true, now);
    expect(rows.map((row) => (row.kind === 'heading' ? row.label : row.id))).toEqual(['Today', 'a.md', 'b.md', 'Yesterday', 'c.md']);
  });

  it('extends a selection from the last click', () => {
    const list = files.slice(0, 4);
    expect([...selectionAfter(new Set(['Trips/oslo.md']), list, 'note 10.md', 'Trips/oslo.md', true)]).toHaveLength(3);
    expect([...selectionAfter(new Set(['note 9.md']), list, 'note 9.md', '', false)]).toEqual([]);
  });

  it('stays quick with ten thousand documents', () => {
    const many = Array.from({ length: 10_000 }, (_, index) => file(`Folder ${index % 200}/Note ${index}.md`, { title: `Note ${index}`, modified: index, tags: [`t${index % 30}`] }));
    const started = performance.now();
    rowsOf(sortFiles(searchFiles(inPlace(many, { kind: 'all' }, [], new Set(), true), 'note 1', new Set()), 'name', true), false);
    folderRows([], many, new Set());
    tagCounts(many);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('does not say the title twice', () => {
    const note = { relativePath: 'Garden plan.md', title: '', excerpt: 'Garden plan Order timber.', tags: [], modified: 0, size: 1 };
    expect(rowExcerpt(note)).toBe('Order timber.');
    expect(rowExcerpt({ ...note, excerpt: 'Order timber.' })).toBe('Order timber.');
  });
});
