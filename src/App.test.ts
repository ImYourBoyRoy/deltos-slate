import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import App from './App.svelte';

describe('Deltos Slate shell interactions', () => {
  it.each([
    ['ContextMenu', false],
    ['F10', true],
  ])('opens the context menu from %s and restores focus', async (key, shiftKey) => {
    render(App);

    const settings = screen.getByRole('button', { name: 'Open settings' });
    settings.focus();

    await fireEvent.keyDown(settings, { key, shiftKey });
    const menu = await screen.findByRole('menu', { name: 'Deltos Slate actions' });
    expect(screen.getByRole('menuitem', { name: 'Open file' })).toBeTruthy();

    await fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Deltos Slate actions' })).toBeNull());
    expect(document.activeElement).toBe(settings);
  });

  it('leaves the context menu open when Escape only cancels an IME composition', async () => {
    render(App);
    const settings = screen.getByRole('button', { name: 'Open settings' });
    settings.focus();

    await fireEvent.keyDown(settings, { key: 'ContextMenu' });
    await screen.findByRole('menu', { name: 'Deltos Slate actions' });

    await fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true });
    expect(screen.getByRole('menu', { name: 'Deltos Slate actions' })).toBeTruthy();

    await fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Deltos Slate actions' })).toBeNull());
  });

  it('returns focus to the opener after closing the empty-state context menu', async () => {
    render(App);

    const settings = screen.getByRole('button', { name: 'Open settings' });
    settings.focus();

    await fireEvent.contextMenu(document.body, { clientX: 12, clientY: 12 });
    const menu = await screen.findByRole('menu', { name: 'Deltos Slate actions' });
    expect(screen.getByRole('menuitem', { name: 'Open file' })).toBeTruthy();

    await fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: 'Deltos Slate actions' })).toBeNull());
    expect(document.activeElement).toBe(settings);
  });
});

describe('Deltos Slate dialogs and commands', () => {
  it('opens Settings in a native modal dialog and returns focus to the opener on Escape', async () => {
    render(App);
    const trigger = screen.getByRole('button', { name: 'Open settings' });
    trigger.focus();

    await fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Settings' });
    expect(dialog.tagName).toBe('DIALOG');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close settings' })));

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('opens the command palette from the shared shortcut and lists the registered commands', async () => {
    render(App);
    const trigger = screen.getByRole('button', { name: 'Open settings' });
    trigger.focus();

    await fireEvent.keyDown(trigger, { key: 'P', ctrlKey: true, shiftKey: true });
    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    expect(palette).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.id).toBe('palette-input'));
    for (const title of ['New Document', 'Open File', 'Settings']) {
      expect(screen.getByRole('option', { name: new RegExp(`^${title}`) })).toBeTruthy();
    }
    // Nothing is open, so nothing that needs a document is offered.
    expect(screen.queryByRole('option', { name: /^(Save|Find)/ })).toBeNull();

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('keeps global shortcuts inert while a modal dialog is open', async () => {
    render(App);
    await fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await screen.findByRole('dialog', { name: 'Settings' });

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'k', ctrlKey: true });
    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
  });

  it('does not run a shortcut whose modifiers differ from the registered accelerator', async () => {
    render(App);
    // Ctrl+Alt+K must not behave like Ctrl+K.
    await fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
  });
});
