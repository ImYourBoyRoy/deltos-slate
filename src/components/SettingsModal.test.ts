import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_SETTINGS_CONTEXT, AppSettingsStore } from '../lib/app-settings.svelte';
import SettingsModal from './SettingsModal.svelte';

beforeEach(() => { localStorage.clear(); });

function renderSettings(overrides: Record<string, unknown> = {}) {
  const store = new AppSettingsStore();
  const props = {
    hasActiveDocument: false,
    consolidatingAssets: false,
    onClose: vi.fn(),
    onCompatibilityTargetChange: vi.fn(),
    onScanDepthChange: vi.fn(),
    onRemoteImagesChange: vi.fn(),
    onConsolidate: vi.fn(),
    onMakeDefault: vi.fn(),
    ...overrides,
  };
  render(SettingsModal, { props, context: new Map([[APP_SETTINGS_CONTEXT, store]]) });
  return { store, props };
}

describe('startup view preference', () => {
  it('offers remember-last-used and fixed pane layouts without switching the active view', async () => {
    const { store } = renderSettings();

    const select = screen.getByRole('combobox', { name: /Startup view/ }) as HTMLSelectElement;
    expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ['remember', 'Remember last used'],
      ['rendered', 'Always Rendered'],
      ['source', 'Always Source'],
      ['split', 'Always Split'],
    ]);
    expect(screen.getByText(/Used when Markdown Desktop launches/)).toBeTruthy();

    await fireEvent.change(select, { target: { value: 'source' } });
    expect(store.startupView).toBe('source');
    expect(localStorage.getItem('markdown-native-startup-view')).toBe('source');
  });
});

describe('settings dialog', () => {
  it('is an accessible modal dialog named Settings with a focusable close control', () => {
    renderSettings();
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById('settings-close')).toBeTruthy();
  });

  it('writes shared preferences straight to the store and delegates effectful ones', async () => {
    const { store, props } = renderSettings();
    await fireEvent.change(screen.getByLabelText(/^Theme/), { target: { value: 'dark' } });
    expect(store.theme).toBe('dark');
    await fireEvent.change(screen.getByLabelText(/^Spell check/), { target: { value: 'disabled' } });
    expect(store.spellcheck).toBe(false);
    await fireEvent.change(screen.getByLabelText(/^Check against/), { target: { value: 'none' } });
    expect(props.onCompatibilityTargetChange).toHaveBeenCalledWith('none');
    await fireEvent.change(screen.getByLabelText(/^Remote media/), { target: { value: 'disabled' } });
    expect(props.onRemoteImagesChange).toHaveBeenCalledWith(false);
    await fireEvent.input(screen.getByLabelText(/^Folder scan depth/), { target: { value: '5' } });
    expect(props.onScanDepthChange).toHaveBeenCalledWith(5);
  });

  it('closes from the close button and keeps consolidation disabled without a document', async () => {
    const { props } = renderSettings();
    await fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect((screen.getByRole('button', { name: 'Consolidate referenced images' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
