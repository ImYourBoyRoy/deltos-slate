import { libraryPathKey } from './library';

/** Remembered natively (mirrors `MAX_RECENT` in settings.rs); the UI shows the newest few and offers the rest. */
export const MAX_RECENT_DOCUMENTS = 30;

/** Keep recent-document settings bounded, string-only, and free of duplicates. */
export function normalizeRecentDocumentPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const path = item.trim();
    if (!path) continue;
    const normalized = path.replaceAll('\\', '/');
    // Windows drive and UNC paths are case-insensitive; preserve case for
    // POSIX paths where `/Docs/README.md` and `/docs/README.md` may differ.
    const key = /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')
      ? normalized.toLowerCase()
      : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    paths.push(path);
    if (paths.length >= MAX_RECENT_DOCUMENTS) break;
  }
  return paths;
}

/** Move an opened document to the front while preserving the bounded list. */
export function rememberRecentDocument(paths: readonly string[], path: string): string[] {
  return normalizeRecentDocumentPaths([path, ...paths]);
}

/** Remove one path from history without touching the file on disk. */
/** Follow a file or folder that moved to `to`, or was deleted (`to` is null). */
export function relocateRecentDocuments(paths: readonly string[], from: string, to: string | null): string[] {
  const key = libraryPathKey(from);
  return normalizeRecentDocumentPaths(paths.flatMap((path) => {
    const current = libraryPathKey(path);
    if (current !== key && !current.startsWith(`${key}/`)) return [path];
    return to === null ? [] : [`${to}${path.slice(from.length)}`];
  }));
}

export function removeRecentDocumentPath(paths: readonly string[], path: string): string[] {
  const normalizedTarget = path.replaceAll('\\', '/');
  const targetKey = /^[A-Za-z]:\//.test(normalizedTarget) || normalizedTarget.startsWith('//')
    ? normalizedTarget.toLowerCase()
    : normalizedTarget;
  return normalizeRecentDocumentPaths(paths.filter((candidate) => {
    const normalizedCandidate = candidate.replaceAll('\\', '/');
    const candidateKey = /^[A-Za-z]:\//.test(normalizedCandidate) || normalizedCandidate.startsWith('//')
      ? normalizedCandidate.toLowerCase()
      : normalizedCandidate;
    return candidateKey !== targetKey;
  }));
}

export function recentDocumentName(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  return normalized.split('/').at(-1) || path;
}

export function recentDocumentDirectory(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const lastSeparator = normalized.lastIndexOf('/');
  return lastSeparator > 0 ? normalized.slice(0, lastSeparator) : normalized;
}

/**
 * Private working copies made by the mobile pickers live at
 * `<app data dir>/imports/<32 lowercase hex>/<name>` (src-tauri/src/mobile_files.rs).
 * Both separators are accepted so the check is host-independent.
 */
const PRIVATE_IMPORT_PATH = /(?:^|\/)imports\/[0-9a-f]{32}\/[^/]+$/;

/** True when `path` is an app-private imported copy rather than the user's own file. */
export function isPrivateImportPath(path: string): boolean {
  return PRIVATE_IMPORT_PATH.test(path.trim().replaceAll('\\', '/'));
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Readable two-line summary of a Recent entry that never exposes a raw path:
 * `name` is the file stem (for an imported copy, the original file's name) and
 * `detail` is "Opened file" for a mobile document (Save updates its original when Android allows it) or else the name of the
 * parent folder. The age of an import is not derivable from its path, so the
 * second argument is reserved for callers that later learn a timestamp.
 */
export function recentDocumentSummary(
  path: string,
  _now: number = Date.now(),
): { name: string; detail: string } {
  const trimmed = path.trim();
  const normalized = trimmed.replaceAll('\\', '/');
  const segments = normalized.split('/');
  const fileName = segments.at(-1) || trimmed;
  const name = stripExtension(fileName) || fileName;
  if (isPrivateImportPath(trimmed)) return { name, detail: 'Opened file' };
  const parent = segments.length > 1 ? segments.at(-2) || '' : '';
  return { name, detail: parent };
}
