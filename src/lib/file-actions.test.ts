import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ipc from './ipc';
import { FileActions, exportSummary, folderPaths, parentFolder, type FileActionsHost, type OpenFile } from './file-actions.svelte';
import type { FileNode, WorkspaceInfo } from './types';

vi.mock('./ipc', () => ({
  createWorkspaceFile: vi.fn(), duplicateWorkspaceFile: vi.fn(), listStorageLocations: vi.fn(),
  moveWorkspaceEntry: vi.fn(), moveWorkspaceEntries: vi.fn(), trashWorkspaceEntries: vi.fn(), revealWorkspaceEntry: vi.fn(), trashWorkspaceEntry: vi.fn(),
}));

const node = (relativePath: string, isDirectory = false, children: FileNode[] = []): FileNode => ({
  id: relativePath, name: relativePath.split('/').at(-1) ?? '', relativePath, isDirectory, children,
});
const root = node('', true, [node('a', true, [node('a/b', true), node('a/one.md')]), node('top.md')]);
const workspace = { id: 'w', displayPath: '/notes', root } as WorkspaceInfo;

function setup(files: OpenFile[] = [], open: WorkspaceInfo | null = workspace) {
  const host = {
    workspace: () => open, openFiles: () => files, settle: vi.fn(async () => undefined), notify: vi.fn(), rescan: vi.fn(async () => undefined),
    openRelative: vi.fn(async () => undefined), openUntitled: vi.fn(async () => undefined), followMove: vi.fn(async () => undefined),
    closeFile: vi.fn(async () => undefined), relocateRecent: vi.fn(), movePin: vi.fn(async () => undefined), exportDocument: vi.fn(async () => null), shareDocument: vi.fn(async () => null),
  } satisfies FileActionsHost;
  return { host, actions: new FileActions(host) };
}
const file = (path: string, dirty = false): OpenFile => ({ id: path, path, title: path, dirty });

describe('file actions', () => {
  beforeEach(() => vi.resetAllMocks());

  it('moves a folder, keeps its open documents open and reports the links', async () => {
    vi.mocked(ipc.moveWorkspaceEntry).mockResolvedValue({ relativePath: 'z', updated: ['top.md'], notUpdated: [] });
    const { host, actions } = setup([file('/notes/a/one.md'), file('/notes/ab.md'), file('/notes/top.md', true)]);
    actions.open({ kind: 'rename', node: root.children[0]! });
    expect(await actions.rename(root.children[0]!, 'z')).toBe(true);
    expect(ipc.moveWorkspaceEntry).toHaveBeenCalledWith('w', 'a', { newName: 'z' }, ['/notes/top.md']);
    expect(host.followMove.mock.calls).toEqual([['/notes/a/one.md', 'z/one.md']]);
    expect(host.notify).toHaveBeenLastCalledWith('Renamed to z; updated links in 1 document');
    expect(actions.dialog).toBeNull();
  });

  it('never trashes a document with unsaved changes and keeps the dialog open', async () => {
    const { host, actions } = setup([file('/notes/top.md', true)]);
    actions.open({ kind: 'trash', node: root.children[1]! });
    expect(await actions.trash(root.children[1]!)).toBe(false);
    expect(ipc.trashWorkspaceEntry).not.toHaveBeenCalled();
    expect(host.closeFile).not.toHaveBeenCalled();
    expect(actions.error).toContain('unsaved changes');
    expect(actions.dialog?.kind).toBe('trash');
  });

  it('says where a phone document went when it was deleted, and when it is gone for good', async () => {
    const { host, actions } = setup([], { ...workspace, library: true });
    vi.mocked(ipc.trashWorkspaceEntry).mockResolvedValue(undefined);
    const note = root.children[1]!;
    await actions.trash(note);
    expect(host.notify).toHaveBeenLastCalledWith(`Moved ${note.name} to Recently deleted`);
    await actions.trash({ ...note, relativePath: `Recently deleted/${note.name}` });
    expect(host.notify).toHaveBeenLastCalledWith(`Deleted ${note.name}`);
  });

  it('closes a trashed document only after the trash succeeded', async () => {
    const { host, actions } = setup([file('/notes/top.md')]);
    vi.mocked(ipc.trashWorkspaceEntry).mockRejectedValueOnce({ message: 'No trash here' });
    actions.open({ kind: 'trash', node: root.children[1]! });
    expect(await actions.trash(root.children[1]!)).toBe(false);
    expect(host.closeFile).not.toHaveBeenCalled();
    expect(await actions.trash(root.children[1]!)).toBe(true);
    expect(host.closeFile).toHaveBeenCalledWith('/notes/top.md');
    expect(host.relocateRecent).toHaveBeenCalledWith('/notes/top.md', null);
  });

  it('creates in the folder, or as an untitled document without one', async () => {
    vi.mocked(ipc.createWorkspaceFile).mockResolvedValue({ relativePath: 'a/n.md', updated: [], notUpdated: [] });
    const inside = setup();
    await inside.actions.create('n', 'a', '# N\n');
    expect(inside.host.openRelative).toHaveBeenCalledWith('a/n.md');
    const outside = setup([], null);
    await outside.actions.create('n', '', '# N\n');
    expect(outside.host.openUntitled).toHaveBeenCalledWith('# N\n');
  });

  it('keeps the export dialog open to list what was left out', async () => {
    const { host, actions } = setup();
    host.exportDocument.mockResolvedValue({ embedded: 2, skipped: ['x.png (missing)'] } as never);
    actions.open({ kind: 'export', format: 'textpack' });
    await actions.export('textpack', true);
    expect(actions.dialog).toMatchObject({ kind: 'export', result: { embedded: 2 } });
    expect(exportSummary({ embedded: 2, skipped: ['x'] })).toBe('Exported with 2 images; 1 image not included');
  });

  it('lists folders and parents', () => {
    expect(folderPaths(root)).toEqual(['a', 'a/b']);
    expect([parentFolder('a/b/c.md'), parentFolder('c.md')]).toEqual(['a/b', '']);
  });
});

describe('new documents on the phone', () => {
  beforeEach(() => vi.resetAllMocks());
  const phone = { id: 'w', displayPath: '/docs', library: true, root: node('', true, [node('Untitled.slate'), node('Trip.md'), node('Mine.slate')]) } as WorkspaceInfo;

  it('creates one at once under the next free name', async () => {
    vi.mocked(ipc.createWorkspaceFile).mockResolvedValue({ relativePath: 'Untitled 2.slate', updated: [], notUpdated: [] });
    const { host, actions } = setup([], phone);
    expect(await actions.createNow('', 'slate')).toBe('Untitled 2.slate');
    expect(ipc.createWorkspaceFile).toHaveBeenCalledWith('w', '', 'Untitled 2.slate', '');
    expect(host.openRelative).toHaveBeenCalledWith('Untitled 2.slate');
    expect(await setup([], null).actions.createNow('', 'slate')).toBe('');
  });

  it('names it after its title, and leaves names people chose alone', async () => {
    vi.mocked(ipc.moveWorkspaceEntry).mockResolvedValue({ relativePath: 'Trip 2.slate', updated: [], notUpdated: [] });
    const { host, actions } = setup([file('/docs/Untitled.slate'), file('/docs/Mine.slate')], phone);
    await actions.nameAfterText('/docs/Untitled.slate', '');
    await actions.nameAfterText('/docs/Mine.slate', '# Trip\n');
    expect(ipc.moveWorkspaceEntry).not.toHaveBeenCalled();
    await actions.nameAfterText('/docs/Untitled.slate', '# Trip\n\nText');
    expect(ipc.moveWorkspaceEntry).toHaveBeenCalledWith('w', 'Untitled.slate', { newName: 'Trip 2.slate' }, []);
    expect(host.followMove).toHaveBeenCalledWith('/docs/Untitled.slate', 'Trip 2.slate');
  });

  it('names a quick note on a computer too, but only one it made', async () => {
    vi.mocked(ipc.createWorkspaceFile).mockResolvedValue({ relativePath: 'Untitled.md', updated: [], notUpdated: [] });
    vi.mocked(ipc.moveWorkspaceEntry).mockResolvedValue({ relativePath: 'Milk.md', updated: [], notUpdated: [] });
    const folder = { id: 'w', displayPath: '/notes', root: node('', true, [node('Untitled.md')]) } as WorkspaceInfo;
    const other = setup([file('/notes/Untitled.md')], folder);
    await other.actions.nameAfterText('/notes/Untitled.md', 'Milk');
    expect(ipc.moveWorkspaceEntry).not.toHaveBeenCalled();
    await other.actions.createNow('', 'md');
    await other.actions.nameAfterText('/notes/Untitled.md', 'Milk');
    expect(ipc.moveWorkspaceEntry).toHaveBeenCalledOnce();
  });
});

describe('many documents at once', () => {
  beforeEach(() => vi.resetAllMocks());

  it('moves them, keeps open ones open and leaves unsaved text alone', async () => {
    vi.mocked(ipc.moveWorkspaceEntries).mockResolvedValue({ moved: [['a/one.md', 'z/one.md'], ['top.md', 'z/top.md']], updated: ['x.md'], notUpdated: [], failed: [] });
    const { host, actions } = setup([file('/notes/a/one.md'), file('/notes/top.md', true)]);
    expect(await actions.moveMany(['a/one.md', 'top.md'], 'z')).toBe('Moved 2 documents to z; updated links in 1 document');
    expect(ipc.moveWorkspaceEntries).toHaveBeenCalledWith('w', ['a/one.md', 'top.md'], 'z', ['/notes/top.md']);
    expect(host.followMove.mock.calls).toEqual([['/notes/a/one.md', 'z/one.md'], ['/notes/top.md', 'z/top.md']]);
    expect(host.rescan).toHaveBeenCalledOnce();
  });

  it('refuses to delete a document with unsaved changes, and reports what stayed', async () => {
    const { actions } = setup([file('/notes/top.md', true)]);
    await expect(actions.trashMany(['a/one.md', 'top.md'])).rejects.toThrow('unsaved changes');
    expect(ipc.trashWorkspaceEntries).not.toHaveBeenCalled();
    vi.mocked(ipc.trashWorkspaceEntries).mockResolvedValue({ moved: [['a/one.md', '']], updated: [], notUpdated: [], failed: [['b.md', 'In use']] });
    const { host, actions: next } = setup([file('/notes/a/one.md')]);
    await expect(next.trashMany(['a/one.md', 'b.md'])).rejects.toThrow('1 document could not be deleted. In use');
    expect(host.closeFile).toHaveBeenCalledWith('/notes/a/one.md');
  });
});
