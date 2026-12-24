/**
 * Library state shared by the sidebar, Recent, the file tree and Quick Open:
 * pinned documents (kept natively), the tree sort preferences, and the
 * "reopen my last workspace" switch. The webview only ever sends paths the
 * native side already knows (a recent entry) or a workspace-relative path it
 * resolves itself; nothing here can pin or open an arbitrary file.
 */
import { invoke } from '@tauri-apps/api/core';
import { persistAppSetting, readAppSetting } from './app-settings';
import { isTauri } from './ipc';
import {
  DEFAULT_LIBRARY_PREFS,
  defaultDirectionFor,
  libraryPathKey,
  normalizeLibraryPrefs,
  type LibraryPrefs,
  type LibrarySort,
} from './library';
import type { WorkspaceInfo } from './types';

export interface PinnedEntry {
  path: string;
  /** False when the file is gone or unreachable right now; the pin is kept. */
  exists: boolean;
}

const PREFS_KEY = 'libraryPrefs';
const REOPEN_KEY = 'reopenWorkspace';

class LibraryState {
  pinned = $state<PinnedEntry[]>([]);
  prefs = $state<LibraryPrefs>({ ...DEFAULT_LIBRARY_PREFS });
  /** Reopen the last workspace when the app starts with nothing else to open. */
  reopenWorkspace = $state(true);
  /** Show every remembered recent file instead of the newest few. */
  showAllRecent = $state(false);
  loaded = $state(false);

  /** Read pins and preferences once the native store is available. */
  async load(): Promise<void> {
    try {
      const [pinned, prefs, reopen] = await Promise.all([
        isTauri ? invoke<PinnedEntry[]>('get_pinned_documents') : Promise.resolve<PinnedEntry[]>([]),
        readAppSetting<unknown>(PREFS_KEY),
        readAppSetting<unknown>(REOPEN_KEY),
      ]);
      this.pinned = Array.isArray(pinned) ? pinned : [];
      this.prefs = normalizeLibraryPrefs(prefs);
      this.reopenWorkspace = reopen !== false;
    } catch {
      // The library is optional; an unavailable store leaves the defaults.
    }
    this.loaded = true;
  }

  isPinned(path: string): boolean {
    const key = libraryPathKey(path);
    return this.pinned.some((pin) => libraryPathKey(pin.path) === key);
  }

  /** Pin or unpin a remembered (recent or pinned) document. Returns false when refused. */
  async setPinned(path: string, pinned: boolean): Promise<boolean> {
    if (!isTauri) return false;
    try {
      const next = await invoke<PinnedEntry[]>('set_document_pinned', { path, pinned });
      if (Array.isArray(next)) this.pinned = next;
      return Array.isArray(next);
    } catch {
      return false;
    }
  }

  /** Pin or unpin a Markdown file of the open workspace (resolved natively). */
  async setWorkspacePinned(workspace: WorkspaceInfo, relativePath: string, pinned: boolean): Promise<boolean> {
    if (!isTauri) return false;
    try {
      const next = await invoke<PinnedEntry[]>('pin_workspace_document', { workspaceId: workspace.id, relativePath, pinned });
      if (Array.isArray(next)) this.pinned = next;
      return Array.isArray(next);
    } catch {
      return false;
    }
  }

  setSort(sort: LibrarySort): void {
    this.setPrefs({ ...this.prefs, sort, direction: defaultDirectionFor(sort) });
  }

  toggleDirection(): void {
    this.setPrefs({ ...this.prefs, direction: this.prefs.direction === 'asc' ? 'desc' : 'asc' });
  }

  setFoldersFirst(foldersFirst: boolean): void {
    this.setPrefs({ ...this.prefs, foldersFirst });
  }

  setReopenWorkspace(enabled: boolean): void {
    this.reopenWorkspace = enabled;
    persistAppSetting(REOPEN_KEY, enabled);
  }

  private setPrefs(next: LibraryPrefs): void {
    this.prefs = next;
    persistAppSetting(PREFS_KEY, { ...next });
  }
}

export const library = new LibraryState();

/** Ask native code to reopen the remembered workspace; null when there is none to open. */
export function reopenLastWorkspace(maxDepth: number): Promise<WorkspaceInfo | null> {
  return invoke<WorkspaceInfo | null>('reopen_last_workspace', { maxDepth });
}
