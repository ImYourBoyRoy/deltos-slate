import { describe, expect, it } from 'vitest';
import { compactSurfaceForState } from './view-mode';
import { keyboardInsetFor, layoutKindFor, sidebarsAreDrawersFor, splitAllowedFor, editsOnOpenFor, normalizeOpenDocumentsIn } from './layout-policy';

describe('layoutKindFor', () => {
  it.each([
    // Pixel 10 Pro XL in CSS px: 527 x 1173 portrait, 1173 x 527 landscape.
    [{ width: 527, height: 1173, coarsePointer: true }, 'compact'],
    [{ width: 1173, height: 527, coarsePointer: true }, 'short'],
    [{ width: 360, height: 640, coarsePointer: true }, 'compact'],
    [{ width: 640, height: 360, coarsePointer: true }, 'short'],
    // Tablet portrait/landscape stays regular.
    [{ width: 800, height: 1280, coarsePointer: true }, 'regular'],
    [{ width: 1280, height: 800, coarsePointer: true }, 'regular'],
    // Desktop window, even a short one, is regular without a touch pointer.
    [{ width: 1100, height: 560, coarsePointer: false }, 'regular'],
    [{ width: 920, height: 600, coarsePointer: false }, 'regular'],
    // A narrow desktop/browser window still gets the one-pane shell.
    [{ width: 480, height: 800, coarsePointer: false }, 'compact'],
  ] as const)('%j -> %s', (metrics, expected) => {
    expect(layoutKindFor(metrics)).toBe(expected);
  });

  it('boundaries: 599 wide is compact, 600 is not', () => {
    expect(layoutKindFor({ width: 599, height: 900, coarsePointer: true })).toBe('compact');
    expect(layoutKindFor({ width: 600, height: 900, coarsePointer: true })).toBe('regular');
    expect(layoutKindFor({ width: 900, height: 600, coarsePointer: true })).toBe('short');
    expect(layoutKindFor({ width: 900, height: 601, coarsePointer: true })).toBe('regular');
  });

  it('only compact forbids Split; every non-regular shell uses drawers', () => {
    expect(splitAllowedFor('compact')).toBe(false);
    expect(splitAllowedFor('short')).toBe(true);
    expect(splitAllowedFor('regular')).toBe(true);
    expect(sidebarsAreDrawersFor('regular')).toBe(false);
    expect(sidebarsAreDrawersFor('compact')).toBe(true);
    expect(sidebarsAreDrawersFor('short')).toBe(true);
  });
});

describe('compactSurfaceForState', () => {
  it('shows exactly one surface and maps a remembered Split to Render', () => {
    expect(compactSurfaceForState('rendered', false, false)).toBe('rendered');
    expect(compactSurfaceForState('split', true, true)).toBe('rendered');
    expect(compactSurfaceForState('source', false, false)).toBe('source');
    expect(compactSurfaceForState('rendered', true, true)).toBe('source');
    expect(compactSurfaceForState('rendered', false, true)).toBe('rendered');
  });
});

describe('keyboardInsetFor', () => {
  it('reports the covered height when only the visual viewport shrinks (edge-to-edge WebView)', () => {
    expect(keyboardInsetFor({ layoutHeight: 1173, visualHeight: 838, offsetTop: 0, scale: 1 })).toBe(335);
  });
  it('is zero when the layout viewport itself resizes, so the two never add up', () => {
    expect(keyboardInsetFor({ layoutHeight: 838, visualHeight: 838, offsetTop: 0, scale: 1 })).toBe(0);
  });
  it('ignores small differences (URL bar, rounding) and pinch zoom', () => {
    expect(keyboardInsetFor({ layoutHeight: 1173, visualHeight: 1100, offsetTop: 0, scale: 1 })).toBe(0);
    expect(keyboardInsetFor({ layoutHeight: 1173, visualHeight: 500, offsetTop: 0, scale: 2 })).toBe(0);
  });
  it('subtracts a scrolled visual viewport', () => {
    expect(keyboardInsetFor({ layoutHeight: 1173, visualHeight: 838, offsetTop: 335, scale: 1 })).toBe(0);
  });
});

describe('editsOnOpenFor', () => {
  it('opens every layout in the reader unless the user chose editing (desktop-sized windows only)', () => {
    expect(editsOnOpenFor('regular')).toBe(false);
    expect(editsOnOpenFor('compact')).toBe(false);
    expect(editsOnOpenFor('short')).toBe(false);
    expect(normalizeOpenDocumentsIn('editing')).toBe('editing');
    expect(normalizeOpenDocumentsIn('nonsense')).toBe('reading');
    expect(normalizeOpenDocumentsIn(undefined)).toBe('reading');
    expect(editsOnOpenFor('regular', 'editing')).toBe(true);
    expect(editsOnOpenFor('compact', 'editing')).toBe(false);
    expect(editsOnOpenFor('short', 'editing')).toBe(false);
  });
});
