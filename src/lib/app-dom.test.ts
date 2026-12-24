import { afterEach, describe, expect, it } from 'vitest';
import {
  blurVisualEditor,
  clampMenuPosition,
  cssAttributeValue,
  focusElementById,
  hasPendingVisualEdit,
  mappedElementById,
  pendingVisualEditor,
  renderedPaneElement,
  visualEditorIsComposing,
} from './app-dom';

afterEach(() => { document.body.innerHTML = ''; });

describe('focusElementById', () => {
  it('focuses the element with the id', () => {
    document.body.innerHTML = '<button id="a">A</button><button class="fallback">F</button>';
    focusElementById('a', '.fallback');
    expect(document.activeElement?.id).toBe('a');
  });

  it('falls back to the selector when the id is not rendered (phone shell)', () => {
    document.body.innerHTML = '<header class="app-toolbar"><button class="toolbar-menu">Menu</button></header>';
    focusElementById('reader-focus-toggle', '.app-toolbar .toolbar-menu');
    expect(document.activeElement?.className).toBe('toolbar-menu');
  });

  it('does nothing when neither target exists', () => {
    document.body.innerHTML = '<button id="x">x</button>';
    focusElementById('missing', '.also-missing');
    expect(document.activeElement).toBe(document.body);
  });
});

describe('mapped element lookup', () => {
  it('finds ids containing selector-significant characters', () => {
    document.body.innerHTML = '<div class="rendered-pane"><p data-map-id="a&quot;b]c">x</p><p data-map-id="0-1">y</p></div>';
    const pane = renderedPaneElement();
    expect(mappedElementById(pane, 'a"b]c')?.textContent).toBe('x');
    expect(mappedElementById(pane, '0-1')?.textContent).toBe('y');
    expect(mappedElementById(pane, 'missing')).toBeNull();
    expect(mappedElementById(null, '0-1')).toBeNull();
  });

  it('escapes attribute values even without CSS.escape', () => {
    const original = (globalThis as { CSS?: unknown }).CSS;
    (globalThis as { CSS?: unknown }).CSS = undefined;
    try {
      expect(cssAttributeValue('a"b\\c')).toBe('a\\"b\\\\c');
    } finally {
      (globalThis as { CSS?: unknown }).CSS = original;
    }
  });
});

describe('pending visual edits', () => {
  it('detects and commits a dirty block by blurring it', () => {
    document.body.innerHTML = '<div class="rendered-pane"><p id="p" tabindex="0" data-visual-editable="true" data-visual-dirty="true">x</p></div>';
    const paragraph = document.getElementById('p')!;
    let blurred = 0;
    paragraph.addEventListener('blur', () => { blurred += 1; });
    expect(hasPendingVisualEdit()).toBe(true);
    expect(pendingVisualEditor()).toBe(paragraph);
    blurVisualEditor(paragraph);
    expect(blurred).toBe(1);
  });

  it('reports no pending edit outside the rendered pane and tracks IME composition', () => {
    document.body.innerHTML = '<p data-visual-dirty="true" data-visual-composing="true">x</p>';
    expect(hasPendingVisualEdit()).toBe(false);
    expect(visualEditorIsComposing(document.querySelector('p'))).toBe(true);
    expect(visualEditorIsComposing(null)).toBe(false);
  });
});

describe('floating menu clamping', () => {
  const viewport = { width: 800, height: 600 };
  it('keeps the measured menu inside the viewport', () => {
    expect(clampMenuPosition({ x: 790, y: 590 }, { width: 220, height: 300 }, viewport)).toEqual({ x: 572, y: 292 });
    expect(clampMenuPosition({ x: -5, y: 2 }, { width: 220, height: 300 }, viewport)).toEqual({ x: 8, y: 8 });
    expect(clampMenuPosition({ x: 100, y: 100 }, { width: 220, height: 300 }, viewport)).toEqual({ x: 100, y: 100 });
  });

  it('pins to the gutter when the menu is larger than the viewport', () => {
    expect(clampMenuPosition({ x: 50, y: 50 }, { width: 900, height: 700 }, viewport)).toEqual({ x: 8, y: 8 });
  });
});
