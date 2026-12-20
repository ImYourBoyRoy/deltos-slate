import { describe, expect, it } from 'vitest';
import { ShellSelection } from './shell-selection.svelte';

describe('ShellSelection', () => {
  it('selects a mapped block across editor and rendered selection', () => {
    const selection = new ShellSelection();
    selection.selectBlock('m1', { from: 4, to: 9 });
    expect(selection.selectedMapId).toBe('m1');
    expect(selection.selectedVisual).toEqual({ from: 4, to: 9 });
    expect(selection.editor).toEqual({ from: 4, to: 9 });
  });

  it('clears only mapped identity or everything', () => {
    const selection = new ShellSelection();
    selection.selectBlock('m1', { from: 1, to: 2 });
    selection.hoveredMapId = 'm2';
    selection.sourceActive = true;
    selection.clearMapped();
    expect(selection.hoveredMapId).toBeUndefined();
    expect(selection.selectedMapId).toBeUndefined();
    expect(selection.selectedVisual).toBeUndefined();
    expect(selection.editor).toEqual({ from: 1, to: 2 });
    expect(selection.sourceActive).toBe(true);
    selection.clear();
    expect(selection.editor).toEqual({ from: 0, to: 0 });
    expect(selection.sourceActive).toBe(false);
  });

  it('moves the editor selection after an edit and can mirror it to the rendered projection', () => {
    const selection = new ShellSelection();
    selection.moveTo({ from: 3, to: 3 });
    expect(selection.selectedVisual).toBeUndefined();
    selection.moveTo({ from: 5, to: 6 }, { visual: true });
    expect(selection.selectedVisual).toEqual({ from: 5, to: 6 });
  });
});
