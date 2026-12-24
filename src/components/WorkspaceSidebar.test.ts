import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import { library } from '../lib/library.svelte';
import type { WorkspaceInfo } from '../lib/types';
import WorkspaceSidebar from './WorkspaceSidebar.svelte';

const workspace = {
  id: 'ws',
  name: 'notes',
  displayPath: '/notes',
  root: { id: 'root', name: 'notes', relativePath: '', isDirectory: true, children: [{ id: 'a', name: 'a.md', relativePath: 'a.md', isDirectory: false, children: [] }] },
  indexedFiles: 1,
  indexing: false,
  scanDepth: 3,
  truncated: false,
  warnings: [],
} as unknown as WorkspaceInfo;

const props = (extra: Record<string, unknown> = {}) => ({
  workspace: null as WorkspaceInfo | null,
  scanDepth: 3,
  onPanelChange: vi.fn(),
  onTablistKeydown: vi.fn(),
  onCollapse: vi.fn(),
  onDepthChange: vi.fn(),
  onRefresh: vi.fn(),
  onOpenTreeNode: vi.fn(),
  onOpenFolder: vi.fn(),
  onSearch: vi.fn(),
  onOpenSearchResult: vi.fn(),
  onOpenRecent: vi.fn(),
  onRemoveRecent: vi.fn(),
  onClearRecent: vi.fn(),
  ...extra,
});

describe('WorkspaceSidebar (desktop)', () => {
  afterEach(() => { layout.kind = 'regular'; });

  it('draws SVG icons instead of text glyphs and keeps every control reachable by name', async () => {
    const p = props({ workspace });
    const { container } = render(WorkspaceSidebar, { props: p });
    expect(container.querySelector('.collapse-glyph, .workspace-refresh-glyph')).toBeNull();
    expect(screen.getByRole('button', { name: 'Collapse left sidebar' }).querySelector('svg.icon')).toBeTruthy();
    const refresh = screen.getByRole('button', { name: 'Refresh workspace' });
    expect(refresh.querySelector('svg.icon')).toBeTruthy();
    await fireEvent.click(refresh);
    expect(p.onRefresh).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Decrease scan depth' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Increase scan depth' })).toBeTruthy();
  });

  it('shows no dead refresh button while no workspace is open', () => {
    render(WorkspaceSidebar, { props: props({ recentDocuments: ['/docs/one.md'] }) });
    expect(screen.queryByRole('button', { name: 'Refresh workspace' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Clear recent Markdown file history' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Recent Markdown files' })).toBeTruthy();
  });

  it('lists recent files once, under one heading, with an icon and a remove control', () => {
    const { container } = render(WorkspaceSidebar, { props: props({ recentDocuments: ['/docs/one.md', '/docs/two.md'] }) });
    expect(container.querySelector('.recent-sidebar-title')).toBeNull();
    expect(container.querySelectorAll('.recent-sidebar-icon svg.icon')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Remove one.md from recent files' })).toBeTruthy();
  });
});

describe('WorkspaceSidebar library features', () => {
  afterEach(() => { layout.kind = 'regular'; library.pinned = []; library.showAllRecent = false; });

  it('shows a Pinned group above Recent, dims a stale pin and lets it be removed', async () => {
    library.pinned = [{ path: '/docs/pinned.md', exists: true }, { path: '/docs/gone.md', exists: false }];
    const p = props({ recentDocuments: ['/docs/pinned.md', '/docs/other.md'] });
    render(WorkspaceSidebar, { props: p });
    const pinned = screen.getByRole('group', { name: 'Pinned Markdown files' });
    expect(pinned.textContent).toContain('pinned.md');
    expect(pinned.textContent).toContain('File not found');
    expect((screen.getByRole('button', { name: /^gone\.md/ }) as HTMLButtonElement).disabled).toBe(true);
    // A pinned file is listed once: it leaves the Recent group.
    const recent = screen.getByRole('group', { name: 'Recent Markdown files' });
    expect(recent.textContent).toContain('other.md');
    expect(recent.textContent).not.toContain('pinned.md');
    expect(screen.getByRole('button', { name: 'Unpin pinned.md' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Pin other.md' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Remove gone.md from pinned files' })).toBeTruthy();
  });

  it('shows the newest eight recents and reveals the rest on request', async () => {
    const recents = Array.from({ length: 12 }, (_, index) => `/docs/file-${index}.md`);
    render(WorkspaceSidebar, { props: props({ recentDocuments: recents }) });
    expect(screen.getAllByRole('button', { name: /^Remove file-/ })).toHaveLength(8);
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }));
    expect(screen.getAllByRole('button', { name: /^Remove file-/ })).toHaveLength(12);
    expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('offers the tree sort menu as radios and a checkbox, and re-sorts by name direction', async () => {
    const two = { ...workspace, root: { ...workspace.root, children: [
      { id: 'b', name: 'b.md', relativePath: 'b.md', isDirectory: false, children: [] },
      { id: 'a', name: 'a.md', relativePath: 'a.md', isDirectory: false, children: [] },
    ] } } as WorkspaceInfo;
    render(WorkspaceSidebar, { props: props({ workspace: two }) });
    const names = () => screen.getAllByRole('treeitem').map((item) => (item as HTMLElement).dataset.nodeName);
    expect(names().slice(1)).toEqual(['a.md', 'b.md']);
    await fireEvent.click(screen.getByRole('button', { name: /^Sort files/ }));
    expect(screen.getByRole('menuitemradio', { name: 'Name' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemcheckbox', { name: 'Folders first' }).getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(screen.getByRole('menuitemradio', { name: 'Z to A' }));
    expect(names().slice(1)).toEqual(['b.md', 'a.md']);
    library.prefs = { sort: 'name', direction: 'asc', foldersFirst: true };
  });
});
