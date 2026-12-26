/**
 * What the library screen shows: which documents belong to a place (everything,
 * a folder, a group, a tag), how they are ordered, and the headings between them.
 * Pure functions over the listing the native side sends, fast enough to run on
 * every keystroke over tens of thousands of documents.
 */
import { RECENTLY_DELETED } from './library';

export interface LibraryFile {
  relativePath: string;
  /** First heading; empty when there is none or the file is not indexed yet. */
  title: string;
  excerpt: string;
  tags: string[];
  /** Seconds since 1970; 0 when unknown. */
  modified: number;
  size: number;
}

export interface LibraryGroup {
  id: string;
  name: string;
  files: string[];
}

export interface LibraryListing {
  files: LibraryFile[];
  folders: string[];
  groups: LibraryGroup[];
  groupsError: string;
  truncated: boolean;
  indexing: boolean;
}

export type GroupChange =
  | { kind: 'create'; name: string; files: string[] }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'delete'; id: string }
  | { kind: 'add' | 'remove'; id: string; files: string[] };

export interface BulkChange {
  moved: [from: string, to: string][];
  updated: string[];
  notUpdated: string[];
  failed: [path: string, reason: string][];
}

export type Place =
  | { kind: 'all' }
  | { kind: 'pinned' }
  | { kind: 'ungrouped' }
  | { kind: 'folder'; path: string }
  | { kind: 'group'; id: string }
  | { kind: 'tag'; tag: string };

export type ManagerSort = 'modified' | 'name' | 'size';

export const samePlace = (left: Place, right: Place): boolean => JSON.stringify(left) === JSON.stringify(right);

export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const stemOf = (path: string): string => nameOf(path).replace(/\.[^.]+$/u, '');

/** What to call a document in the list: its title, or its file name without the type. */
export const displayTitle = (file: LibraryFile): string => file.title || stemOf(file.relativePath);

/** The first words, without the title they often start with. */
export function rowExcerpt(file: LibraryFile): string {
  const title = displayTitle(file);
  const { excerpt } = file;
  return excerpt.toLowerCase().startsWith(title.toLowerCase()) ? excerpt.slice(title.length).replace(/^[\s:.,–—-]+/u, '') : excerpt;
}

export const isDeleted = (path: string): boolean => path === RECENTLY_DELETED || path.startsWith(`${RECENTLY_DELETED}/`);

export function inPlace(files: readonly LibraryFile[], place: Place, groups: readonly LibraryGroup[], pinned: ReadonlySet<string>, library: boolean): LibraryFile[] {
  const bin = place.kind === 'folder' && isDeleted(place.path);
  // Deleted documents are only ever seen in their own folder.
  const live = library && !bin ? files.filter((file) => !isDeleted(file.relativePath)) : [...files];
  switch (place.kind) {
    case 'all': return live;
    case 'pinned': return live.filter((file) => pinned.has(file.relativePath));
    case 'folder': return live.filter((file) => file.relativePath.startsWith(`${place.path}/`));
    case 'tag': {
      const tag = place.tag.toLowerCase();
      // `#work` also holds `#work/plans`.
      return live.filter((file) => file.tags.some((own) => own.toLowerCase() === tag || own.toLowerCase().startsWith(`${tag}/`)));
    }
    case 'group': {
      const members = new Set(groups.find((group) => group.id === place.id)?.files);
      return live.filter((file) => members.has(file.relativePath));
    }
    case 'ungrouped': {
      const members = new Set(groups.flatMap((group) => group.files));
      return live.filter((file) => !members.has(file.relativePath));
    }
  }
}

/** Every word has to appear in the name, title, folder or tags, or the text search found the document. */
export function searchFiles(files: readonly LibraryFile[], query: string, textMatches: ReadonlySet<string>): LibraryFile[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length) return [...files];
  return files.filter((file) => {
    if (textMatches.has(file.relativePath)) return true;
    const text = `${file.title}\n${file.relativePath}\n${file.tags.map((tag) => `#${tag}`).join(' ')}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortFiles(files: readonly LibraryFile[], sort: ManagerSort, ascending: boolean): LibraryFile[] {
  const sign = ascending ? 1 : -1;
  if (sort === 'name') {
    // Names are worked out once per file, not once per comparison.
    return files.map((file) => ({ file, name: displayTitle(file) }))
      .sort((left, right) => (collator.compare(left.name, right.name) || collator.compare(left.file.relativePath, right.file.relativePath)) * sign)
      .map(({ file }) => file);
  }
  return [...files].sort((left, right) => (left[sort] - right[sort]) * sign || collator.compare(left.relativePath, right.relativePath));
}

/** "Today", "Yesterday", "Last 7 days", "Last 30 days", then "March" or "March 2025". */
export function dateHeading(seconds: number, now = new Date()): string {
  if (!seconds) return 'Unknown date';
  const date = new Date(seconds * 1000);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (date.getTime() >= midnight) return 'Today';
  if (date.getTime() >= midnight - day) return 'Yesterday';
  if (date.getTime() >= midnight - 7 * day) return 'Last 7 days';
  if (date.getTime() >= midnight - 30 * day) return 'Last 30 days';
  return date.toLocaleDateString(undefined, date.getFullYear() === now.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
}

export type LibraryRow = { kind: 'heading'; id: string; label: string } | { kind: 'file'; id: string; file: LibraryFile; index: number };

export function rowsOf(files: readonly LibraryFile[], byDate: boolean, now = new Date()): LibraryRow[] {
  const rows: LibraryRow[] = [];
  let last = '';
  files.forEach((file, index) => {
    const label = byDate ? dateHeading(file.modified, now) : '';
    if (label && label !== last) {
      rows.push({ kind: 'heading', id: `heading:${label}`, label });
      last = label;
    }
    rows.push({ kind: 'file', id: file.relativePath, file, index });
  });
  return rows;
}

export interface FolderRow { path: string; name: string; depth: number; count: number; hasChildren: boolean }

/** The folders as an indented list, each with the number of documents at and below it. Children of a closed folder are left out. */
export function folderRows(folders: readonly string[], files: readonly LibraryFile[], open: ReadonlySet<string>): FolderRow[] {
  const counts = new Map<string, number>(folders.map((path) => [path, 0]));
  for (const file of files) {
    for (let path = folderOf(file.relativePath); path; path = folderOf(path)) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  const children = new Map<string, string[]>();
  for (const path of counts.keys()) {
    const parent = folderOf(path);
    const siblings = children.get(parent);
    if (siblings) siblings.push(path);
    else children.set(parent, [path]);
  }
  const rows: FolderRow[] = [];
  const visit = (parent: string, depth: number) => {
    const own = children.get(parent) ?? [];
    own.sort((left, right) => Number(left === RECENTLY_DELETED) - Number(right === RECENTLY_DELETED) || collator.compare(nameOf(left), nameOf(right)));
    for (const path of own) {
      const hasChildren = children.has(path);
      rows.push({ path, name: nameOf(path), depth, count: counts.get(path) ?? 0, hasChildren });
      if (hasChildren && open.has(path)) visit(path, depth + 1);
    }
  };
  visit('', 0);
  return rows;
}

/** Tags with their number of documents, most used first. */
export function tagCounts(files: readonly LibraryFile[]): { tag: string; count: number }[] {
  const found = new Map<string, { tag: string; count: number }>();
  for (const file of files) {
    if (isDeleted(file.relativePath)) continue;
    for (const tag of file.tags) {
      const entry = found.get(tag.toLowerCase());
      if (entry) entry.count += 1;
      else found.set(tag.toLowerCase(), { tag, count: 1 });
    }
  }
  return [...found.values()].sort((left, right) => right.count - left.count || collator.compare(left.tag, right.tag));
}

/** The selection after a click on `path`: plain, with Ctrl/Cmd, or with Shift from the last one clicked. */
export function selectionAfter(current: ReadonlySet<string>, files: readonly LibraryFile[], path: string, anchor: string, range: boolean): Set<string> {
  const next = new Set(current);
  if (range && anchor) {
    const from = files.findIndex((file) => file.relativePath === anchor);
    const to = files.findIndex((file) => file.relativePath === path);
    if (from >= 0 && to >= 0) {
      for (const file of files.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(file.relativePath);
      return next;
    }
  }
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
