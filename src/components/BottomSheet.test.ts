import { fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import BottomSheet from './BottomSheet.svelte';

function renderSheet(onClose = vi.fn()) {
  const children = createRawSnippet(() => ({ render: () => '<button type="button">Action</button>' }));
  render(BottomSheet, {
    props: { id: 'sheet-test', title: 'Document actions', onClose, children },
    context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]),
  });
  return onClose;
}

describe('BottomSheet', () => {
  it('is a labelled modal dialog with its content', () => {
    renderSheet();
    const dialog = screen.getByRole('dialog', { name: 'Document actions' });
    expect(dialog.classList.contains('bottom-sheet')).toBe(true);
    expect(screen.getByRole('button', { name: 'Action' })).toBeTruthy();
  });

  it('closes through its visible close button', async () => {
    const onClose = renderSheet();
    await fireEvent.click(screen.getByRole('button', { name: 'Close Document actions' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
