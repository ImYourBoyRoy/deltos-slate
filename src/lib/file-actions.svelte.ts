/**
 * Creating, renaming, moving, duplicating and deleting workspace files, and
 * exporting the open document.
 *
 * This owns the dialog that is open and the order of operations; Rust checks
 * every path and does the work. The dialogs themselves load on first use
 * (FileDialogs.svelte).
 */
import {
  createWorkspaceFile,
  createWorkspaceFolder,
  duplicateWorkspaceFile,
  listStorageLocations,
  moveWorkspaceEntries,
  moveWorkspaceEntry,
  revealWorkspaceEntry,
  trashWorkspaceEntries,
  trashWorkspaceEntry,
} from './ipc';
import { freeName, nameFromText } from './app-utils';
import { invokeErrorMessage } from './invoke-error';
import { libraryPathKey, RECENTLY_DELETED, workspaceFilePath } from './library';
import type { BundleReport, FileChange, FileNode, StorageLocation, WorkspaceInfo } from './types';

export type ExportFormat = 'slate' | 'textpack' | 'html';
/** Sharing also offers the plain text, which exporting calls "Save as". */
export type ShareFormat = 'slate' | 'md' | 'html';

export { RECENTLY_DELETED };

/** True when deleting this entry of the phone's documents is final. */
export function isDeletedEntry(relativePath: string): boolean {
  return relativePath === RECENTLY_DELETED || relativePath.startsWith(`${RECENTLY_DELETED}/`);
}

export type FileDialog =
  | { kind: 'new'; folder: string }
  | { kind: 'rename'; node: FileNode }
  | { kind: 'move'; node: FileNode }
  | { kind: 'trash'; node: FileNode }
  | { kind: 'export'; format: ExportFormat; result?: BundleReport }
  | { kind: 'share' }
  | { kind: 'cloud'; locations: StorageLocation[] };

export interface OpenFile {
  id: string;
  path: string;
  title: string;
  dirty: boolean;
}

/** What the shell provides. */
export interface FileActionsHost {
  workspace(): WorkspaceInfo | null;
  openFiles(): OpenFile[];
  /** Save what can be saved on its own, before files move or go. */
  settle(): Promise<void>;
  notify(message: string): void;
  rescan(): Promise<void>;
  openRelative(relativePath: string): Promise<void>;
  openUntitled(source: string): Promise<void>;
  /** The file behind an open tab is now at `relativePath`. */
  followMove(id: string, relativePath: string): Promise<void>;
  closeFile(id: string): Promise<void>;
  /** Keep Recent in step: the entry at `from` is now at `to`, or gone (null). */
  relocateRecent(from: string, to: string | null): void;
  /** Keep a pin on a file that moved. */
  movePin(from: string, relativePath: string): Promise<void>;
  /** Null when the person cancelled the save dialog. */
  exportDocument(format: ExportFormat, includeRemote: boolean): Promise<BundleReport | null>;
  /** Opens the system share sheet with the document. */
  shareDocument(format: ShareFormat, includeRemote: boolean): Promise<BundleReport | null>;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** "Updated links in 3 documents; 1 could not be updated". */
export function linkSummary(change: FileChange): string {
  const parts: string[] = [];
  if (change.updated.length) parts.push(`updated links in ${plural(change.updated.length, 'document')}`);
  if (change.notUpdated.length) parts.push(`links not updated in ${change.notUpdated.join(', ')}`);
  return parts.length ? `; ${parts.join('; ')}` : '';
}

export function exportSummary(report: BundleReport): string {
  const embedded = report.embedded ? ` with ${plural(report.embedded, 'image')}` : '';
  const skipped = report.skipped.length ? `; ${plural(report.skipped.length, 'image')} not included` : '';
  return `Exported${embedded}${skipped}`;
}

export function parentFolder(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  return slash < 0 ? '' : relativePath.slice(0, slash);
}

/** Every folder of the tree, for the folder fields. */
export function folderPaths(root: FileNode): string[] {
  const found: string[] = [];
  const visit = (node: FileNode) => {
    for (const child of node.children) {
      if (!child.isDirectory) continue;
      found.push(child.relativePath);
      visit(child);
    }
  };
  visit(root);
  return found;
}

/** Every document of the tree. */
function filesIn(root: FileNode): FileNode[] {
  return root.children.flatMap((child) => (child.isDirectory ? filesIn(child) : [child]));
}

function findFolder(root: FileNode, relativePath: string): FileNode | undefined {
  if (!relativePath) return root;
  for (const child of root.children) {
    if (!child.isDirectory) continue;
    if (child.relativePath === relativePath) return child;
    const found = findFolder(child, relativePath);
    if (found) return found;
  }
  return undefined;
}

/** The names in one folder without their extension: "Trip.md" and "Trip.slate" are one name to a reader. */
function namesIn(folder: FileNode): string[] {
  return folder.children.map((child) => (child.isDirectory ? child.name : child.name.replace(/\.[^.]+$/u, '')));
}

export class FileActions {
  dialog = $state.raw<FileDialog | null>(null);
  menu = $state.raw<{ node: FileNode; x: number; y: number } | null>(null);
  busy = $state(false);
  error = $state('');
  readonly #host: FileActionsHost;
  /** Notes made with one tap, which take the name of their first line later. */
  readonly #unnamed = new Set<string>();

  constructor(host: FileActionsHost) {
    this.#host = host;
  }

  open(dialog: FileDialog): void {
    if (this.busy) return;
    this.menu = null;
    this.error = '';
    this.dialog = dialog;
  }

  close(): void {
    if (this.busy) return;
    this.dialog = null;
    this.error = '';
  }

  async openCloud(): Promise<void> {
    try {
      this.open({ kind: 'cloud', locations: await listStorageLocations() });
    } catch (error) {
      this.#host.notify(invokeErrorMessage(error));
    }
  }

  /** Open tabs whose file is `node` or lies inside it. */
  #openUnder(node: FileNode): OpenFile[] {
    const workspace = this.#host.workspace();
    if (!workspace) return [];
    const key = libraryPathKey(workspaceFilePath(workspace.displayPath, node.relativePath));
    return this.#host.openFiles().filter((file) => {
      const path = libraryPathKey(file.path);
      return path === key || (node.isDirectory && (path.startsWith(`${key}/`) || path.startsWith(`${key}\\`)));
    });
  }

  /** Run one change; a failure stays in the dialog (or the status line). */
  async #run(work: (workspace: WorkspaceInfo) => Promise<string>): Promise<boolean> {
    const workspace = this.#host.workspace();
    if (!workspace || this.busy) return false;
    this.busy = true;
    this.error = '';
    try {
      const message = await work(workspace);
      this.dialog = null;
      await this.#host.rescan();
      this.#host.notify(message);
      return true;
    } catch (error) {
      const message = invokeErrorMessage(error);
      if (this.dialog) this.error = message;
      else this.#host.notify(message);
      return false;
    } finally {
      this.busy = false;
    }
  }

  async create(name: string, folder: string, source: string): Promise<void> {
    if (!this.#host.workspace()) {
      this.dialog = null;
      await this.#host.openUntitled(source);
      return;
    }
    let created = '';
    const done = await this.#run(async (workspace) => {
      created = (await createWorkspaceFile(workspace.id, folder, name, source)).relativePath;
      return `Created ${created}`;
    });
    if (done) await this.#host.openRelative(created);
  }

  /** One tap: a document with the next free name, saved from the first word on. Returns its path. */
  async createNow(source: string, extension: string, folder = ''): Promise<string> {
    const workspace = this.#host.workspace();
    if (!workspace || this.busy) return '';
    this.busy = true;
    try {
      const taken = findFolder(workspace.root, folder);
      const name = `${freeName('Untitled', taken ? namesIn(taken) : [])}.${extension}`;
      const { relativePath } = await createWorkspaceFile(workspace.id, folder, name, source);
      this.#unnamed.add(relativePath);
      await this.#host.rescan();
      await this.#host.openRelative(relativePath);
      return relativePath;
    } catch (error) {
      this.#host.notify(invokeErrorMessage(error));
      return '';
    } finally {
      this.busy = false;
    }
  }

  /**
   * A document made with `createNow` takes the name of its title once there is
   * one. Files the person named themselves are never renamed.
   */
  async nameAfterText(id: string, source: string): Promise<void> {
    const workspace = this.#host.workspace();
    if (!workspace || this.busy) return;
    const open = this.#host.openFiles().find((file) => file.id === id);
    const node = open && filesIn(workspace.root).find((entry) => libraryPathKey(workspaceFilePath(workspace.displayPath, entry.relativePath)) === libraryPathKey(open.path));
    if (!open || open.dirty || !node || (!workspace.library && !this.#unnamed.has(node.relativePath)) || !/^Untitled( \d+)?\.[a-z]+$/u.test(node.name)) return;
    const wanted = nameFromText(source);
    if (!wanted || /^untitled$/iu.test(wanted)) return;
    const folder = findFolder(workspace.root, parentFolder(node.relativePath));
    const extension = node.name.slice(node.name.lastIndexOf('.'));
    await this.#relocate(node, { newName: `${freeName(wanted, namesIn(folder ?? workspace.root))}${extension}` }, '');
  }

  duplicate(node: FileNode): Promise<boolean> {
    this.menu = null;
    return this.#run(async (workspace) => {
      const { relativePath } = await duplicateWorkspaceFile(workspace.id, node.relativePath);
      return `Created ${relativePath}`;
    });
  }

  rename(node: FileNode, name: string): Promise<boolean> {
    return this.#relocate(node, { newName: name }, 'Renamed to');
  }

  /** True for the phone's "Recently deleted" folder and what is in it. */
  isDeleted(node: FileNode): boolean {
    return Boolean(this.#host.workspace()?.library) && isDeletedEntry(node.relativePath);
  }

  /** Put a deleted document back at the top of the phone's documents. */
  restore(node: FileNode): Promise<boolean> {
    this.menu = null;
    return this.#relocate(node, { newFolder: '' }, 'Restored');
  }

  move(node: FileNode, folder: string): Promise<boolean> {
    return this.#relocate(node, { newFolder: folder }, 'Moved to');
  }

  #relocate(node: FileNode, target: { newName?: string; newFolder?: string }, verb: string): Promise<boolean> {
    return this.#run(async (workspace) => {
      await this.#host.settle();
      const affected = this.#openUnder(node);
      const unsaved = this.#host.openFiles().filter((file) => file.dirty).map((file) => file.id);
      const change = await moveWorkspaceEntry(workspace.id, node.relativePath, target, unsaved);
      const base = workspaceFilePath(workspace.displayPath, node.relativePath);
      this.#host.relocateRecent(base, workspaceFilePath(workspace.displayPath, change.relativePath));
      for (const file of affected) {
        const rest = file.path.slice(base.length).replaceAll('\\', '/');
        await this.#host.followMove(file.id, `${change.relativePath}${rest}`);
      }
      if (!node.isDirectory) await this.#host.movePin(base, change.relativePath);
      return verb ? `${verb} ${change.relativePath}${linkSummary(change)}` : '';
    });
  }

  trash(node: FileNode): Promise<boolean> {
    return this.#run(async (workspace) => {
      await this.#host.settle();
      const affected = this.#openUnder(node);
      const unsaved = affected.find((file) => file.dirty);
      if (unsaved) throw new Error(`Save or close “${unsaved.title}” first. It has unsaved changes.`);
      await trashWorkspaceEntry(workspace.id, node.relativePath);
      for (const file of affected) await this.#host.closeFile(file.id);
      this.#host.relocateRecent(workspaceFilePath(workspace.displayPath, node.relativePath), null);
      if (!workspace.library) return `Moved ${node.name} to the trash`;
      return isDeletedEntry(node.relativePath) ? `Deleted ${node.name}` : `Moved ${node.name} to ${RECENTLY_DELETED}`;
    });
  }

  /** Tabs, recents and pins of entries that moved (an empty new path means it was deleted). */
  async #follow(workspace: WorkspaceInfo, moved: readonly [string, string][]): Promise<void> {
    const at = (relativePath: string) => workspaceFilePath(workspace.displayPath, relativePath);
    const tabs = this.#host.openFiles().map((file) => ({ file, key: libraryPathKey(file.path) }));
    for (const [from, to] of moved) {
      const key = libraryPathKey(at(from));
      for (const { file, key: path } of tabs) {
        if (path !== key && !path.startsWith(`${key}/`)) continue;
        const rest = file.path.slice(at(from).length).replaceAll('\\', '/');
        if (to) await this.#host.followMove(file.id, `${to}${rest}`);
        else await this.#host.closeFile(file.id);
      }
      this.#host.relocateRecent(at(from), to ? at(to) : null);
      if (to) await this.#host.movePin(at(from), to);
    }
  }

  /** Move many entries into one folder. Throws the reason when nothing could be moved. */
  async moveMany(paths: string[], folder: string): Promise<string> {
    const workspace = this.#host.workspace();
    if (!workspace) return '';
    await this.#host.settle();
    const unsaved = this.#host.openFiles().filter((file) => file.dirty).map((file) => file.id);
    const change = await moveWorkspaceEntries(workspace.id, paths, folder, unsaved);
    await this.#follow(workspace, change.moved);
    if (change.moved.length) await this.#host.rescan();
    if (!change.moved.length) return 'Already there';
    return `Moved ${plural(change.moved.length, 'document')} to ${folder || (workspace.library ? 'My documents' : workspace.name)}${linkSummary({ relativePath: folder, updated: change.updated, notUpdated: change.notUpdated })}`;
  }

  async trashMany(paths: string[]): Promise<string> {
    const workspace = this.#host.workspace();
    if (!workspace) return '';
    await this.#host.settle();
    const chosen = new Set(paths.map((path) => libraryPathKey(workspaceFilePath(workspace.displayPath, path))));
    const unsaved = this.#host.openFiles().find((file) => file.dirty && chosen.has(libraryPathKey(file.path)));
    if (unsaved) throw new Error(`Save or close “${unsaved.title}” first. It has unsaved changes.`);
    const change = await trashWorkspaceEntries(workspace.id, paths);
    await this.#follow(workspace, change.moved);
    await this.#host.rescan();
    const [failed] = change.failed;
    if (failed) throw new Error(`${plural(change.failed.length, 'document')} could not be deleted. ${failed[1]}`);
    return `Deleted ${plural(change.moved.length, 'document')}`;
  }

  async createFolder(folder: string): Promise<string> {
    const workspace = this.#host.workspace();
    return workspace ? createWorkspaceFolder(workspace.id, folder) : '';
  }

  async reveal(node: FileNode): Promise<void> {
    this.menu = null;
    const workspace = this.#host.workspace();
    if (!workspace) return;
    try {
      await revealWorkspaceEntry(workspace.id, node.relativePath);
    } catch (error) {
      this.#host.notify(invokeErrorMessage(error));
    }
  }

  async share(format: ShareFormat, includeRemote: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      const report = await this.#host.shareDocument(format, includeRemote);
      this.dialog = null;
      if (report?.skipped.length) this.#host.notify(`${plural(report.skipped.length, 'image')} could not be included`);
    } catch (error) {
      this.error = invokeErrorMessage(error);
    } finally {
      this.busy = false;
    }
  }

  async export(format: ExportFormat, includeRemote: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      const report = await this.#host.exportDocument(format, includeRemote);
      if (!report) return;
      this.#host.notify(exportSummary(report));
      // Missing images matter in a file meant to stand alone: list them.
      this.dialog = report.skipped.length ? { kind: 'export', format, result: report } : null;
    } catch (error) {
      this.error = invokeErrorMessage(error);
    } finally {
      this.busy = false;
    }
  }
}
