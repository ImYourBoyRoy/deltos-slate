import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_SETTINGS_CONTEXT, AppSettingsStore } from '../lib/app-settings.svelte';
import { DEFAULT_READING_PREFERENCES } from '../lib/reading-options';
import { readingPrefs } from '../lib/reading-prefs.svelte';
import { THEMES } from '../lib/themes';
import SettingsModal from './SettingsModal.svelte';

beforeEach(() => {
  localStorage.clear();
  readingPrefs.reset();
  localStorage.clear();
});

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
      ['source', 'Always Raw'],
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
    await fireEvent.click(screen.getByRole('radio', { name: 'Slate' }));
    expect(store.theme).toBe('slate');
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

describe('theme picker', () => {
  it('is one radiogroup with every theme, positions and a single tab stop', () => {
    renderSettings();
    const group = screen.getByRole('radiogroup', { name: 'Theme' });
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.map((radio) => radio.dataset.themeId)).toEqual(THEMES.map((theme) => theme.id));
    radios.forEach((radio, index) => {
      expect(radio.getAttribute('aria-posinset')).toBe(String(index + 1));
      expect(radio.getAttribute('aria-setsize')).toBe(String(THEMES.length));
    });
    expect(radios.filter((radio) => radio.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(radios.filter((radio) => radio.tabIndex === 0)).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'High contrast dark' }).getAttribute('aria-describedby')).toBe('theme-desc-contrast-dark');
  });

  it('selects with the keyboard: arrows wrap, Home and End jump', async () => {
    const { store } = renderSettings();
    const system = screen.getByRole('radio', { name: 'System' });
    system.focus();
    await fireEvent.keyDown(system, { key: 'ArrowRight' });
    expect(store.theme).toBe('paper');
    expect(document.documentElement.dataset.theme).toBe('paper');
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Paper' }));
    await fireEvent.keyDown(document.activeElement as Element, { key: 'End' });
    expect(store.theme).toBe('contrast-dark');
    await fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
    expect(store.theme).toBe('system');
    await fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowLeft' });
    expect(store.theme).toBe('contrast-dark');
    await fireEvent.keyDown(document.activeElement as Element, { key: 'Home' });
    expect(store.theme).toBe('system');
    expect(localStorage.getItem('markdown-native-theme')).toBe('system');
  });
});

describe('reading preferences', () => {
  it('applies each control to the shared store and the page variables', async () => {
    renderSettings();
    await fireEvent.click(screen.getByRole('radio', { name: /^Literata/ }));
    expect(readingPrefs.font).toBe('literata');
    expect(document.documentElement.style.getPropertyValue('--reader-font')).toBe('var(--reader-font-literata)');

    await fireEvent.input(screen.getByLabelText(/^Text size/), { target: { value: '5' } });
    expect(readingPrefs.size).toBe(135);
    expect(document.documentElement.style.getPropertyValue('--reader-size')).toBe('1.35rem');

    await fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Line spacing' })).getByRole('radio', { name: 'Relaxed' }));
    expect(readingPrefs.leading).toBe('relaxed');
    await fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Column width' })).getByRole('radio', { name: 'Wide' }));
    expect(readingPrefs.measure).toBe('wide');
    expect(document.documentElement.style.getPropertyValue('--reader-measure')).toBe('52');
    await fireEvent.click(screen.getByRole('checkbox', { name: /^Justify text/ }));
    expect(readingPrefs.justify).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--reader-align')).toBe('justify');

    const stored = JSON.parse(localStorage.getItem('markdown-native-reader') ?? '{}');
    expect(stored).toMatchObject({ font: 'literata', size: 135, leading: 'relaxed', measure: 'wide', justify: true });
  });

  it('resets to the defaults and disables reset when nothing changed', async () => {
    renderSettings();
    const reset = screen.getByRole('button', { name: 'Reset reading settings' }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    await fireEvent.click(screen.getByRole('radio', { name: /^Atkinson/ }));
    expect(reset.disabled).toBe(false);
    await fireEvent.click(reset);
    expect(readingPrefs.preferences).toEqual(DEFAULT_READING_PREFERENCES);
    expect(reset.disabled).toBe(true);
  });

  it('moves a segmented control with the arrow keys', async () => {
    renderSettings();
    const group = screen.getByRole('radiogroup', { name: 'Paragraph spacing' });
    const standard = within(group).getByRole('radio', { name: 'Standard' });
    standard.focus();
    await fireEvent.keyDown(standard, { key: 'ArrowRight' });
    expect(readingPrefs.spacing).toBe('loose');
    expect(document.activeElement).toBe(within(group).getByRole('radio', { name: 'Loose' }));
  });
});
