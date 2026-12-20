import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import Dialog from './Dialog.svelte';

function body() {
  return createRawSnippet(() => ({
    render: () => '<div><button type="button" data-autofocus>Primary</button><button type="button">Other</button></div>',
  }));
}

function renderDialog(props: Record<string, unknown> = {}, stack = new DialogStack()) {
  const result = render(Dialog, {
    props: { id: 'test-dialog', label: 'Test dialog', children: body(), ...props },
    context: new Map([[DIALOG_STACK_CONTEXT, stack]]),
  });
  return { ...result, stack };
}

describe('Dialog', () => {
  it('renders a modal <dialog> with the requested role and name, and focuses the primary control', async () => {
    renderDialog({ role: 'alertdialog' });
    const dialog = screen.getByRole('alertdialog', { name: 'Test dialog' });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.hasAttribute('open')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primary' })));
  });

  it('registers on the provided stack while mounted and releases on unmount', () => {
    const { unmount, stack } = renderDialog({ id: 'stack-dialog' });
    expect(stack.has('stack-dialog')).toBe(true);
    expect(stack.hasNative).toBe(true);
    unmount();
    expect(stack.has('stack-dialog')).toBe(false);
  });

  it('cancel requests a close of the top dialog instead of closing natively', async () => {
    const onClose = vi.fn();
    renderDialog({ id: 'cancel-dialog', onClose });
    const dialog = screen.getByRole('dialog', { name: 'Test dialog' });
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not close a non-dismissible dialog from cancel or a backdrop click', async () => {
    const onClose = vi.fn();
    renderDialog({ id: 'mandatory-dialog', onClose, dismissible: false });
    const dialog = screen.getByRole('dialog', { name: 'Test dialog' });
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fireEvent.pointerDown(dialog, { clientX: -5, clientY: -5 });
    await fireEvent.click(dialog, { clientX: -5, clientY: -5 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on a backdrop press-and-release but not on clicks inside the panel', async () => {
    const onClose = vi.fn();
    renderDialog({ id: 'backdrop-dialog', onClose });
    const dialog = screen.getByRole('dialog', { name: 'Test dialog' });
    await fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    expect(onClose).not.toHaveBeenCalled();
    // A drag that starts inside and ends on the backdrop is not a dismissal.
    await fireEvent.pointerDown(screen.getByRole('button', { name: 'Other' }));
    await fireEvent.click(dialog, { clientX: -5, clientY: -5 });
    expect(onClose).not.toHaveBeenCalled();
    await fireEvent.pointerDown(dialog, { clientX: -5, clientY: -5 });
    await fireEvent.click(dialog, { clientX: -5, clientY: -5 });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('restores focus to the control that opened it', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.append(opener);
    opener.focus();
    const { unmount } = renderDialog({ id: 'focus-dialog' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primary' })));
    unmount();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });

  it('puts a dialog back when the platform closes it behind the owner', async () => {
    renderDialog({ id: 'reopen-dialog' });
    const dialog = screen.getByRole('dialog', { name: 'Test dialog' }) as HTMLDialogElement;
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    expect(dialog.hasAttribute('open')).toBe(true);
  });
});
