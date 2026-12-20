import { beforeEach, describe, expect, it } from 'vitest';
import { ViewState } from './view-state.svelte';

beforeEach(() => { localStorage.clear(); });

describe('ViewState', () => {
  it('restores the remembered layout at startup', () => {
    localStorage.setItem('markdown-native-mode', 'split');
    localStorage.setItem('markdown-native-source-drawer', 'true');
    const view = new ViewState('remember', () => true);
    expect(view.mode).toBe('split');
    expect(view.sourceViewVisible).toBe(true);
    expect(view.sourceEditorMounted).toBe(true);
    expect(view.splitViewVisible).toBe(true);
  });

  it('lets a fixed startup preference override the remembered drawer', () => {
    localStorage.setItem('markdown-native-mode', 'source');
    localStorage.setItem('markdown-native-source-drawer', 'true');
    const view = new ViewState('rendered', () => true);
    expect(view.mode).toBe('rendered');
    expect(view.sourceVisible).toBe(false);
    expect(view.sourceEditorMounted).toBe(false);
  });

  it('persists mode and drawer only when they change', () => {
    const view = new ViewState('rendered', () => true);
    expect(localStorage.getItem('markdown-native-mode')).toBeNull();
    view.setMode('split');
    expect(view.mode).toBe('split');
    expect(view.sourceEditorMounted).toBe(true);
    expect(localStorage.getItem('markdown-native-mode')).toBe('split');
    expect(localStorage.getItem('markdown-native-source-drawer')).toBe('true');
    view.setMode('rendered');
    expect(view.sourceVisible).toBe(false);
    expect(view.sourceEditorMounted).toBe(true);
    expect(localStorage.getItem('markdown-native-source-drawer')).toBe('false');
  });

  it('reports the effective mode from the live editing flag', () => {
    let editing = true;
    const view = new ViewState('rendered', () => editing);
    view.apply({ sourceVisible: true, sourceEditorMounted: true });
    expect(view.effectiveMode).toBe('split');
    editing = false;
    // A non-reactive getter is read when the derived is first evaluated; a new
    // instance mirrors what the shell sees after toggling editing off.
    const reading = new ViewState('rendered', () => editing);
    reading.apply({ sourceVisible: true });
    expect(reading.effectiveMode).toBe('rendered');
    expect(reading.sourceViewVisible).toBe(false);
  });

  it('restores a snapshot (reader fullscreen exit)', () => {
    const view = new ViewState('rendered', () => true);
    const before = view.snapshot();
    view.setMode('source');
    view.apply(before);
    expect(view.snapshot()).toEqual(before);
  });
});

describe('ViewState in a compact (one-pane) shell', () => {
  it('shows one surface but keeps the remembered Split for rotation', () => {
    const wide = new ViewState('rendered', () => true, () => false);
    wide.setMode('split');
    expect(wide.effectiveMode).toBe('split');
    expect(wide.splitViewVisible).toBe(true);

    // Same persisted choice, opened in a one-pane shell (e.g. after rotating).
    const narrow = new ViewState('remember', () => true, () => true);
    expect(narrow.mode).toBe('split');
    expect(narrow.effectiveMode).toBe('rendered');
    expect(narrow.renderedViewVisible).toBe(true);
    expect(narrow.sourceViewVisible).toBe(false);
    expect(narrow.splitViewVisible).toBe(false);

    const rotated = new ViewState('remember', () => true, () => false);
    expect(rotated.effectiveMode).toBe('split');
  });

  it('shows Source alone for Source mode', () => {
    const view = new ViewState('rendered', () => true, () => true);
    view.setMode('source');
    expect(view.effectiveMode).toBe('source');
    expect(view.renderedViewVisible).toBe(false);
    expect(view.sourceViewVisible).toBe(true);
  });
});
