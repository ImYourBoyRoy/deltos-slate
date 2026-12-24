import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import AppToolbar, { breadcrumbParts } from './AppToolbar.svelte';

describe('AppToolbar', () => {
  it('keeps the search trigger accessible name and wraps its visible label for compact layouts', () => {
    render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn() } });
    const trigger = screen.getByRole('button', { name: 'Search or command… Ctrl+K' });
    expect(trigger.querySelector('.command-label')?.textContent).toBe('Search or command…');
    expect(trigger.querySelector('kbd')?.textContent).toBe('Ctrl+K');
    expect(screen.getByRole('button', { name: 'Open settings' })).toBeTruthy();
  });

  it('desktop bar uses SVG icons (no text glyphs) and a labelled Read/Edit toggle', () => {
    const { container } = render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', hasActiveDocument: true, onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn() } });
    expect(container.querySelector('.desktop-toolbar')).toBeTruthy();
    expect(container.querySelector('.nav-glyph, .settings-glyph, .command-glyph')).toBeNull();
    for (const name of ['Go back', 'Go forward', 'Open settings']) expect(screen.getByRole('button', { name }).querySelector('svg.icon')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Edit — switch to visual editing' });
    expect(toggle.textContent?.trim()).toBe('Edit');
    expect(toggle.querySelector('svg.icon')).toBeTruthy();
  });

  describe('phone app bar', () => {
    const handlers = () => ({ onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn(), onOpenMenu: vi.fn(), onToggleView: vi.fn(), onOpenSwitcher: vi.fn(), onSave: vi.fn() });
    afterEach(() => { layout.kind = 'regular'; });

    it('renders hamburger, title, search, view toggle and edit toggle instead of the desktop controls', async () => {
      layout.kind = 'compact';
      const props = handlers();
      render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', documentTitle: 'Notes', documentSubtitle: 'Imported copy', hasActiveDocument: true, documentCount: 1, ...props } });
      expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull();
      expect(screen.getByText('Imported copy')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Open files' })).toBeNull();
      expect(document.querySelector('.toolbar-more')).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Search or command…' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Switch to Raw view' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Edit — switch to visual editing' }));
      expect(props.onToggleView).toHaveBeenCalledTimes(1);
      expect(props.onOpenPalette).toHaveBeenCalledTimes(1);
      expect(props.onToggleEditing).toHaveBeenCalledTimes(1);
      expect(props.onOpenMenu).toHaveBeenCalledTimes(1);
    });

    it('names the view a tap switches to, and hides the toggle while editing or without a document', async () => {
      layout.kind = 'compact';
      const props = handlers();
      const view = render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', documentTitle: 'Notes', hasActiveDocument: true, viewMode: 'source', ...props } });
      expect(screen.getByRole('button', { name: 'Switch to Rendered view' }).textContent?.trim()).toBe('');
      await view.rerender({ viewMode: 'split' });
      expect(screen.getByRole('button', { name: 'Switch to Rendered view' })).toBeTruthy();
      await view.rerender({ viewMode: 'rendered', editing: true });
      expect(screen.queryByRole('button', { name: /^Switch to (Raw|Rendered) view/ })).toBeNull();
      await view.rerender({ editing: false, hasActiveDocument: false });
      expect(screen.queryByRole('button', { name: /^Switch to (Raw|Rendered) view/ })).toBeNull();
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

  describe('desktop breadcrumb', () => {
    it('names a place and a file, with a labelled nav landmark and an accessible unsaved marker', () => {
      const { container } = render(AppToolbar, { props: { workspaceName: 'notes', documentPath: 'C:\\Users\\me\\notes\\plan.md', documentTitle: 'plan', dirty: true, hasActiveDocument: true, paletteShortcut: 'Ctrl+K', onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn() } });
      const nav = screen.getByRole('navigation', { name: 'Location' });
      expect(nav.querySelector('.crumb-root')?.textContent).toBe('notes');
      expect(nav.querySelector('.crumb-current')?.textContent).toBe('plan.md');
      expect(nav.querySelector('.crumb-separator svg.icon')).toBeTruthy();
      expect(container.querySelector('.crumb-separator')?.textContent?.includes('/')).toBe(false);
      expect(screen.getByRole('img', { name: 'Unsaved changes' })).toBeTruthy();
    });

    it('never shows an empty "No folder open" placeholder', () => {
      const { container } = render(AppToolbar, { props: { paletteShortcut: 'Ctrl+K', onBack: vi.fn(), onForward: vi.fn(), onOpenPalette: vi.fn(), onToggleEditing: vi.fn(), onOpenSettings: vi.fn() } });
      expect(container.querySelector('.breadcrumb')?.textContent?.trim()).toBe('');
    });

    it('falls back to the parent folder and to the title when there is no workspace or path', () => {
      expect(breadcrumbParts('No folder open', 'C:\\docs\\notes\\a.md', 'a')).toEqual({ location: 'notes', file: 'a.md' });
      expect(breadcrumbParts('No folder open', 'No folder open', 'Untitled')).toEqual({ location: '', file: 'Untitled.md' });
      expect(breadcrumbParts('wiki', '/home/me/wiki/x.md', 'x')).toEqual({ location: 'wiki', file: 'x.md' });
    });
  });
});
