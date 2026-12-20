import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import MobileMenuSheet, { type MobileMenuActions, type MobileMenuState } from './MobileMenuSheet.svelte';

const baseState: MobileMenuState = {
  hasDocument: true,
  dirty: false,
  editing: false,
  readerFocus: false,
  sourceVisible: false,
  canGoBack: true,
  canGoForward: false,
  documentCount: 1,
  compatibilityLabel: 'GitHub README · No advisories',
  lines: 14,
  characters: 1400,
  version: 'v1.2.0',
};

function actions(): MobileMenuActions {
  return {
    save: vi.fn(), find: vi.fn(), copySource: vi.fn(), exportHtml: vi.fn(), exportCopy: vi.fn(), toggleReader: vi.fn(),
    revealCompatibility: vi.fn(), toggleSource: vi.fn(), refreshPreview: vi.fn(), back: vi.fn(), forward: vi.fn(),
    showDocuments: vi.fn(), showFiles: vi.fn(), showInspect: vi.fn(), openFile: vi.fn(), showRecent: vi.fn(), openSettings: vi.fn(),
  };
}

function mount(state: Partial<MobileMenuState> = {}) {
  const menuActions = actions();
  const onClose = vi.fn();
  render(MobileMenuSheet, {
    props: { menu: { ...baseState, ...state }, actions: menuActions, onClose },
    context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]),
  });
  return { menuActions, onClose };
}

describe('MobileMenuSheet', () => {
  it('offers every document, navigation and app action', () => {
    mount();
    for (const name of ['Find in document', 'Copy source', 'Export a copy', 'Export HTML', 'Focus reader', 'Compatibility report', 'Refresh preview', 'Back', 'Forward', 'Files', 'Inspect', 'Open file', 'Recent', 'Settings']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) }), name).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Show source' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Open documents/ })).toBeNull();
  });

  it('closes the sheet before running an action', async () => {
    const order: string[] = [];
    const { menuActions, onClose } = mount();
    onClose.mockImplementation(() => order.push('close'));
    vi.mocked(menuActions.openSettings).mockImplementation(() => { order.push('settings'); });
    await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(order).toEqual(['close', 'settings']);
  });

  it('disables Back and Forward when there is no history to move through', async () => {
    const { menuActions } = mount();
    const forward = screen.getByRole('button', { name: 'Forward' }) as HTMLButtonElement;
    expect(forward.disabled).toBe(true);
    await fireEvent.click(forward);
    expect(menuActions.forward).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(menuActions.back).toHaveBeenCalledTimes(1);
  });

  it('shows Save only for unsaved changes, source toggle only while editing, documents only when several are open', () => {
    mount({ dirty: true, editing: true, sourceVisible: true, documentCount: 3, readerFocus: true });
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide source' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Exit reader focus' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Open documents/ })).toBeTruthy();
  });

  it('reports document info with line and character counts and the app version', () => {
    mount();
    const info = screen.getByRole('heading', { name: 'Document info' }).closest('section') as HTMLElement;
    expect(info.textContent).toContain('14');
    expect(info.textContent).toContain('1,400');
    expect(info.textContent).toContain('v1.2.0');
  });

  it('only lists app-level actions when no document is open', () => {
    mount({ hasDocument: false, canGoBack: false });
    expect(screen.queryByRole('button', { name: 'Copy source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Inspect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open file' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'About' })).toBeTruthy();
  });
});
