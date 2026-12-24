import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import FileTree from './FileTree.svelte';
import type { FileNode } from '../lib/types';
import { defined } from '../test-support';

const file = (id: string, name: string): FileNode => ({ id, name, relativePath: name, isDirectory: false, children: [] });
const tree: FileNode = {
  id: 'root',
  name: 'Notes',
  relativePath: '',
  isDirectory: true,
  children: [
    { id: 'docs', name: 'docs', relativePath: 'docs', isDirectory: true, children: [file('guide', 'guide.md')] },
    file('readme', 'readme.md'),
    file('todo', 'todo.md'),
  ],
};

describe('FileTree WAI-ARIA tree', () => {
  it('exposes tree semantics with a single roving tab stop', () => {
    render(FileTree, { props: { node: tree } });
    expect(screen.getByRole('tree', { name: 'Workspace files' })).toBeTruthy();
    const items = screen.getAllByRole('treeitem');
    expect(items.filter((item) => item.getAttribute('tabindex') === '0')).toHaveLength(1);
    const rootItem = defined(items[0], 'root tree item');
    expect(rootItem.getAttribute('aria-expanded')).toBe('true');
    expect(rootItem.getAttribute('aria-level')).toBe('1');
    const guide = items.find((item) => item.dataset.nodeName === 'guide.md')!;
    expect(guide.getAttribute('aria-level')).toBe('3');
    expect(guide.getAttribute('aria-selected')).toBe('false');
  });

  it('moves focus with arrows, Home and End and collapses with ArrowLeft', async () => {
    render(FileTree, { props: { node: tree } });
    const root = defined(screen.getAllByRole('treeitem')[0], 'root tree item');
    root.focus();
    await fireEvent.keyDown(root, { key: 'ArrowDown' });
    expect((document.activeElement as HTMLElement).dataset.nodeName).toBe('docs');
    await fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect((document.activeElement as HTMLElement).dataset.nodeName).toBe('todo.md');
    await fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect((document.activeElement as HTMLElement).dataset.nodeName).toBe('Notes');

    const docs = screen.getAllByRole('treeitem').find((item) => item.dataset.nodeName === 'docs')!;
    docs.focus();
    await fireEvent.keyDown(docs, { key: 'ArrowLeft' });
    expect(docs.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('guide.md')).toBeNull();
    await fireEvent.keyDown(docs, { key: 'ArrowRight' });
    expect(docs.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('guide.md')).toBeTruthy();
  });

  it('marks the opened file as selected and reports it', async () => {
    const onOpen = vi.fn();
    render(FileTree, { props: { node: tree, onOpen } });
    const readme = screen.getAllByRole('treeitem').find((item) => item.dataset.nodeName === 'readme.md')!;
    await fireEvent.click(readme);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'readme' }));
    expect(readme.getAttribute('aria-selected')).toBe('true');
  });
});

describe('FileTree desktop rows', () => {
  it('shows a chevron icon on folders and no per-file icon or text glyph', () => {
    const { container } = render(FileTree, { props: { node: tree } });
    const rows = [...container.querySelectorAll('.tree-row')];
    const folders = rows.filter((row) => row.classList.contains('folder'));
    const files = rows.filter((row) => row.classList.contains('file'));
    expect(folders.length).toBeGreaterThan(0);
    expect(folders.every((row) => row.querySelector('.chevron svg.icon') && !row.querySelector('.file-icon'))).toBe(true);
    expect(files.every((row) => !row.querySelector('.file-icon, svg'))).toBe(true);
    expect(container.textContent).not.toMatch(/[◈⌄›]/);
  });
});


describe('FileTree pinning', () => {
  it('puts the star beside the row, not inside it, and never in the tab order', async () => {
    const onTogglePin = vi.fn();
    const { container } = render(FileTree, { props: { node: tree, onTogglePin, isPinned: (node: FileNode) => node.id === 'todo' } });
    const star = container.querySelector('.tree-row[data-node-name="todo.md"] .pin-toggle');
    expect(star?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.tree-row.file button, .tree-row.file [role="button"]')).toBeNull();
    expect(screen.getByRole('treeitem', { name: 'Open todo.md, pinned' })).toBeTruthy();
    await fireEvent.click(star!);
    expect(onTogglePin).toHaveBeenCalledWith(expect.objectContaining({ id: 'todo' }));
  });

  it('toggles the focused file with Alt+P and ignores folders', async () => {
    const onTogglePin = vi.fn();
    render(FileTree, { props: { node: tree, onTogglePin } });
    const readme = screen.getAllByRole('treeitem').find((item) => item.dataset.nodeName === 'readme.md')!;
    readme.focus();
    await fireEvent.keyDown(readme, { key: 'p', altKey: true });
    expect(onTogglePin).toHaveBeenCalledWith(expect.objectContaining({ id: 'readme' }));
    onTogglePin.mockClear();
    const folder = screen.getAllByRole('treeitem').find((item) => item.dataset.nodeName === 'docs')!;
    await fireEvent.keyDown(folder, { key: 'p', altKey: true });
    expect(onTogglePin).not.toHaveBeenCalled();
  });

  it('shows no star at all when pinning is not offered', () => {
    const { container } = render(FileTree, { props: { node: tree } });
    expect(container.querySelector('.pin-toggle')).toBeNull();
  });
});
