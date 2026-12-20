import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import DocumentSwitcherSheet from './DocumentSwitcherSheet.svelte';

const tabs = [
  { id: 'a', title: 'Alpha', dirty: false },
  { id: 'b', title: 'Beta', dirty: true },
  { id: 'c', title: 'Gamma', dirty: false },
];

function mount(extra: Record<string, unknown> = {}) {
  const handlers = { onSelect: vi.fn(), onCloseDocument: vi.fn(), onNew: vi.fn(), onOpenFile: vi.fn(), onClose: vi.fn() };
  render(DocumentSwitcherSheet, {
    props: { tabs, activeId: 'b', ...handlers, ...extra },
    context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]),
  });
  return handlers;
}

describe('DocumentSwitcherSheet', () => {
  it('lists every open document, marks the current one and flags unsaved changes', () => {
    mount();
    expect(screen.getByRole('dialog', { name: 'Open documents' })).toBeTruthy();
    const current = screen.getByRole('button', { name: 'Beta (unsaved changes), current document' });
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Alpha' }).getAttribute('aria-current')).toBeNull();
  });

  it('switches to another document and dismisses itself', async () => {
    const handlers = mount();
    await fireEvent.click(screen.getByRole('button', { name: 'Gamma' }));
    expect(handlers.onSelect).toHaveBeenCalledWith('c');
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it('does not re-select the current document', async () => {
    const handlers = mount();
    await fireEvent.click(screen.getByRole('button', { name: /^Beta/ }));
    expect(handlers.onSelect).not.toHaveBeenCalled();
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it('closes a document without leaving the sheet', async () => {
    const handlers = mount();
    await fireEvent.click(screen.getByRole('button', { name: 'Close Alpha' }));
    expect(handlers.onCloseDocument).toHaveBeenCalledWith('a');
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('offers to open another file or create a document', async () => {
    const handlers = mount();
    await fireEvent.click(screen.getByRole('button', { name: 'Open another file' }));
    await fireEvent.click(screen.getByRole('button', { name: 'New document' }));
    expect(handlers.onOpenFile).toHaveBeenCalledTimes(1);
    expect(handlers.onNew).toHaveBeenCalledTimes(1);
  });

  it('dismisses itself when the last document goes away', () => {
    const handlers = mount({ tabs: [] });
    expect(handlers.onClose).toHaveBeenCalled();
  });
});
