import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import AppToolbar from './AppToolbar.svelte';

describe('AppToolbar', () => {
  it('keeps the search trigger accessible name and wraps its visible label for compact layouts', () => {
    render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn() } });
    const trigger = screen.getByRole('button', { name: 'Search or command… Ctrl+K' });
    expect(trigger.querySelector('.command-label')?.textContent).toBe('Search or command…');
    expect(trigger.querySelector('kbd')?.textContent).toBe('Ctrl+K');
    expect(screen.getByRole('button', { name: 'Open settings' })).toBeTruthy();
  });

  describe('phone app bar', () => {
    const handlers = () => ({ onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn(), onOpenFiles: vi.fn(), onOpenMenu: vi.fn(), onOpenSwitcher: vi.fn(), onSave: vi.fn() });
    afterEach(() => { layout.kind = 'regular'; });

    it('renders menu, title, search, edit toggle and more instead of the desktop controls', async () => {
      layout.kind = 'compact';
      const props = handlers();
      render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', documentTitle: 'Notes', documentSubtitle: 'Imported copy', hasActiveDocument: true, documentCount: 1, ...props } });
      expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull();
      expect(screen.getByText('Imported copy')).toBeTruthy();
      await fireEvent.click(screen.getByRole('button', { name: 'Open files' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Search or command…' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Edit — switch to visual editing' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
      expect(props.onOpenFiles).toHaveBeenCalledTimes(1);
      expect(props.onOpenPalette).toHaveBeenCalledTimes(1);
      expect(props.onToggleEditing).toHaveBeenCalledTimes(1);
      expect(props.onOpenMenu).toHaveBeenCalledTimes(1);
    });

    it('keeps the Read name while editing and only offers Save when dirty', async () => {
      layout.kind = 'compact';
      const props = handlers();
      const view = render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', documentTitle: 'Notes', hasActiveDocument: true, editing: true, dirty: false, ...props } });
      expect(screen.getByRole('button', { name: 'Read — switch to reading view' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      await view.rerender({ dirty: true });
      await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(props.onSave).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('img', { name: 'Unsaved changes' })).toBeTruthy();
    });

    it('turns the title into the document switcher only when several documents are open', async () => {
      layout.kind = 'short';
      const props = handlers();
      const view = render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', documentTitle: 'Notes', hasActiveDocument: true, documentCount: 1, ...props } });
      expect(screen.queryByRole('button', { name: /documents open/ })).toBeNull();
      await view.rerender({ documentCount: 3 });
      await fireEvent.click(screen.getByRole('button', { name: /3 documents open/ }));
      expect(props.onOpenSwitcher).toHaveBeenCalledTimes(1);
    });

    it('hides the edit toggle when no document is open', () => {
      layout.kind = 'compact';
      render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', hasActiveDocument: false, ...handlers() } });
      expect(screen.queryByRole('button', { name: /switch to/ })).toBeNull();
      expect(screen.getByText('Markdown')).toBeTruthy();
    });
  });
});
