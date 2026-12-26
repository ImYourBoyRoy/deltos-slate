import { beforeEach, describe, expect, it } from 'vitest';
import { ViewState } from './view-state.svelte';

beforeEach(() => { localStorage.clear(); });

describe('ViewState', () => {
  it('restores the remembered layout at startup', () => {
    localStorage.setItem('markdown-native-mode', 'split');
    const view = new ViewState('remember', () => true);
    expect(view.mode).toBe('split');
    expect(view.sourceViewVisible).toBe(true);
    expect(view.sourceEditorMounted).toBe(true);
    expect(view.splitViewVisible).toBe(true);
  });

  it('lets a fixed startup preference override the remembered mode', () => {
    localStorage.setItem('markdown-native-mode', 'source');
    const view = new ViewState('rendered', () => false);
    expect(view.mode).toBe('rendered');
    expect(view.sourceEditorMounted).toBe(false);
  });

  it('persists the mode only when it changes', () => {
    const view = new ViewState('rendered', () => false);
    expect(localStorage.getItem('markdown-native-mode')).toBeNull();
    view.setMode('split');
    expect(view.sourceEditorMounted).toBe(true);
    expect(localStorage.getItem('markdown-native-mode')).toBe('split');
    view.setMode('rendered');
    expect(view.sourceEditorMounted).toBe(true);
    expect(localStorage.getItem('markdown-native-mode')).toBe('rendered');
  });

  it('offers one choice: read, write, raw or split', () => {
    const reading = new ViewState('rendered', () => false);
    expect([reading.choice, reading.renderedViewVisible, reading.sourceViewVisible]).toEqual(['read', true, false]);
    const writing = new ViewState('rendered', () => true);
    expect([writing.choice, writing.renderedViewVisible, writing.sourceViewVisible]).toEqual(['write', false, false]);
    writing.setMode('source');
    expect([writing.choice, writing.renderedViewVisible, writing.sourceViewVisible]).toEqual(['source', false, true]);
    writing.setMode('split');
    expect([writing.choice, writing.renderedViewVisible, writing.sourceViewVisible]).toEqual(['split', true, true]);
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
    const narrow = new ViewState('remember', () => false, () => true);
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
