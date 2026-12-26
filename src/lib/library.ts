/**
 * Pure helpers for the library: sorting the workspace tree, de-duplicating
 * and ranking the files Quick Open offers, and the grouping of Recent.
 * Nothing here touches the file system; paths are display strings the native
 * side produced, and opening still goes through grants.
 */
import type { FileNode } from './types';

export type LibrarySort = 'name' | 'modified';
export type LibraryDirection = 'asc' | 'desc';

export interface LibraryPrefs {
  sort: LibrarySort;
  direction: LibraryDirection;
  foldersFirst: boolean;
}

export const DEFAULT_LIBRARY_PREFS: LibraryPrefs = { sort: 'name', direction: 'asc', foldersFirst: true };

/** Newest first is what "modified" means to a reader, so it is the default direction there. */
export function defaultDirectionFor(sort: LibrarySort): LibraryDirection {
  return sort === 'modified' ? 'desc' : 'asc';
}

export function normalizeLibraryPrefs(value: unknown): LibraryPrefs {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const sort: LibrarySort = source.sort === 'modified' ? 'modified' : 'name';
  const direction: LibraryDirection = source.direction === 'asc' || source.direction === 'desc'
    ? source.direction
    : defaultDirectionFor(sort);
  return {
    sort,
    direction,
    foldersFirst: typeof source.foldersFirst === 'boolean' ? source.foldersFirst : true,
  };
}

/** A path as a comparison key: separators unified, case folded where the file system folds it. */
export function libraryPathKey(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/');
  return /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//') ? normalized.toLowerCase() : normalized;
}

/** The phone's folder of deleted documents (src-tauri/src/mobile_library.rs). */
export const RECENTLY_DELETED = 'Recently deleted';

/** In the phone's own documents, deleted ones come after everything else. */
export function withDeletedLast(root: FileNode, library: boolean): FileNode {
  const deleted = library ? root.children.filter((node) => node.relativePath === RECENTLY_DELETED) : [];
  return deleted.length ? { ...root, children: [...root.children.filter((node) => !deleted.includes(node)), ...deleted] } : root;
}

/** The absolute display path of a workspace file. */
export function workspaceFilePath(displayPath: string, relativePath: string): string {
  const root = displayPath.replace(/[\\/]+$/, '');
  const separator = displayPath.includes('\\') && !displayPath.includes('/') ? '\\' : '/';
  return `${root}${separator}${separator === '\\' ? relativePath.replaceAll('/', '\\') : relativePath}`;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Newest modified time at or below a node (0 when nothing reports one). */
function newest(node: FileNode): number {
  if (!node.isDirectory) return node.modified ?? 0;
  let best = 0;
  for (const child of node.children) best = Math.max(best, newest(child));
  return best;
}

/**
 * A copy of the tree ordered by the preferences. The scan order from the
 * native side (folders first, by name) is the default; this only reorders.
 * Items without a modified time sort after the ones that have one in both
 * directions, so an unknown time never looks like the newest or the oldest.
 */
export function sortTree(node: FileNode, prefs: LibraryPrefs): FileNode {
  if (!node.isDirectory || node.children.length === 0) return node;
  const sign = prefs.direction === 'asc' ? 1 : -1;
  const children = node.children.map((child) => sortTree(child, prefs));
  const modifiedOf = (child: FileNode) => (prefs.sort === 'modified' ? newest(child) : 0);
  children.sort((left, right) => {
    if (prefs.foldersFirst && left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1;
    if (prefs.sort === 'modified') {
      const a = modifiedOf(left);
      const b = modifiedOf(right);
      if (a !== b) {
        if (a === 0) return 1;
        if (b === 0) return -1;
        return (a - b) * sign;
      }
    }
    // Name is the tiebreak for modified, and the order itself for name.
    const byName = collator.compare(left.name, right.name);
    return prefs.sort === 'name' ? byName * sign : byName;
  });
  return { ...node, children };
}

// ---------------------------------------------------------------- Quick Open

export type QuickOpenKind = 'pinned' | 'recent' | 'workspace';

export interface QuickOpenItem {
  /** Unique within one list. */
  id: string;
  kind: QuickOpenKind;
  /** File name. */
  label: string;
  /** Folder shown under the name: relative to the workspace when there is one, else the parent folder. */
  detail: string;
  /** Absolute display path when known (recent and pinned entries, workspace files). */
  path?: string;
  /** The workspace tree node, when the file is in the open workspace. */
  node?: FileNode;
  /** A pin whose file is gone. */
  missing?: boolean;
}

export interface QuickOpenSources {
  pinned: readonly { path: string; exists: boolean }[];
  recent: readonly string[];
  workspace: { displayPath: string; root: FileNode } | null;
}

function fileName(path: string): string {
  return path.replaceAll('\\', '/').split('/').at(-1) || path;
}

function parentFolder(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const slash = normalized.lastIndexOf('/');
  return slash > 0 ? normalized.slice(0, slash) : '';
}

export function flattenWorkspaceFiles(root: FileNode): FileNode[] {
  const files: FileNode[] = [];
  const visit = (node: FileNode) => {
    if (!node.isDirectory) files.push(node);
    else for (const child of node.children) visit(child);
  };
  visit(root);
  return files;
}

/**
 * Everything Quick Open can offer, de-duplicated by file: pinned first, then
 * recent (most recent first), then the rest of the workspace by name. A file
 * that is both recent and in the workspace is one entry that keeps its
 * workspace node, so it opens with its workspace around it.
 */
export function buildQuickOpenItems(sources: QuickOpenSources): QuickOpenItem[] {
  const items: QuickOpenItem[] = [];
  const seen = new Map<string, QuickOpenItem>();
  const workspaceBy = new Map<string, FileNode>();
  const workspaceRoot = sources.workspace?.displayPath ?? '';
  if (sources.workspace) {
    for (const node of flattenWorkspaceFiles(sources.workspace.root)) {
      workspaceBy.set(libraryPathKey(workspaceFilePath(workspaceRoot, node.relativePath)), node);
    }
  }
  const relativeDetail = (path: string, node: FileNode | undefined) => {
    if (node) return parentFolder(node.relativePath) || '';
    return parentFolder(path);
  };
  const add = (kind: QuickOpenKind, path: string, missing = false) => {
    const key = libraryPathKey(path);
    if (seen.has(key)) return;
    const node = workspaceBy.get(key);
    const item: QuickOpenItem = {
      id: `${kind}:${key}`,
      kind,
      label: fileName(path),
      detail: relativeDetail(path, node),
      path,
      ...(node ? { node } : {}),
      ...(missing ? { missing: true } : {}),
    };
    seen.set(key, item);
    items.push(item);
  };
  for (const pin of sources.pinned) add('pinned', pin.path, !pin.exists);
  for (const path of sources.recent) add('recent', path);
  if (sources.workspace) {
    const rest = [...workspaceBy.entries()]
      .filter(([key]) => !seen.has(key))
      .sort((left, right) => collator.compare(left[1].relativePath, right[1].relativePath));
    for (const [, node] of rest) {
      const path = workspaceFilePath(workspaceRoot, node.relativePath);
      const key = libraryPathKey(path);
      const item: QuickOpenItem = {
        id: `workspace:${key}`,
        kind: 'workspace',
        label: node.name,
        detail: parentFolder(node.relativePath),
        path,
        node,
      };
      seen.set(key, item);
      items.push(item);
    }
  }
  return items;
}

export interface FuzzyMatch {
  score: number;
  /** Indices into the matched text, ascending. */
  indices: number[];
}

const WORD_START = /[\s/\\._-]/;

/**
 * Subsequence match, case-insensitive. Rewards runs of consecutive
 * characters, matches at the start of a word, and an early first match;
 * returns null when the query's characters do not all appear in order.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = query.toLowerCase();
  if (!needle) return { score: 0, indices: [] };
  const haystack = text.toLowerCase();
  const indices: number[] = [];
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const character of needle) {
    let found = haystack.indexOf(character, from);
    if (found < 0) return null;
    // Prefer a word-start occurrence when one is close by.
    if (found !== previous + 1) {
      const boundary = nextWordStart(haystack, character, from);
      if (boundary >= 0 && boundary - found <= 8) found = boundary;
    }
    score += 10;
    if (found === previous + 1) score += 15;
    if (found === 0 || WORD_START.test(text[found - 1] ?? '')) score += 12;
    if (text[found] === query[indices.length]) score += 1;
    indices.push(found);
    previous = found;
    from = found + 1;
  }
  score -= indices[0] ?? 0;
  score -= Math.max(0, haystack.length - needle.length) * 0.05;
  return { score, indices };
}

function nextWordStart(haystack: string, character: string, from: number): number {
  for (let index = from; index < haystack.length; index += 1) {
    if (haystack[index] === character && (index === 0 || WORD_START.test(haystack[index - 1] ?? ''))) return index;
  }
  return -1;
}

export interface RankedQuickOpenItem {
  item: QuickOpenItem;
  /** Matched character positions in the file name. */
  labelHits: number[];
  /** Matched character positions in the folder line (when the name alone did not match). */
  detailHits: number[];
}

const KIND_BONUS: Record<QuickOpenKind, number> = { pinned: 6, recent: 3, workspace: 0 };

/** The list for a query: best matches first, original order for an empty query. */
export function rankQuickOpen(items: readonly QuickOpenItem[], query: string, limit = 60): RankedQuickOpenItem[] {
  const trimmed = query.trim();
  if (!trimmed) return items.slice(0, limit).map((item) => ({ item, labelHits: [], detailHits: [] }));
  const ranked: Array<RankedQuickOpenItem & { score: number; order: number }> = [];
  items.forEach((item, order) => {
    const byName = fuzzyMatch(trimmed, item.label);
    if (byName) {
      ranked.push({ item, labelHits: byName.indices, detailHits: [], score: byName.score + 40 + KIND_BONUS[item.kind], order });
      return;
    }
    // Typing a folder as well as a name ("notes/ridge") matches the whole path.
    const full = item.detail ? `${item.detail}/${item.label}` : item.label;
    const byPath = fuzzyMatch(trimmed.replaceAll('\\', '/'), full);
    if (!byPath) return;
    const offset = item.detail ? item.detail.length + 1 : 0;
    ranked.push({
      item,
      labelHits: byPath.indices.filter((index) => index >= offset).map((index) => index - offset),
      detailHits: byPath.indices.filter((index) => index < item.detail.length),
      score: byPath.score + KIND_BONUS[item.kind],
      order,
    });
  });
  ranked.sort((left, right) => right.score - left.score || left.order - right.order);
  return ranked.slice(0, limit).map(({ item, labelHits, detailHits }) => ({ item, labelHits, detailHits }));
}

/** Split text into runs for rendering, marking the matched characters. */
export function highlightRuns(text: string, hits: readonly number[]): Array<{ text: string; hit: boolean }> {
  if (!hits.length) return [{ text, hit: false }];
  const set = new Set(hits);
  const runs: Array<{ text: string; hit: boolean }> = [];
  let current = '';
  let currentHit = false;
  [...text].forEach((character, index) => {
    const hit = set.has(index);
    if (current && hit !== currentHit) {
      runs.push({ text: current, hit: currentHit });
      current = '';
    }
    current += character;
    currentHit = hit;
  });
  if (current) runs.push({ text: current, hit: currentHit });
  return runs;
}

// ---------------------------------------------------------------- Recent

/** Recent documents the sidebar and dialog show before "Show all". */
export const RECENT_SHOWN = 8;

export interface RecentGroups {
  pinned: Array<{ path: string; exists: boolean }>;
  /** Recent files that are not pinned, newest first. */
  recent: string[];
}

/** The few files the welcome screen offers: pinned files first, then the newest recents, up to the shown limit. */
export function welcomeRecents(recent: readonly string[], pinned: readonly { path: string; exists: boolean }[]): string[] {
  const groups = groupRecent(recent, pinned);
  return [...groups.pinned.filter((pin) => pin.exists).map((pin) => pin.path), ...groups.recent].slice(0, RECENT_SHOWN);
}

export function groupRecent(recent: readonly string[], pinned: readonly { path: string; exists: boolean }[]): RecentGroups {
  const pinnedKeys = new Set(pinned.map((pin) => libraryPathKey(pin.path)));
  return {
    pinned: [...pinned],
    recent: recent.filter((path) => !pinnedKeys.has(libraryPathKey(path))),
  };
}
