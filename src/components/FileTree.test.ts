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
