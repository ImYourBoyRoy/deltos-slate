import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import AppMenuDrawer, { type AppMenuActions, type AppMenuState } from './AppMenuDrawer.svelte';

const baseState: AppMenuState = {
  hasDocument: true,
  dirty: false,
  canKeep: false,
  hasVersions: true,
  editing: false,
  readerFocus: false,
  view: 'read',
  splitAllowed: false,
  splitLink: true,
  updateLabel: '',
  canGoBack: true,
  canGoForward: false,
  documentCount: 1,
  headingCount: 6,
  compatibilityLabel: 'GitHub README · No advisories',
  words: 14,
  characters: 1400,
  version: 'v1.2.0',
};

function actions(): AppMenuActions {
  return {
    save: vi.fn(), share: vi.fn(), print: vi.fn(), keepCopy: vi.fn(), find: vi.fn(), copySource: vi.fn(), exportDocument: vi.fn(), newDocument: vi.fn(), openGoogleLink: vi.fn(), newFromTemplate: vi.fn(), exportCopy: vi.fn(), toggleReader: vi.fn(),
    revealCompatibility: vi.fn(), showVersions: vi.fn(), refreshPreview: vi.fn(), setView: vi.fn(), installUpdate: vi.fn(),
    back: vi.fn(), forward: vi.fn(), showDocuments: vi.fn(), showFiles: vi.fn(), showOutline: vi.fn(), showInspect: vi.fn(),
    toggleSplitLink: vi.fn(), openFile: vi.fn(), showRecent: vi.fn(), openSettings: vi.fn(),
  };
}

function mount(state: Partial<AppMenuState> = {}) {
  const menuActions = actions();
  const onClose = vi.fn();
  render(AppMenuDrawer, {
    props: { menu: { ...baseState, ...state }, actions: menuActions, onClose },
    context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]),
  });
  return { menuActions, onClose };
}

describe('AppMenuDrawer', () => {
  it('offers every action, the occasional ones behind More', async () => {
    mount();
    expect(screen.queryByRole('button', { name: 'Refresh page' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'More' }));
    for (const name of ['New document', 'Open file', 'Recent', 'Full screen', 'Find in document', 'Outline', 'Links and issues', 'Copy as Markdown', 'Earlier versions', 'Export a copy', 'Export for offline use', 'Check for GitHub', 'Refresh page', 'Back', 'Forward', 'My documents', 'Share', 'Print or save as PDF', 'Settings']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) }), name).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: /^Open documents/ })).toBeNull();
  });

  it('groups rows without uppercase micro-labels', () => {
    mount();
    const headings = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(headings).toEqual(['Reading', 'Document', 'App', 'Document info']);
  });

  it('shows the view as Read / Write / Raw, adding Split only where it fits', async () => {
    mount({ view: 'source' });
    const group = screen.getByRole('radiogroup', { name: 'View' });
    const radios = [...group.querySelectorAll('[role="radio"]')].map((radio) => [radio.textContent?.trim(), radio.getAttribute('aria-checked')]);
    expect(radios).toEqual([['Read', 'false'], ['Write', 'false'], ['Raw', 'true']]);
  });

  it('offers Split in landscape and applies the choice after closing', async () => {
    const order: string[] = [];
    const { menuActions, onClose } = mount({ splitAllowed: true });
    onClose.mockImplementation(() => order.push('close'));
    vi.mocked(menuActions.setView).mockImplementation((mode) => { order.push(`view:${mode}`); });
    await fireEvent.click(screen.getByRole('radio', { name: 'Split' }));
    expect(order).toEqual(['close', 'view:split']);
  });

  it('offers a Link scrolling switch only in Split, and toggling it keeps the drawer open', async () => {
    const { menuActions, onClose } = mount({ view: 'read', splitAllowed: true });
    expect(screen.queryByRole('switch', { name: /Link scrolling/ })).toBeNull();
    cleanup();
    const split = mount({ view: 'split', splitAllowed: true, splitLink: true });
    const toggle = screen.getByRole('switch', { name: /Link scrolling/ });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(toggle);
    expect(split.menuActions.toggleSplitLink).toHaveBeenCalledTimes(1);
    expect(split.onClose).not.toHaveBeenCalled();
    expect(menuActions.toggleSplitLink).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not re-apply the current view', async () => {
    const { menuActions } = mount();
    await fireEvent.click(screen.getByRole('radio', { name: 'Read' }));
    expect(menuActions.setView).not.toHaveBeenCalled();
  });

  it('labels the full-screen row for the current state', () => {
    mount({ readerFocus: true });
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toBeTruthy();
  });

  it('names the heading count on the Outline row and opens the outline', async () => {
    const { menuActions } = mount();
    expect(screen.getByRole('button', { name: /^Outline/ }).textContent).toContain('6 headings');
    await fireEvent.click(screen.getByRole('button', { name: /^Outline/ }));
    expect(menuActions.showOutline).toHaveBeenCalledOnce();
  });

  it('keeps My documents reachable with or without a document', async () => {
    const { menuActions } = mount({ hasDocument: false });
    expect(screen.queryByRole('button', { name: /^Outline/ })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'View' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: /^My documents/ }));
    expect(menuActions.showFiles).toHaveBeenCalledOnce();
  });

  it('closes the drawer before running an action', async () => {
    const order: string[] = [];
    const { menuActions, onClose } = mount();
    onClose.mockImplementation(() => order.push('close'));
    vi.mocked(menuActions.openSettings).mockImplementation(() => { order.push('settings'); });
    await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(order).toEqual(['close', 'settings']);
  });

  it('disables Back and Forward when there is no history to move through', async () => {
    const { menuActions } = mount();
    await fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const forward = screen.getByRole('button', { name: 'Forward' }) as HTMLButtonElement;
    expect(forward.disabled).toBe(true);
    await fireEvent.click(forward);
    expect(menuActions.forward).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(menuActions.back).toHaveBeenCalledTimes(1);
  });

  it('shows Save only for unsaved changes and documents only when several are open', () => {
    mount({ dirty: true, editing: true, documentCount: 3 });
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Open documents/ })).toBeTruthy();
  });

  it('offers an update row only when one is waiting', async () => {
    const first = mount({ updateLabel: 'Update v1.3.0' });
    await fireEvent.click(screen.getByRole('button', { name: /^Update v1.3.0/ }));
    expect(first.menuActions.installUpdate).toHaveBeenCalledOnce();
  });

  it('reports document info with word and character counts and the app version', () => {
    mount();
    const info = screen.getByRole('heading', { name: 'Document info' }).closest('section') as HTMLElement;
    expect(info.textContent).toContain('14');
    expect(info.textContent).toContain('1,400');
    expect(info.textContent).toContain('v1.2.0');
  });

  it('only lists app-level actions and About when no document is open', () => {
    mount({ hasDocument: false, canGoBack: false });
    expect(screen.queryByRole('button', { name: 'Copy as Markdown' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Links and issues' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Open file/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'About' })).toBeTruthy();
  });
});
